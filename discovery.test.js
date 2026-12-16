import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import express from "express";
import { openDirectory, management, dispatcher } from "./directory.js";
import { discovery } from "./discovery.js";

const origin = "https://relay.example.com";
const service = {
  url: "https://docs.example.com/mcp",
  transport: "http",
  auth: "none",
  modern: false,
};
async function setup(t) {
  const path = await mkdtemp(tmpdir() + "/relay-discovery-");
  t.after(() => rm(path, { recursive: true, force: true }));
  const managed = await openDirectory(path + "/list.json", [], origin);
  const person = { roles: ["Relay.Admin"], pinAdmin: true };
  const links = {};
  const app = express();
  app.use((req, res, next) => {
    req.person = person;
    next();
  });
  management(app, managed, origin);
  discovery(app, managed, origin, links);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const localFetch = fetch;
  const post = (body, from = origin) =>
    localFetch(
      "http://127.0.0.1:" + server.address().port + "/portal/services/discover",
      {
        method: "POST",
        headers: { origin: from, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    );
  return { managed, person, links, post };
}
test("Öffentliche HTTPS-Dienste liefern nur gültige Namen, ohne Token und ohne Rechtevergabe", async (t) => {
  const { post, managed } = await setup(t);
  const names = ["lookup", "save", "lookup", "unzulässig "];
  let modern = false;
  const requests = [];
  t.mock.method(globalThis, "fetch", async (target, opts) => {
    assert.equal(String(target), service.url);
    assert.equal(opts.dispatcher, dispatcher);
    assert.equal(opts.redirect, "error");
    assert.equal(new Headers(opts.headers).has("Authorization"), false);
    if (opts.method === "GET") return new Response(null, { status: 405 });
    const { id, method } = JSON.parse(opts.body);
    requests.push(method);
    if (method === "notifications/initialized")
      return new Response(null, { status: 202 });
    const result =
      method === "server/discover"
        ? { supportedVersions: ["2026-07-28"], capabilities: { tools: {} } }
        : method === "initialize"
          ? {
              protocolVersion: "2025-11-25",
              capabilities: { tools: {} },
              serverInfo: { name: "test", version: "1" },
            }
          : {
              tools: names.map((name) => ({
                name,
                description: "Intern",
                inputSchema: { type: "object" },
              })),
            };
    return Response.json({
      jsonrpc: "2.0",
      id,
      result: modern
        ? { ...result, resultType: "complete", ttlMs: 0, cacheScope: "private" }
        : result,
    });
  });
  for (modern of [false, true]) {
    const res = await post({ ...service, modern });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { tools: ["lookup", "save"] });
  }
  assert.equal(managed.records.size, 0);
  assert.deepEqual(requests, [
    "initialize",
    "notifications/initialized",
    "tools/list",
    "server/discover",
    "tools/list",
  ]);
});
test("Kein Netzwerk für fremde Ursprünge, ungeprüfte Ziele, mitgelieferte Tokens und fehlende Rechte", async (t) => {
  const { post, person } = await setup(t);
  const f = t.mock.method(globalThis, "fetch", async () => {
    throw Error();
  });
  for (const url of [
    "https://localhost/mcp",
    "https://127.0.0.1/mcp",
    origin + "/mcp",
    "https://docs.example.com/mcp?token=demo",
    "http://docs.example.com/mcp",
  ])
    assert.equal((await post({ ...service, url })).status, 400);
  assert.equal((await post({ ...service, token: "demo" })).status, 400);
  assert.equal((await post({ ...service, auth: "oauth" })).status, 422);
  assert.equal((await post(service, "https://other.example.com")).status, 403);
  person.roles = [];
  assert.equal((await post(service)).status, 403);
  assert.equal(f.mock.callCount(), 0);
});
test("Persönliche Anmeldung gilt nur für dieselbe Person und unveränderte Dienstadresse", async (t) => {
  const { managed, post, links, person } = await setup(t);
  const id = "docs";
  await managed.save(id, {
    ...service,
    id,
    auth: "oauth",
    enabled: true,
    label: "Docs",
    tools: ["lookup"],
    writeTools: [],
    role: "Docs.Read",
    oauth: {
      clientId: "docs",
      scope: "read",
      authorize: "https://docs.example.com/login",
      token: "https://docs.example.com/token",
    },
  });
  const s = managed.directory.get(id);
  const body = {
    ...service,
    id,
    auth: "oauth",
    revision: managed.revision(id),
  };
  const keys = [],
    tokens = new Map();
  links.access = async (key) => {
    keys.push(key);
    const token = randomBytes(32).toString("base64url");
    tokens.set(token, key);
    return token;
  };
  s.relay = async (token, allowed, params) => {
    assert.equal(params, undefined);
    assert.ok(tokens.get(token) === s.key(person.id));
    assert.equal(allowed.has("lookup"), false);
    assert.equal(allowed.has("save"), false);
    return { tools: [] };
  };
  person.id = "one";
  person.roles.push("Docs.Read");
  assert.equal((await post(body)).status, 422);
  person.pinAdmin = false;
  assert.equal(
    (await post({ ...body, url: "https://other.example.com/mcp" })).status,
    422,
  );
  assert.equal((await post({ ...body, revision: "old" })).status, 409);
  assert.equal(keys.length, 0);
  for (const id of ["one", "two"]) {
    person.id = id;
    assert.deepEqual(await (await post(body)).json(), {
      tools: ["lookup", "save"],
    });
  }
  assert.deepEqual(keys, [s.key("one"), s.key("two")]);
  assert.deepEqual(managed.policy(id).read, ["lookup"]);
  assert.deepEqual(managed.policy(id).write, []);
});
