import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { ownSkills } from "./own-skills.js";

test("Skill-Verwaltung schützt Rechte, Revision und Dienstidentität", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "skills-"));
  const file = join(dir, "skills.json");
  const origin = "https://example.com";
  const managed = {
    records: new Map([["demo", { instanceId: "eins" }]]),
    directory: new Map(),
  };
  const app = express();
  app.use((req, res, next) => {
    req.person = { roles: req.get("admin") ? ["Relay.Admin"] : [] };
    next();
  });
  const read = ownSkills(app, managed, origin, file);
  const srv = app.listen(0, "127.0.0.1");
  t.after(() => {
    srv.close();
    rmSync(dir, { recursive: true });
  });
  await new Promise((resolve) => srv.once("listening", resolve));
  const url =
    "http://127.0.0.1:" + srv.address().port + "/portal/services/demo/skills";
  const headers = { origin, admin: "yes", "content-type": "application/json" };
  assert.equal((await fetch(url)).status, 403);
  const { revision } = await (await fetch(url, { headers })).json();
  const skill = { name: "test-demo", description: "Lesen", body: "## Test" };
  const put = (skills, h = headers) =>
    fetch(url, {
      headers: h,
      method: "PUT",
      body: JSON.stringify({ revision, skills, confirm: true }),
    });
  assert.equal(
    (
      await fetch(url, {
        headers,
        method: "PUT",
        body: JSON.stringify({ revision, skills: [skill] }),
      })
    ).status,
    400,
  );
  assert.equal(
    (await put([skill], { ...headers, origin: "null" })).status,
    403,
  );
  for (const bad of [
    { name: "jira-lesen" },
    { name: "a--b" },
    { body: " " },
    { description: "a\nb" },
    { body: "x".repeat(32001) },
  ])
    assert.equal((await put([{ ...skill, ...bad }])).status, 400);
  assert.equal((await put([skill, skill])).status, 400);
  assert.equal((await put([skill])).status, 200);
  assert.equal((await put([])).status, 409);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(read("demo"), [skill]);
  assert.deepEqual(ownSkills(express(), managed, origin, file)("demo"), [
    skill,
  ]);
  managed.records.delete("demo");
  assert.deepEqual(read("demo"), []);
  managed.records.set("demo", { instanceId: "zwei" });
  assert.deepEqual(read("demo"), []);
});
