import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import express from "express";
import { generateKeyPair, exportJWK, SignJWT } from "jose";
import { adminOidc, oidcConfig } from "./admin-oidc.js";

const origin = "https://relay.example.com",
  issuer = "https://login.example.com/tenant";
const client = "portal";
const env = {
  RELAY_OIDC_ISSUER: issuer,
  RELAY_OIDC_CLIENT_ID: client,
  RELAY_OIDC_CLIENT_SECRET: randomBytes(32).toString("base64url"),
  RELAY_OIDC_ADMIN_SUBS: JSON.stringify(["subject-a", "subject-b"]),
};
const base = "/admin/oidc";
async function setup(t, metadata = {}) {
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const key = await exportJWK(publicKey);
  const app = express(),
    logins = [],
    requests = [];
  adminOidc(
    app,
    origin,
    {
      login(req, res, identity) {
        logins.push(identity);
        res.redirect(303, "/");
      },
    },
    oidcConfig(env),
  );
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const local = fetch;
  const get = (path, headers = {}) =>
    local("http://127.0.0.1:" + server.address().port + path, {
      headers,
      redirect: "manual",
    });
  let claims = {},
    current;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const target = String(url);
    requests.push(target);
    assert.equal(options.redirect, "error");
    if (target === issuer + "/.well-known/openid-configuration")
      return Response.json({
        issuer,
        authorization_endpoint: issuer + "/authorize",
        token_endpoint: issuer + "/token",
        jwks_uri: issuer + "/keys",
        ...metadata,
      });
    if (target === issuer + "/keys")
      return Response.json({ keys: [{ ...key, kid: "one", alg: "RS256" }] });
    assert.equal(target, issuer + "/token");
    const body = options.body;
    assert.equal(options.method, "POST");
    assert.equal(body.get("redirect_uri"), origin + base + "/callback");
    assert.equal(body.get("grant_type"), "authorization_code");
    assert.equal(
      createHash("sha256")
        .update(body.get("code_verifier"))
        .digest("base64url"),
      current.get("code_challenge"),
    );
    if (
      metadata.token_endpoint_auth_methods_supported?.includes(
        "client_secret_post",
      )
    ) {
      assert.ok(body.get("client_secret") === env.RELAY_OIDC_CLIENT_SECRET);
    } else
      assert.ok(
        options.headers.Authorization ===
          "Basic " +
            Buffer.from(client + ":" + env.RELAY_OIDC_CLIENT_SECRET).toString(
              "base64",
            ),
      );
    const now = Math.floor(Date.now() / 1000);
    const token = await new SignJWT({
      iss: issuer,
      aud: client,
      sub: "subject-a",
      nonce: current.get("nonce"),
      iat: now,
      exp: now + 60,
      ...claims,
    })
      .setProtectedHeader({ alg: "RS256", kid: "one" })
      .sign(
        claims.foreignKey
          ? (await generateKeyPair("RS256")).privateKey
          : privateKey,
      );
    return Response.json({ id_token: token });
  });
  async function begin() {
    const response = await get(base);
    assert.equal(response.status, 303);
    const header = response.headers.get("set-cookie");
    for (const flag of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/"])
      assert.ok(header.includes(flag));
    const auth = new URL(response.headers.get("location"));
    assert.equal(auth.origin + auth.pathname, issuer + "/authorize");
    current = auth.searchParams;
    assert.equal(current.get("scope"), "openid");
    assert.equal(current.get("code_challenge_method"), "S256");
    assert.equal(current.get("redirect_uri"), origin + base + "/callback");
    assert.ok(current.get("nonce") && current.get("state"));
    const path = base + "/callback?code=ok&state=" + current.get("state");
    return { path, cookie: header.split(";")[0] };
  }
  async function finish(f, changes = {}) {
    claims = changes;
    return get(f.path, { cookie: f.cookie });
  }
  return { get, begin, finish, logins, requests };
}
test("OIDC ist optional, partielle oder unsichere Konfiguration stoppt den Start", () => {
  assert.equal(oidcConfig({}), null);
  for (const change of [
    { RELAY_OIDC_ISSUER: "http://example.com" },
    { RELAY_OIDC_CLIENT_SECRET: "" },
    { RELAY_OIDC_ADMIN_SUBS: "[]" },
    { RELAY_OIDC_ADMIN_SUBS: '[""]' },
    { RELAY_OIDC_ADMIN_SUBS: "*" },
  ])
    assert.throws(() => oidcConfig({ ...env, ...change }));
  assert.throws(() =>
    adminOidc(express(), "http://relay.example.com", {}, oidcConfig(env)),
  );
});
test("Browserbindung, Einmalverwendung und getrennte stabile Admin-Kennungen", async (t) => {
  const { begin, finish, logins, requests } = await setup(t);
  const f = await begin();
  assert.equal((await finish({ ...f, cookie: "wrong=1" })).status, 400);
  assert.equal((await finish({ ...f, path: f.path + "other" })).status, 400);
  assert.equal(requests.length, 1);
  assert.equal((await finish(f)).status, 303);
  assert.equal((await finish(f)).status, 400);
  assert.equal((await finish(await begin())).status, 303);
  assert.equal((await finish(await begin(), { sub: "subject-b" })).status, 303);
  assert.equal(logins[0].id, logins[1].id);
  assert.notEqual(logins[0].id, logins[2].id);
  assert.ok(!JSON.stringify(logins).includes("subject-"));
  assert.deepEqual(logins[0], {
    id: logins[0].id,
    roles: ["Relay.Admin"],
    pinAdmin: true,
    oidcAdmin: true,
  });
});
test("Signatur allein genügt nicht für die Administration", async (t) => {
  const { begin, finish, logins } = await setup(t, {
    token_endpoint_auth_methods_supported: ["client_secret_post"],
  });
  for (const change of [
    { foreignKey: true },
    { nonce: "wrong" },
    { iss: origin },
    { aud: "other" },
    { aud: [client, "other"] },
    { azp: "wrong" },
    { exp: 1 },
    { iat: 1 },
    { sub: "unknown", roles: ["Relay.Admin"] },
  ]) {
    assert.equal((await finish(await begin(), change)).status, 403);
  }
  assert.equal(logins.length, 0);
  assert.equal((await finish(await begin())).status, 303);
});
test("Abweichende Anbieteradressen erhalten keine Clientdaten", async (t) => {
  const { get, requests } = await setup(t, {
    token_endpoint: "https://other.example.com/token",
  });
  assert.equal((await get(base)).status, 502);
  assert.equal(requests.length, 1);
});
