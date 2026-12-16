import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { usageStats } from "./stats.js";
import express from "express";
import { portal } from "./portal.js";
import { once } from "node:events";
import { randomInt } from "node:crypto";

test("Dauerhafte Tagesaggregate, Werkzeug list getrennt vom Katalog, Aufbewahrung 30 Tage", async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), "usage-"));
  t.after(() => rm(tmp, { recursive: true }));
  const file = join(tmp, "usage.json");
  let now = Date.UTC(2026, 0, 1, 23);
  const stats = usageStats(file, () => now);
  stats.record("docs", "list", "ok", 40, "list");
  stats.record("docs", "list", "Fehler", 53, "call");
  stats.record("docs", "list", "ok", 10, "call");
  stats.record("docs", "unknown", "abgelehnt", 0, "call");
  await stats.flush();
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal((await readFile(file, "utf8")).includes("unknown"), false);
  const restored = usageStats(file, () => now);
  assert.equal(restored.snapshot().rows.length, 3);
  const row = restored
    .snapshot()
    .rows.find((x) => x.tool === "list" && x.kind === "call");
  assert.equal(row.count, 2);
  assert.equal(row.ms, 63);
  assert.equal(row.errors, 1);
  now += 29 * 86400_000;
  assert.equal(restored.snapshot().rows.length, 3);
  now += 3600_000;
  assert.equal(restored.snapshot().rows.length, 0);
  await restored.flush();
  assert.equal(usageStats(file, () => now).snapshot().rows.length, 0);
});
test("Nur Admins sehen Aggregate ohne Person, Inhalte und Portaltests", async (t) => {
  const app = express();
  const adminPin = String(randomInt(1e11, 1e12));
  const origin = "https://example.com";
  const portalApi = portal(app, {
    origin,
    adminPin,
    directory: new Map(),
    audit: () => {},
  });
  app.get("/fixture", (req, res) =>
    portalApi.login(req, res, { id: "guest", roles: [] }),
  );
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const base = "http://127.0.0.1:" + server.address().port;
  const login = (pin) =>
    fetch(base + "/admin/login", {
      method: "POST",
      headers: { origin, "Content-Type": "application/json" },
      body: JSON.stringify({ pin }),
    });
  const status = async (r) =>
    (
      await fetch(base + "/portal/status", {
        headers: { cookie: r.headers.get("set-cookie").split(";")[0] },
      })
    ).json();
  portalApi.record("private-person", "testOnly", "ok", 20, "Portal", "docs");
  portalApi.record("private-person", "fetch", "ok", 30, "MCP", "docs");
  const guest = await status(
    await fetch(base + "/fixture", { redirect: "manual" }),
  );
  assert.equal(guest.statistics, undefined);
  assert.equal(guest.usage, undefined);
  await login("0");
  const result = await status(await login(adminPin));
  assert.equal(result.statistics.rows.length, 2);
  assert.equal(
    result.statistics.rows.some((x) => x.kind === "session"),
    true,
  );
  assert.doesNotMatch(JSON.stringify(result), /private-person|testOnly/);
  assert.equal(result.usage[0].calls, 1);
});
