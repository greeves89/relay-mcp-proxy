import { auth as sdkAuth } from "@modelcontextprotocol/sdk/client/auth.js";
import test from "node:test";
import assert from "node:assert/strict";
import { callbackType, clientPolicy } from "./clients.js";
import { openVault } from "./vault.js";
const tenant = "https://relay.example.com",
  web = "https://chat.example.com/api/mcp/auth_callback";
test("Nur exakte Loopback-Adressen, lokale Pfade und echte Ports", () => {
  for (const h of ["localhost", "127.0.0.1", "[::1]"])
    for (const p of ["/callback", "/oauth/callback", "/"])
      assert.equal(callbackType("http://" + h + ":12345" + p), "local");
  for (const u of [
    "http://localhost.example.com:5555/callback",
    "http://localhost:65536/callback",
    "http://localhost:0/callback",
    "http://127.1:5000/callback",
    "http://localhost:5000/../callback",
    "http://localhost:5000/callback#x",
    "http://localhost:5000/callback?x=1",
    "http://user@localhost:5000/callback",
    "http://localhost/callback",
    "http://[::]:3500/",
    "http://localhost:8080/wrong",
    web + "?x=1",
    "https://user@example.com/callback",
  ])
    assert.equal(callbackType(u), null, u);
  assert.equal(callbackType(web), "web");
});
test("Zeitfenster, Trennung, Widerruf und keine Wiederbelebung", (t) => {
  const db = openVault(":memory:", null, tenant);
  t.after(() => db.close());
  let now = 1;
  const policy = clientPolicy(db, () => now);
  const uri = "http://localhost:4000/callback";
  assert.equal(policy.bind(uri), undefined);
  policy.update("docs", "local", "open");
  const c = policy.bind(uri);
  assert.equal(c.service, "docs");
  assert.ok(policy.valid(c));
  assert.equal(policy.bind(web), undefined);
  now += 601000;
  assert.equal(policy.bind(uri), undefined);
  assert.ok(policy.valid(c));
  policy.update("other", "local", "open");
  assert.equal(policy.bind(uri).service, "other");
  assert.ok(policy.valid(c));
  policy.update("docs", "local", "revoke");
  assert.ok(!policy.valid(c));
  policy.update("other", "local", "close");
  policy.update("docs", "local", "open");
  assert.ok(!policy.valid(c));
  policy.update("docs", "web", "open", web);
  assert.equal(policy.bind(web).service, "docs");
  assert.equal(policy.bind(web + "2"), undefined);
  assert.throws(() =>
    policy.update("docs", "web", "open", "http://example.com/"),
  );
});

