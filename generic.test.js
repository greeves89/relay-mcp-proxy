import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomBytes, createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { application } from "./app.js";
import { bridge } from "./bridge.js";
import { openDirectory } from "./directory.js";

const origin = "https://relay.example.com";
import { registerM365 } from "./m365.js";
import { base as agents, fixture } from "./m365.fixture.js";
const nonce = () => randomBytes(32).toString("base64url");
const challenge = (v) => createHash("sha256").update(v).digest("base64url");
const docs = {
  id: "docs",
  label: "Docs",
  url: "https://docs.example.com/mcp",
  role: "Docs.Read",
  tools: ["lookup"],
  writeRole: "Docs.Write",
  writeTools: ["save"],
  auth: "oauth",
  transport: "http",
  enabled: true,
  oauth: {
    clientId: "docs-demo",
    scope: "records",
    resource: "https://docs.example.com/mcp",
    authorize: "https://login.example.com/authorize",
    token: "https://login.example.com/token",
  },
};

async function setup(t, config = docs) {
  const redirect_uri =
    "https://chat.example.com/oauth/clients/mcp:relay-" +
    config.id +
    "/callback";
  const path = await mkdtemp(tmpdir() + "/relay-generic-");
  t.after(() => rm(path, { recursive: true, force: true }));
  const managed = await openDirectory(path + "/list.json", [], origin);
  await managed.save(config.id, config);
  const service = managed.directory.get(config.id);
  const pending = new Map(),
    people = new Map(),
    calls = [];
  const callback = "/oauth/" + config.id + "/callback";
  // Nur die Anbietergrenze ersetzen. Relay muss beide PKCE-Strecken selbst verarbeiten.
  service.provider.exchange = async (fields) => {
    const flow = pending.get(fields.code);
    assert.equal(fields.grant_type, "authorization_code");
    assert.equal(fields.redirect_uri, origin + callback);
    assert.equal(challenge(fields.code_verifier), flow.challenge);
    pending.delete(fields.code);
    const access_token = nonce();
    people.set(access_token, flow.person);
    return { access_token, refresh_token: nonce(), expires_in: 3600 };
  };
  service.relay = async (token, allowed, params) => {
    const person = people.get(token);
    assert.ok(person);
    if (!params)
      return {
        tools: [...allowed].map((name) => ({
          name,
          inputSchema: { type: "object" },
        })),
      };
    calls.push([person, params.name]);
    return { content: [{ type: "text", text: person }] };
  };
  const b = bridge(origin, {
    RELAY_REGISTRATION_OPEN: "true",
    WEBUI_REDIRECT_URI: redirect_uri,
  });
  t.after(() => b.close());
  const app = application({
    origin,
    ...b,
    bridge: b,
    setupOnly: true,
    managed,
    audit: () => {},
  });
  const s = app.listen(0, "127.0.0.1");
  await once(s, "listening");
  t.after(() => s.close());
  const base = "http://127.0.0.1:" + s.address().port;
  const req = (path, opts = {}) =>
    fetch(base + path, { redirect: "manual", ...opts });
  const reg = await req("/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      redirect_uris: [redirect_uri],
      token_endpoint_auth_method: "none",
    }),
  });
  assert.equal(reg.status, 201);
  const { client_id } = await reg.json();
  const post = (path, body, headers = {}) =>
    req(path, { method: "POST", headers, body: new URLSearchParams(body) });
  async function start(person, write = false) {
    const verifier = nonce(),
      state = nonce();
    let r = await req(
      "/authorize?" +
        new URLSearchParams({
          client_id,
          redirect_uri,
          response_type: "code",
          state,
          code_challenge: challenge(verifier),
          code_challenge_method: "S256",
          scope: write ? "mcp:read mcp:write" : "mcp:read",
          resource: origin + "/mcp/" + config.id,
        }),
    );
    const cookie = r.headers.get("set-cookie").split(";")[0];
    if (r.status === 200) {
      const html = await r.text();
      assert.ok(html.includes(config.url) && html.includes(config.tools[0]));
      assert.equal(html.includes("<h2>Schreiben</h2>"), write);
      const consent = html.match(/name="state" value="([\w-]+)"/)?.[1];
      assert.ok(consent);
      r = await post(
        "/consent",
        { state: consent, approve: "yes" },
        { origin, cookie },
      );
    } else assert.equal(write, false);
    assert.equal(r.status, 303);
    const url = new URL(r.headers.get("location"));
    const q = url.searchParams;
    assert.equal(url.origin + url.pathname, config.oauth.authorize);
    assert.equal(q.get("client_id"), config.oauth.clientId);
    assert.equal(q.get("scope"), config.oauth.scope);
    assert.equal(q.get("resource"), config.oauth.resource ?? null);
    assert.equal(q.get("redirect_uri"), origin + callback);
    assert.equal(q.get("code_challenge_method"), "S256");
    const code = nonce();
    pending.set(code, { person, challenge: q.get("code_challenge") });
    const route =
      callback + "?" + new URLSearchParams({ code, state: q.get("state") });
    return { cookie, route, verifier, state };
  }
  async function finish(f) {
    const r = await req(f.route, { headers: { cookie: f.cookie } });
    assert.equal(r.status, 303);
    const url = new URL(r.headers.get("location"));
    assert.equal(url.origin + url.pathname, redirect_uri);
    assert.equal(url.searchParams.get("state"), f.state);
    const token = await post("/token", {
      client_id,
      redirect_uri,
      code: url.searchParams.get("code"),
      code_verifier: f.verifier,
      grant_type: "authorization_code",
    });
    assert.equal(token.status, 200);
    return token.json();
  }
  async function connect(g) {
    const client = new Client({ name: "test", version: "1" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(base + "/mcp/" + config.id), {
        requestInit: { headers: { Authorization: "Bearer " + g.access_token } },
      }),
    );
    t.after(() => client.close());
    return client;
  }
  return {
    managed,
    start,
    finish,
    connect,
    req,
    calls,
    revoke: (token) => post("/revoke", { client_id, token }),
  };
}
test("Derselbe WebUI-Client trennt zwei OAuth-Konten, Werkzeuge und Widerrufe", async (t) => {
  const { start, finish, req, connect, calls, revoke } = await setup(t);
  const [a, b] = await Promise.all([start("A"), start("B", true)]);
  assert.equal(
    (await req(a.route, { headers: { cookie: b.cookie } })).status,
    400,
  );
  const [reader, writer] = await Promise.all([finish(a), finish(b)]);
  assert.equal(
    (await req(a.route, { headers: { cookie: a.cookie } })).status,
    400,
  );
  const [read, write] = await Promise.all([connect(reader), connect(writer)]);
  assert.deepEqual(
    (await read.listTools()).tools.map((t) => t.name),
    ["lookup"],
  );
  assert.deepEqual(
    (await write.listTools()).tools.map((t) => t.name),
    ["lookup", "save"],
  );
  await assert.rejects(read.callTool({ name: "save", arguments: {} }));
  assert.equal(
    (await write.callTool({ name: "save", arguments: {} })).content[0].text,
    "B",
  );
  assert.equal(
    (await read.callTool({ name: "lookup", arguments: {} })).content[0].text,
    "A",
  );
  assert.deepEqual(calls, [
    ["B", "save"],
    ["A", "lookup"],
  ]);
  assert.equal((await revoke(writer.access_token)).status, 200);
  assert.equal(
    (
      await req("/mcp/docs", {
        method: "POST",
        headers: { Authorization: "Bearer " + writer.access_token },
      })
    ).status,
    401,
  );
  assert.equal(
    (await read.callTool({ name: "lookup", arguments: {} })).content[0].text,
    "A",
  );
});
test("Geänderte Freigabe sperrt laufende OAuth-Anmeldung und bestehende Sitzung", async (t) => {
  const { managed, start, finish, req } = await setup(t);
  const session = await finish(await start("A", true));
  const pending = await start("B", true);
  await managed.save("docs", { ...docs, writeTools: [] });
  assert.equal(
    (await req(pending.route, { headers: { cookie: pending.cookie } })).status,
    400,
  );
  assert.equal(
    (
      await req("/mcp/docs", {
        method: "POST",
        headers: { Authorization: "Bearer " + session.access_token },
      })
    ).status,
    401,
  );
});

test("M365-Vorlage bindet beide PKCE-Strecken ans jeweilige Konto und sperrt Versand", async (t) => {
  const config = await registerM365(agents, origin, fixture().send);
  const { start, finish, connect, calls } = await setup(t, {
    ...config,
    enabled: true,
  });
  const [a, b] = await Promise.all([start("A"), start("B")]);
  const [one, two] = await Promise.all([
    finish(a).then(connect),
    finish(b).then(connect),
  ]);
  for (const [client, person] of [
    [one, "A"],
    [two, "B"],
  ]) {
    const tools = (await client.listTools()).tools.map((x) => x.name);
    assert.deepEqual(tools, config.tools);
    for (const name of [
      "ms_read_email",
      "ms_list_chat_messages",
      "ms_list_calendar_events",
    ]) {
      const result = await client.callTool({ name, arguments: {} });
      assert.equal(result.content[0].text, person);
    }
    await assert.rejects(
      client.callTool({ name: "ms_send_email", arguments: {} }),
    );
  }
  assert.equal(calls.length, 6);
  assert.ok(calls.every(([, name]) => config.tools.includes(name)));
});
