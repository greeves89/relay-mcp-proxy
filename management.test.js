import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import express from "express";
import { openDirectory, management } from "./directory.js";
import { legacy } from "./services.js";

async function setup(t) {
  const origin = "https://relay.example.com",
    dir = await mkdtemp(tmpdir() + "/relay-tools-");
  t.after(() => rm(dir, { recursive: true, force: true }));
  const load = async () => {
    const state = await openDirectory(dir + "/services.json", [], origin);
    state.directory.set(
      "atlassian",
      legacy({ path: "/oauth/callback" }, () => {}),
    );
    return state;
  };
  const state = await load();
  const app = express();
  app.use((req, res, next) => {
    req.person = { roles: [req.get("role")] };
    next();
  });
  management(app, state, origin);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const post = async (path, d, role = "Relay.Admin") =>
    (
      await fetch(
        "http://127.0.0.1:" + server.address().port + "/portal/services" + path,
        {
          method: "POST",
          headers: { role, "Content-Type": "application/json" },
          body: JSON.stringify(d),
        },
      )
    ).status;
  return { state, load, post };
}
test("Dienste ändern, deaktivieren, löschen und neu anlegen", async (t) => {
  const { state, post, load } = await setup(t);
  const base = {
    id: "docs",
    label: "Docs",
    url: "https://docs.example.com/mcp",
    role: "Docs.Read",
    tools: ["search"],
    auth: "none",
    transport: "http",
  };
  assert.equal(await post("", base), 201);
  const revision = state.revision("docs");
  const update = {
    ...base,
    revision,
    writeTools: ["save"],
    writeRole: "Docs.Write",
    confirmWrite: true,
  };
  for (const changes of [
    { writeRole: "Docs.Read" },
    { writeTools: ["search"] },
    { confirmWrite: false },
    { url: "https://localhost/" },
    { id: "another" },
  ])
    assert.equal(await post("/docs/update", { ...update, ...changes }), 400);
  assert.equal(await post("/docs/update", update, "Docs.Read"), 403);
  assert.equal(await post("/docs/update", update), 200);
  assert.equal(await post("/docs/update", update), 409);
  const next = await load(),
    service = next.directory.get("docs");
  assert.deepEqual([...service.allow(["Docs.Read"])], ["search"]);
  assert.deepEqual([...service.allow(["Docs.Write"])], ["save"]);
  assert.deepEqual(next.policy("docs").write, ["save"]);
  assert.equal(await post("/docs/state", { enabled: false }), 200);
  assert.equal(state.policy("docs").enabled, false);
  assert.equal(
    await post("/docs/delete", {
      revision: state.revision("docs"),
      confirm: "docs",
    }),
    200,
  );
  assert.equal((await load()).directory.has("docs"), false);
  assert.equal(await post("", base), 201);
  assert.notEqual(state.revision("docs"), revision);
});
test("Schreiben ist standardmäßig aus und erfordert explizite Rechte", async (t) => {
  const { state, post, load } = await setup(t);
  const id = "atlassian";
  assert.deepEqual(state.policy(id).write, []);
  const d = {
    revision: state.revision(id),
    read: ["getJiraIssue"],
    write: ["createJiraIssue"],
    confirmWrite: true,
  };
  for (const c of [
    { read: ["createJiraIssue"] },
    { write: ["other"] },
    { confirmWrite: false },
  ])
    assert.equal(await post("/atlassian/permissions", { ...d, ...c }), 400);
  assert.equal(await post("/atlassian/permissions", d), 200);
  const newState = await load();
  assert.deepEqual(newState.policy(id), {
    read: d.read,
    write: d.write,
    enabled: true,
  });
  assert.equal(state.revision(id), newState.revision(id));
  assert.equal(
    newState.directory.get(id).allow(["Jira.Read"]).has("createJiraIssue"),
    false,
  );
  assert.equal(
    await post("/atlassian/delete", {
      revision: state.revision(id),
      confirm: id,
    }),
    400,
  );
});
test("Parallele Speichervorgänge überschreiben keine neueren Freigaben", async (t) => {
  const { state, post } = await setup(t);
  const revision = state.revision("atlassian");
  const results = await Promise.all(
    ["getJiraIssue", "listJiraProjects"].map((tool) =>
      post("/atlassian/permissions", { revision, read: [tool], write: [] }),
    ),
  );
  assert.deepEqual(results.sort(), [200, 409]);
  assert.notEqual(state.revision("atlassian"), revision);
});
test("Keine Abfrageparameter in der angezeigten Zieladresse", async () => {
  const { registry } = await import("./services.js");
  const cfg = {
    id: "docs",
    label: "Docs",
    url: "https://docs.example.com/mcp?tools=all",
    auth: "none",
    grants: { read: ["list"] },
  };
  assert.equal(
    registry([cfg]).get("docs").displayUrl,
    "https://docs.example.com/mcp",
  );
});
test("Erweiterter Katalog bleibt optional und trennt Lesen und Schreiben", async (t) => {
  const { state, post, load } = await setup(t);
  const { catalog, read, revision } = state.describe()[0];
  assert.equal(read.length, 15);
  assert.equal(read.includes("downloadJiraIssueAttachment"), false);
  assert.equal(catalog["Jira.Write"].length, 15);
  assert.equal(catalog["Confluence.Write"].length, 42);
  const allRead = [
      ...new Set([...catalog["Jira.Read"], ...catalog["Confluence.Read"]]),
    ],
    write = [...catalog["Jira.Write"], ...catalog["Confluence.Write"]];
  assert.equal(
    write.some((n) => allRead.includes(n)),
    false,
  );
  for (const n of [
    "searchConfluence",
    "searchJiraIssuesUsingJql",
    "downloadJiraIssueAttachment",
    "getConfluenceApproval",
  ])
    assert.ok(allRead.includes(n));
  const route = "/atlassian/permissions";
  for (const name of [
    "deleteJiraIssue",
    "updateJiraScreen",
    "executeRead",
    "executeWrite",
    "executeDestructive",
  ])
    assert.equal(
      await post(route, { revision, read, write: [name], confirmWrite: true }),
      400,
    );
  assert.equal(
    await post(route, { revision, read: allRead, write, confirmWrite: true }),
    200,
  );
  assert.deepEqual((await load()).policy("atlassian"), {
    enabled: true,
    read: allRead,
    write,
  });
});
test("Bekannte Schreib- und Sammelwerkzeuge können nicht als Lesen konfiguriert werden", async (t) => {
  const { post } = await setup(t);
  for (const name of [
    "editJiraIssue",
    "enableConfluencePublicLink",
    "executeWrite",
    "executeDestructive",
    "deleteJiraIssue",
  ])
    assert.equal(
      await post("", {
        id: "docs",
        label: "Docs",
        url: "https://docs.example.com/mcp",
        role: "Docs.Read",
        tools: [name],
        auth: "none",
        transport: "http",
      }),
      400,
    );
});
test("MCP 2026 und Agent Skills nur auf Wunsch bei eigenen HTTP-Diensten", async (t) => {
  const { state, post, load } = await setup(t);
  const base = {
    id: "docs",
    label: "Docs",
    url: "https://docs.example.com/mcp",
    role: "Docs.Read",
    tools: ["search"],
    auth: "none",
    transport: "http",
  };
  const entry = (directory) => directory.describe().find((d) => d.id === base.id);
  for (const changes of [
    { skills: true },
    { modern: true, transport: "sse" },
    { modern: "true" },
    { modern: true, skills: 1 },
    { modern: null },
  ])
    assert.equal(await post("", { ...base, ...changes }), 400);
  assert.equal(await post("", base), 201);
  assert.equal(entry(state).modern, false);
  assert.equal(entry(state).skills, false);
  for (const skills of [false, true]) {
    const revision = state.revision(base.id);
    assert.equal(
      await post("/docs/update", { ...base, revision, modern: true, skills }),
      200,
    );
    const saved = entry(await load());
    assert.equal(saved.modern, true);
    assert.equal(saved.skills, skills);
    assert.notEqual(saved.revision, revision);
    assert.equal(saved.revision, state.revision(base.id));
  }
  const adapter = state.describe().find((d) => d.id === "atlassian");
  assert.equal("modern" in adapter || "skills" in adapter, false);
});