import { application } from "./app.js";
import { bridge } from "./bridge.js";
import { once } from "node:events";
import { randomBytes, createHash, randomInt } from "node:crypto";
import { openDirectory } from "./directory.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
for (const [profile, uri] of [
  ["local", "http://localhost:42123/callback"],
  ["local", "http://127.0.0.1:1456/mcp/oauth/callback"],
  ["web", web],
]) {
  test(
    (uri.includes("1456") ? "Cline" : profile) +
      " ohne WebUI: Admin-Fenster, Registrierung, Zustimmung, PKCE, Abruf und Sperre",
    async (t) => {
      const nonce = () => randomBytes(32).toString("base64url");
      const pin = String(randomInt(1e11, 1e12));
      const folder = await mkdtemp(tmpdir() + "/relay-clients-");
      t.after(() => rm(folder, { recursive: true, force: true }));
      const managed = await openDirectory(
        folder + "/services.json",
        [],
        tenant,
      );
      const b = bridge(
        tenant,
        {
          RELAY_DIRECT: "true",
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
        origin: tenant,
        bridge: b,
        ...b,
        setupOnly: true,
        managed,
        adminPin: pin,
        audit: () => {},
        rovo: { path: "/oauth/callback" },
        relay: async () => ({ tools: [] }),
      });
      const srv = app.listen(0, "127.0.0.1");
      await once(srv, "listening");
      t.after(() => srv.close());
      const base = "http://127.0.0.1:" + srv.address().port;
      const post = (path, obj, cookie = "", form = false) =>
        fetch(base + path, {
          method: "POST",
          redirect: "manual",
          headers: {
            origin: tenant,
            cookie,
            "content-type": form
              ? "application/x-www-form-urlencoded"
              : "application/json",
          },
          body: form ? new URLSearchParams(obj) : JSON.stringify(obj),
        });
      const reg = () =>
        post("/register", {
          redirect_uris: [uri],
          token_endpoint_auth_method: "none",
        });
      const path = "/portal/services/atlassian/clients";
      assert.equal(
        (await post(path, { profile, action: "open", uri })).status,
        401,
      );
      assert.equal((await reg()).status, 403);
      const admin = await post("/admin/login", { pin });
      const cookie = admin.headers.get("set-cookie").split(";")[0];
      const change = (action) => post(path, { profile, action, uri }, cookie);
      assert.equal((await change("open")).status, 200);
      let info, location;
      const sdk = {
        redirectUrl: uri,
        clientMetadata: {
          redirect_uris: [uri],
          client_name: "Relay test",
          token_endpoint_auth_method: "none",
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
        },
        clientInformation: () => info,
        saveClientInformation: (x) => {
          info = x;
        },
        tokens: () => undefined,
        saveCodeVerifier: () => {},
        state: () => nonce(),
        redirectToAuthorization: (url) => {
          location = url;
        },
      };
      const fetchFn = async (url, options) => {
        const u = new URL(url);
        assert.equal(u.origin, tenant);
        return fetch(base + u.pathname + u.search, options);
      };
      assert.equal(
        await sdkAuth(sdk, { serverUrl: tenant + "/mcp/atlassian", fetchFn }),
        "REDIRECT",
      );
      assert.equal(location.pathname, "/authorize");
      assert.equal(
        location.searchParams.get("resource"),
        tenant + "/mcp/atlassian",
      );
      assert.equal(location.searchParams.get("redirect_uri"), uri);
      const { client_id } = info;
      assert.equal((await change("close")).status, 200);
      assert.equal((await reg()).status, 403);
      const verifier = nonce(),
        state = nonce();
      const redirect_uri = uri
        .replace("42123", "42345")
        .replace(":1456/", ":1461/");
      const args = {
        response_type: "code",
        redirect_uri,
        client_id,
        state,
        resource: tenant + "/mcp/atlassian",
        code_challenge_method: "S256",
        code_challenge: createHash("sha256")
          .update(verifier)
          .digest("base64url"),
      };
      const auth = (opts) =>
        fetch(
          base + "/authorize?" + new URLSearchParams({ ...args, ...opts }),
          { redirect: "manual" },
        );
      for (const item of [
        { redirect_uri: uri + "wrong" },
        { resource: tenant + "/mcp/m365" },
        { code_challenge_method: "plain" },
      ])
        assert.equal((await auth(item)).status, 400);
      const first = await auth();
      assert.equal(first.status, 200);
      const html = await first.text();
      assert.ok(html.includes(redirect_uri));
      const browser = first.headers.get("set-cookie").split(";")[0];
      const accepted = await post(
        "/consent",
        {
          state: html.match(/name="state" value="([\w-]+)"/)[1],
          approve: "yes",
        },
        browser,
        true,
      );
      assert.equal(accepted.status, 303);
      const up = new URL(accepted.headers.get("location"));
      assert.equal(
        up.searchParams.get("redirect_uri"),
        tenant + "/oauth/callback",
      );
      const back = await fetch(
        base +
          "/oauth/callback?code=example&state=" +
          up.searchParams.get("state"),
        { headers: { cookie: browser }, redirect: "manual" },
      );
      assert.equal(back.status, 303);
      const url = new URL(back.headers.get("location"));
      assert.equal(url.origin + url.pathname, redirect_uri);
      const token = (address) =>
        post(
          "/token",
          {
            client_id,
            redirect_uri: address,
            grant_type: "authorization_code",
            code: url.searchParams.get("code"),
            code_verifier: verifier,
          },
          "",
          true,
        );
      assert.equal((await token(redirect_uri + "wrong")).status, 400);
      const response = await token(redirect_uri);
      assert.equal(response.status, 200);
      const grant = await response.json();
      assert.ok((await b.verify(grant.access_token, "atlassian")).allowed.size);
      await assert.rejects(b.verify(grant.access_token, "m365"));
      assert.equal((await change("revoke")).status, 200);
      await assert.rejects(b.verify(grant.access_token, "atlassian"));
      assert.equal((await auth()).status, 400);
    },
  );
}
