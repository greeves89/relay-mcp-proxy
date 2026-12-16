import { openVault } from "./vault.js";
import test from "node:test";
import assert from "node:assert/strict";
import { application } from "./app.js";
import { openDirectory } from "./directory.js";
import { bridge } from "./bridge.js";
import { once } from "node:events";
import { randomBytes, randomInt, createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
const rnd = () => randomBytes(32).toString("base64url");
const origin = "https://relay.example.com",
  chat = "https://chat.example.com";
const uri = (id) => chat + "/oauth/clients/mcp:relay-" + id + "/callback";
const key = randomBytes(32).toString("base64");
async function setup(t, scope, lifetime = 100) {
  const path = mkdtempSync(tmpdir() + "/oauth-");
  t.after(() => rmSync(path, { recursive: true, force: true }));
  const testPin = String(randomInt(1e11, 1e12));
  const managed = await openDirectory(path + "/list.json", [], origin);
  const env = {
    RELAY_REGISTRATION_OPEN: "true",
    RELAY_STATE_KEY: key,
    WEBUI_REDIRECT_URI: uri("atlassian"),
    ROVO_ID: "demo",
    ROVO_SECRET: rnd(),
    ROVO_TOKEN: "https://auth.example.com/token",
    ROVO_AUTHORIZE: "https://auth.example.com/auth",
    ROVO_MCP: "https://docs.example.com/mcp",
    ROVO_AUTH_ORIGIN: "https://auth.example.com",
  };
  let b,
    s,
    url,
    refreshes = 0;
  const provider = rnd();
  async function run() {
    if (s) {
      s.close();
      b.close();
    }
    b = bridge(
      origin,
      env,
      async (_url, { body }) => {
        if (body.get("grant_type") === "refresh_token") refreshes++;
        return Response.json({
          access_token: provider,
          scope,
          expires_in: lifetime,
          refresh_token: rnd(),
        });
      },
      { dbPath: path + "/oauth.sqlite" },
    );
    const app = application({
      origin,
      bridge: b,
      ...b,
      setupOnly: true,
      adminPin: testPin,
      managed,
      audit: () => {},
      rovo: { path: "/oauth/callback" },
    });
    s = app.listen(0, "127.0.0.1");
    await once(s, "listening");
    url = "http://127.0.0.1:" + s.address().port;
  }
  await run();
  t.after(() => {
    s.close();
    b.close();
  });
  const req = (route, opts = {}) =>
    fetch(url + route, { redirect: "manual", ...opts });
  async function register(id) {
    return req("/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        redirect_uris: [uri(id)],
        token_endpoint_auth_method: "none",
      }),
    });
  }
  async function auth(id, client_id, scope) {
    const verifier = rnd(),
      state = rnd();
    const res = await req(
      "/authorize?" +
        new URLSearchParams({
          client_id,
          redirect_uri: uri(id),
          response_type: "code",
          state,
          code_challenge_method: "S256",
          code_challenge: createHash("sha256")
            .update(verifier)
            .digest("base64url"),
          ...(scope ? { scope } : {}),
        }),
    );
    const cookie = res.headers.get("set-cookie")?.split(";")[0];
    let done;
    if (id === "atlassian") {
      const redirect = new URL(res.headers.get("location"));
      if (scope?.includes("write"))
        assert.match(redirect.searchParams.get("scope"), /write:jira/);
      done = await req(
        "/oauth/callback?code=ok&state=" + redirect.searchParams.get("state"),
        { headers: { cookie } },
      );
    } else {
      const html = await res.text();
      const code = html.match(/name="state" value="([\w-]+)"/)?.[1];
      assert.ok(code);
      done = await req("/consent", {
        method: "POST",
        headers: { origin, cookie },
        body: new URLSearchParams({ state: code, approve: "yes" }),
      });
    }
    assert.equal(done.status, 303);
    const back = new URL(done.headers.get("location"));
    assert.equal(back.searchParams.get("state"), state);
    return (
      await token({
        client_id,
        code: back.searchParams.get("code"),
        redirect_uri: uri(id),
        code_verifier: verifier,
        grant_type: "authorization_code",
      })
    ).json();
  }
  const token = (data) =>
    req("/token", { method: "POST", body: new URLSearchParams(data) });
  return {
    testPin,
    run,
    register,
    auth,
    token,
    env,
    managed,
    path,
    provider,
    req,
    sessions: () => b.listSessions(),
    revoke: (id) => b.revokeSession(id),
    verify: (...args) => b.verify(...args),
    refreshes: () => refreshes,
  };
}
test("Dauerhafte Clients, verschlüsselte Verbindungen und einmalige Rotation", async (t) => {
  const x = await setup(t);
  const { client_id } = await (await x.register("atlassian")).json();
  const g = await x.auth("atlassian", client_id);
  assert.ok(g.refresh_token);
  x.env.RELAY_REGISTRATION_OPEN = "false";
  await x.run();
  assert.equal((await x.register("atlassian")).status, 201);
  await x.verify(g.access_token, "atlassian");
  const input = {
    grant_type: "refresh_token",
    client_id,
    refresh_token: g.refresh_token,
  };
  const rr = await Promise.all([x.token(input), x.token(input)]);
  assert.deepEqual(rr.map((r) => r.status).sort(), [200, 400]);
  assert.equal(x.refreshes(), 1);
  const next = await rr.find((r) => r.ok).json();
  assert.notEqual(next.refresh_token, g.refresh_token);
  await assert.rejects(x.verify(g.access_token, "atlassian"));
  await x.verify(next.access_token, "atlassian");
  assert.ok(!readFileSync(x.path + "/oauth.sqlite").includes(x.provider));
  await x.auth("atlassian", client_id);
});
test("Nur freigegebene Tools, getrennte Dienste, Neuanmeldung nach Änderungen", async (t) => {
  const x = await setup(t);
  await x.managed.save("docs", {
    id: "docs",
    label: "Docs",
    url: "https://docs.example.com/mcp",
    role: "Docs.Read",
    tools: ["lookup"],
    writeTools: [],
    auth: "none",
    transport: "http",
    enabled: true,
  });
  const docs = await (await x.register("docs")).json();
  const a = await x.auth("docs", docs.client_id);
  const identity = await x.verify(a.access_token, "docs");
  assert.deepEqual([...identity.allowed], ["lookup"]);
  await assert.rejects(x.verify(a.access_token, "atlassian"));
  const { client_id } = await (await x.register("atlassian")).json();
  const old = await x.auth("atlassian", client_id);
  await x.managed.save("atlassian", {
    id: "atlassian",
    enabled: true,
    read: ["getJiraIssue"],
    write: ["createJiraIssue"],
  });
  await assert.rejects(x.verify(old.access_token, "atlassian"));
  const write = await x.auth("atlassian", client_id, "mcp:read mcp:write");
  const perms = (await x.verify(write.access_token, "atlassian")).allowed;
  assert.ok(perms.has("createJiraIssue") && !perms.has("editJiraIssue"));
  const read = await x.auth("atlassian", client_id, "mcp:read");
  assert.ok(
    !(await x.verify(read.access_token, "atlassian")).allowed.has(
      "createJiraIssue",
    ),
  );
});
test("Eine eingeschränkte Anbieterfreigabe kann keine weiteren Schreibrechte vermitteln", async (t) => {
  const x = await setup(
    t,
    "read:jira:agent-interface write:jira:agent-interface",
  );
  await x.managed.save("atlassian", {
    id: "atlassian",
    enabled: true,
    read: ["getJiraIssue"],
    write: ["createJiraIssue", "createConfluencePage"],
  });
  const { client_id } = await (await x.register("atlassian")).json();
  const g = await x.auth("atlassian", client_id, "mcp:read mcp:write");
  const perms = (await x.verify(g.access_token, "atlassian")).allowed;
  assert.ok(perms.has("createJiraIssue"));
  assert.ok(!perms.has("createConfluencePage"));
});
test("Anbietererneuerung deckt die nächste Relay-Laufzeit ab, langlebige Tokens bleiben erhalten", async (t) => {
  for (const [seconds, expected] of [
    [1800, 1],
    [7200, 0],
  ]) {
    const x = await setup(t, undefined, seconds);
    const { client_id } = await (await x.register("atlassian")).json();
    const grant = await x.auth("atlassian", client_id);
    const r = await x.token({
      grant_type: "refresh_token",
      client_id,
      refresh_token: grant.refresh_token,
    });
    assert.equal(r.status, 200);
    assert.equal(x.refreshes(), expected);
  }
});
test("Sitzungen migrieren, Rotation überstehen und einzeln widerrufen", async (t) => {
  const x = await setup(t);
  const { client_id } = await (await x.register("atlassian")).json();
  const first = await x.auth("atlassian", client_id);
  const second = await x.auth("atlassian", client_id);
  const file = x.path + "/oauth.sqlite";
  // Alte verschlüsselte Einträge, bei einem ist nur noch der Refresh gültig.
  const v = openVault(file, key, origin);
  for (const grant of [first, second]) {
    for (const kind of ["access", "refresh"]) {
      const k = createHash("sha256")
        .update(grant[kind + "_token"])
        .digest("base64url");
      const record = v.get(kind, k);
      delete record.sessionId;
      delete record.created;
      if (grant === first && kind === "access") v.remove(kind, k);
      else
        v.set(
          kind,
          k,
          record,
          kind === "access" ? record.expiry : record.deadline,
        );
    }
  }
  v.close();
  await x.run();
  await x.verify(second.access_token, "atlassian");
  const sessions = x.sessions();
  assert.equal(sessions.length, 2);
  assert.notEqual(sessions[0].id, sessions[1].id);
  for (const row of sessions) {
    assert.deepEqual(Object.keys(row).sort(), [
      "created",
      "expires",
      "id",
      "service",
      "write",
    ]);
    assert.ok(row.created <= Date.now() && row.expires > Date.now());
    assert.ok(!readFileSync(file).includes(row.id));
  }
  await x.run();
  assert.deepEqual(x.sessions(), sessions);
  const refresh = (g) =>
    x.token({
      grant_type: "refresh_token",
      client_id,
      refresh_token: g.refresh_token,
    });
  const rotated = await (await refresh(first)).json();
  await x.verify(rotated.access_token, "atlassian");
  assert.deepEqual(x.sessions(), sessions);
  assert.equal(x.revoke(sessions[0].id), true);
  assert.equal(x.revoke(sessions[0].id), false);
  assert.equal(x.sessions().length, 1);
  const results = await Promise.all(
    [rotated, second].map(async (g) => {
      const valid = await x.verify(g.access_token, "atlassian").then(
        () => true,
        () => false,
      );
      assert.equal((await refresh(g)).ok, valid);
      return valid;
    }),
  );
  assert.equal(results.filter(Boolean).length, 1);
});

