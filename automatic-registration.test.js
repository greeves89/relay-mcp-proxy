import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { auth } from "@modelcontextprotocol/sdk/client/auth.js";
import { application } from "./app.js";
import { bridge } from "./bridge.js";

test("Fünf neue Clientprofile am selben laufenden Relay ohne Registrierungsmodus bis tools/call", async (t) => {
  const srv = createServer();
  srv.listen(0, "127.0.0.1");
  await once(srv, "listening");
  t.after(() => srv.close());
  const origin = "http://127.0.0.1:" + srv.address().port;
  const endpoint = new URL(origin + "/mcp/atlassian");
  const nonce = () => randomBytes(32).toString("base64url");
  const web =
    "https://chat.example.com/oauth/clients/mcp:relay-atlassian/callback";
  const b = bridge(
    origin,
    {
      RELAY_REGISTRATION_OPEN: "false",
      WEBUI_REDIRECT_URI: web,
      ROVO_ID: "sample",
      ROVO_SECRET: nonce(),
      ROVO_TOKEN: "https://auth.example.com/token",
      ROVO_AUTHORIZE: "https://auth.example.com/authorize",
      ROVO_MCP: "https://api.example.com/mcp",
      ROVO_AUTH_ORIGIN: "https://auth.example.com",
    },
    async () => Response.json({ access_token: nonce(), expires_in: 3600 }),
  );
  t.after(() => b.close());
  const app = application({
    origin,
    bridge: b,
    ...b,
    setupOnly: true,
    audit: () => {},
    rovo: { path: "/oauth/callback" },
    relay: async (_token, _allowed, params) =>
      params
        ? { content: [{ type: "text", text: "Projekt Demo" }] }
        : {
            tools: [
              {
                name: "listJiraProjects",
                description: "Demo",
                inputSchema: { type: "object" },
              },
            ],
          },
  });
  let registrations = 0;
  srv.on("request", (req, res) => {
    if (req.url === "/register") registrations++;
    app(req, res);
  });
  const meta = await (
    await fetch(origin + "/.well-known/oauth-authorization-server")
  ).json();
  assert.deepEqual(meta.scopes_supported, ["mcp:read"]);
  const ids = new Set();
  for (const cb of [
    web,
    web.replace(":relay", "%3Arelay"),
    "http://127.0.0.1:1456/mcp/oauth/callback",
    "http://localhost:42123/callback",
    "http://127.0.0.1:39155/callback/0123456789ab",
  ]) {
    const local = cb.startsWith("http:");
    let info, tokens, authorize, verifier;
    const state = nonce();
    const provider = {
      redirectUrl: cb,
      clientMetadata: {
        redirect_uris: [cb],
        token_endpoint_auth_method: local ? "none" : "client_secret_post",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      },
      clientInformation: () => info,
      saveClientInformation: (x) => {
        info = x;
      },
      saveTokens: (x) => {
        tokens = x;
      },
      tokens: () => tokens,
      saveCodeVerifier: (x) => {
        verifier = x;
      },
      codeVerifier: () => verifier,
      state: () => state,
      redirectToAuthorization: (x) => {
        authorize = x;
      },
    };
    assert.equal(await auth(provider, { serverUrl: endpoint }), "REDIRECT");
    ids.add(info.client_id);
    assert.equal(authorize.origin, origin);
    let response = await fetch(authorize, { redirect: "manual" });
    const cookie = response.headers.get("set-cookie").split(";")[0];
    if (local) {
      assert.equal(response.status, 200);
      const html = await response.text();
      response = await fetch(origin + "/consent", {
        method: "POST",
        headers: { origin, cookie },
        body: new URLSearchParams({
          state: html.match(/name="state" value="([\w-]+)"/)[1],
          approve: "yes",
        }),
        redirect: "manual",
      });
    }
    assert.equal(response.status, 303);
    const target = new URL(response.headers.get("location"));
    assert.equal(target.origin, "https://auth.example.com");
    const back = await fetch(
      origin +
        "/oauth/callback?code=example&state=" +
        target.searchParams.get("state"),
      { headers: { cookie }, redirect: "manual" },
    );
    assert.equal(back.status, 303);
    const final = new URL(back.headers.get("location"));
    assert.equal(final.origin + final.pathname, cb);
    assert.equal(final.searchParams.get("state"), state);
    const transport = new StreamableHTTPClientTransport(endpoint, {
      authProvider: provider,
    });
    await transport.finishAuth(final.searchParams.get("code"));
    const client = new Client({ name: "Integrationstest", version: "1" });
    try {
      await client.connect(transport);
      assert.equal(
        (await client.listTools()).tools[0].name,
        "listJiraProjects",
      );
      const result = await client.callTool({
        name: "listJiraProjects",
        arguments: {},
      });
      assert.equal(result.content[0].text, "Projekt Demo");
    } finally {
      await client.close();
    }
  }
  assert.equal(ids.size, 5);
  assert.equal(registrations, 5);
});
