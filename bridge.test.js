import test from "node:test";
import assert from "node:assert/strict";
import { application } from "./app.js";
import { bridge } from "./bridge.js";
import { once } from "node:events";
import { randomBytes, createHash } from "node:crypto";
test("Chat → OAuth → persönlicher MCP-Katalog, nur erlaubter Rückruf, Einmalcode und PKCE", async (t) => {
  const origin = "https://relay.example.com",
    uri = "https://chat.example.com/oauth/clients/mcp:relay-atlassian/callback";
  const random = () => randomBytes(32).toString("base64url");
  const provider = random();
  const b = bridge(
    origin,
    {
      RELAY_REGISTRATION_OPEN: "true",
      WEBUI_REDIRECT_URI: uri,
      ROVO_ID: "demo",
      ROVO_SECRET: random(),
      ROVO_TOKEN: "https://auth.example.com/token",
      ROVO_AUTHORIZE: "https://auth.example.com/auth",
      ROVO_MCP: "https://docs.example.com/mcp",
      ROVO_AUTH_ORIGIN: "https://auth.example.com",
    },
    async () => Response.json({ access_token: provider, expires_in: 3600 }),
  );
  const app = application({
    origin,
    bridge: b,
    ...b,
    setupOnly: true,
    audit: () => {},
    rovo: { path: "/oauth/callback" },
    relay: async (v) => {
      assert.equal(v, provider);
      return {
        tools: [{ name: "listJiraProjects", inputSchema: { type: "object" } }],
      };
    },
  });
  const s = app.listen(0, "127.0.0.1");
  await once(s, "listening");
  t.after(() => s.close());
  const root = "http://127.0.0.1:" + s.address().port;
  const register = (url) =>
    fetch(root + "/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        redirect_uris: [url],
        token_endpoint_auth_method: "none",
      }),
    });
  assert.equal((await register(uri + "other")).status, 400);
  const { client_id } = await (await register(uri)).json();
  const verifier = random();
  const auth = await fetch(
    root +
      "/authorize?" +
      new URLSearchParams({
        client_id,
        redirect_uri: uri,
        state: random(),
        response_type: "code",
        code_challenge_method: "S256",
        code_challenge: createHash("sha256")
          .update(verifier)
          .digest("base64url"),
      }),
    { redirect: "manual" },
  );
  const state = new URL(auth.headers.get("location")).searchParams.get("state");
  const callback = root + "/oauth/callback?code=mock&state=" + state;
  assert.equal((await fetch(callback)).status, 400);
  const done = await fetch(callback, {
    headers: { cookie: auth.headers.get("set-cookie").split(";")[0] },
    redirect: "manual",
  });
  const code = new URL(done.headers.get("location")).searchParams.get("code");
  const token = (v) =>
    fetch(root + "/token", {
      method: "POST",
      body: new URLSearchParams({
        code,
        client_id,
        redirect_uri: uri,
        grant_type: "authorization_code",
        code_verifier: v,
      }),
    });
  assert.equal((await token(random())).status, 400);
  const grant = await (await token(verifier)).json();
  assert.ok(grant.access_token && grant.access_token !== provider);
  assert.equal((await token(verifier)).status, 400);
  const r = await fetch(root + "/mcp/atlassian", {
    method: "POST",
    headers: {
      authorization: "Bearer " + grant.access_token,
      accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ jsonrpc: "2.0", method: "tools/list", id: 1 }),
  });
  assert.equal((await r.json()).result.tools[0].name, "listJiraProjects");
});
