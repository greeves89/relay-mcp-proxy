import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { operations, openAudit } from "./operations.js";
const origin = "https://relay.example.com";
test("Nur Admins sehen Betriebsdaten und können eine einzelne Sitzung bestätigt widerrufen", async (t) => {
  const dir = mkdtempSync(tmpdir() + "/ops-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = dir + "/admin-audit.json",
    audit = openAudit(path),
    id = randomUUID(),
    sessions = [
      { id, service: "wissen", created: 1, expires: 2, write: false },
    ];
  const app = express();
  let person = { id: "dummy-user", roles: [] };
  app.use((req, res, next) => {
    req.person = person;
    next();
  });
  operations(app, {
    origin,
    audit,
    bridge: {
      listSessions: () => sessions,
      revokeSession: (key) => key === id && !!sessions.pop(),
    },
    stats: () => ({ failed: false }),
    backups: { status: () => ({ enabled: false }) },
  });
  app.post("/portal/services/:id/update", express.json(), (_, res) =>
    res.sendStatus(204),
  );
  const s = app.listen(0, "127.0.0.1");
  await once(s, "listening");
  t.after(() => s.close());
  const base = "http://127.0.0.1:" + s.address().port + "/portal/";
  const get = () => fetch(base + "operations");
  const post = (body, from = origin, route = "operations/revoke") =>
    fetch(base + route, {
      method: "POST",
      headers: { origin: from, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  assert.equal((await get()).status, 403);
  assert.equal((await post({ id, confirm: true })).status, 403);
  person.roles = ["Relay.Admin"];
  person.oidcAdmin = true;
  assert.equal((await (await get()).json()).sessions.length, 1);
  assert.equal(
    (await post({ id, confirm: true }, "https://other.example.com")).status,
    403,
  );
  assert.equal((await post({ id })).status, 400);
  assert.equal(sessions.length, 1);
  assert.equal((await post({ id, confirm: true })).status, 204);
  assert.equal(sessions.length, 0);
  assert.equal((await post({ id, confirm: true })).status, 404);
  await post({ body: "vertraulicher Text" }, origin, "services/wissen/update");
  const logs = openAudit(path).recent();
  assert.ok(
    logs.some((e) => e.action === "Sitzung widerrufen" && e.status === 204),
  );
  assert.ok(logs.some((e) => e.service === "wissen" && e.status === 204));
  const str = readFileSync(path, "utf8");
  for (const v of [id, "dummy-user", "vertraulicher Text"])
    assert.ok(!str.includes(v));
});
test("Anmeldung über PIN, Protokoll und Diagnosen sind im echten Portal verbunden", async (t) => {
  const { application } = await import("./app.js");
  const { randomInt } = await import("node:crypto");
  const { openDirectory } = await import("./directory.js");
  const dir = mkdtempSync(tmpdir() + "/relay-diag-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = dir + "/admin-audit.json";
  const pin = randomInt(1e11, 1e12).toString();
  let failure = null;
  const app = application({
    origin,
    setupOnly: true,
    adminPin: pin,
    managed: await openDirectory(dir + "/services.json", [], origin),
    auditPath: file,
    backups: {
      status: () => ({
        enabled: true,
        lastSuccess: Date.now() - 1,
        lastFailure: failure,
        intervalMinutes: 60,
      }),
    },
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const base = "http://127.0.0.1:" + server.address().port;
  const headers = { origin, "Content-Type": "application/json" };
  const call = (path, input) =>
    fetch(base + path, {
      headers,
      method: input ? "POST" : "GET",
      body: JSON.stringify(input),
    });
  assert.equal((await call("/portal/operations")).status, 401);
  const login = await call("/admin/login", { pin });
  headers.cookie = login.headers.get("set-cookie").split(";")[0];
  assert.equal(
    (
      await call("/portal/services", {
        id: "test",
        label: "Test",
        auth: "none",
        url: "https://docs.example.com/mcp",
        role: "Test.Read",
        tools: ["lookup"],
        transport: "http",
      })
    ).status,
    201,
  );
  const op = await (await call("/portal/operations")).json();
  assert.equal(op.events[0].actor, "Admin-PIN");
  assert.equal(op.events[0].service, "test");
  assert.equal(op.events[0].status, 201);
  assert.equal(op.health.storage.persistent, true);
  assert.equal((await call("/health/ready")).status, 200);
  failure = Date.now() + 1e4;
  const check = await call("/health/ready");
  assert.equal(check.status, 503);
  assert.deepEqual(await check.json(), { ready: false });
  assert.ok(!readFileSync(file, "utf8").includes(pin));
  await call("/portal/logout", {});
  assert.equal((await call("/portal/operations")).status, 401);
});