test("Mehrere Dienste verlangen eine eindeutige Ressource und getrennte Freigaben", async (t) => {
  const x = await setup(t);
  await x.managed.save("docs", {
    id: "docs",
    label: "Docs",
    url: "https://docs.example.com/mcp",
    role: "Docs.Read",
    tools: ["lookup"],
    writeTools: [],
    auth: "none",
    transport: "http",
    enabled: true,
  });
  const cb = "http://localhost:5000/callback";
  const register = () =>
    x.req("/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        redirect_uris: [cb],
        token_endpoint_auth_method: "none",
      }),
    });
  const auth = (id, service) =>
    x.req(
      "/authorize?" +
        new URLSearchParams({
          client_id: id,
          redirect_uri: cb,
          response_type: "code",
          state: rnd(),
          code_challenge_method: "S256",
          code_challenge: rnd(),
          ...(service ? { resource: origin + "/mcp/" + service } : {}),
        }),
    );
  const first = await (await register()).json();
  assert.equal((await auth(first.client_id, "docs")).status, 400);
  const admin = await x.req("/admin/login", {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ pin: x.testPin }),
  });
  const cookie = admin.headers.get("set-cookie").split(";")[0];
  const change = (action) =>
    x.req("/portal/services/docs/clients", {
      method: "POST",
      headers: { origin, cookie, "content-type": "application/json" },
      body: JSON.stringify({ profile: "local", action }),
    });
  assert.equal((await change("open")).status, 200);
  const second = await (await register()).json();
  assert.equal((await auth(first.client_id, "docs")).status, 400);
  assert.equal((await auth(second.client_id)).status, 400);
  for (const id of ["docs", "atlassian"])
    assert.equal((await auth(second.client_id, id)).status, 200);
  assert.equal((await change("revoke")).status, 200);
  assert.equal((await auth(second.client_id, "docs")).status, 400);
  assert.equal((await auth(second.client_id, "atlassian")).status, 200);
  x.env.RELAY_DCR_DISABLED = "true";
  assert.equal((await register()).status, 403);
  assert.equal((await x.register("atlassian")).status, 403);
});
