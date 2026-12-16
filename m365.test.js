import test from "node:test";
import assert from "node:assert/strict";
import { registerM365 } from "./m365.js";

const origin = "https://relay.example.com";
const base = "https://agents.example.com";
function fixture(patch = {}) {
  const calls = [];
  async function send(url, opts) {
    calls.push(url);
    assert.equal(opts.redirect, "error");
    assert.ok(opts.dispatcher);
    if (url.endsWith("/.well-known/oauth-protected-resource"))
      return Response.json({
        resource: base + "/api/v1/mcp/msgraph",
        authorization_servers: [base],
        scopes_supported: ["msgraph"],
      });
    if (url.endsWith("/.well-known/oauth-authorization-server"))
      return Response.json({
        issuer: base,
        authorization_endpoint: base + "/api/v1/oauth/authorize",
        token_endpoint: base + "/api/v1/oauth/token",
        registration_endpoint: base + "/api/v1/oauth/register",
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        ...patch,
      });
    assert.equal(url, base + "/api/v1/oauth/register");
    const body = JSON.parse(opts.body);
    assert.deepEqual(body.redirect_uris, [origin + "/oauth/m365/callback"]);
    assert.equal(body.token_endpoint_auth_method, "none");
    return Response.json({ ...body, client_id: "sample" }, { status: 201 });
  }
  return { calls, send };
}
test("M365 registriert genau einen öffentlichen Client mit festem Rückruf und fünf Lesewerkzeugen", async () => {
  const { send, calls } = fixture();
  const d = await registerM365(base + "/", origin, send);
  assert.equal(calls.length, 3);
  assert.equal(d.oauth.scope, "msgraph");
  assert.equal(d.oauth.clientId, "sample");
  assert.equal(d.tools.length, 5);
  assert.ok(d.tools.every((x) => /^ms_(list_|read_)/.test(x)));
  assert.deepEqual(d.writeTools, []);
});
test("Kein Aufruf mit fremdem Pfad, IP, HTTP oder eigener Adresse", async () => {
  const { send, calls } = fixture();
  for (const url of [
    origin,
    "http://example.com",
    "https://127.0.0.1",
    base + "/path",
    base + "?x=1",
  ])
    await assert.rejects(registerM365(url, origin, send));
  assert.equal(calls.length, 0);
});
test("Keine Registrierung bei fremder Domain, fehlender PKCE oder fehlendem Refresh", async () => {
  for (const patch of [
    { token_endpoint: "https://other.example.com/token" },
    { code_challenge_methods_supported: ["plain"] },
    { grant_types_supported: ["authorization_code"] },
  ]) {
    const { calls, send } = fixture(patch);
    await assert.rejects(registerM365(base, origin, send));
    assert.equal(calls.length, 2);
  }
});

import express from "express";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { openDirectory, management } from "./directory.js";
import { m365Setup } from "./m365.js";

test("Nur Admin, fester Ursprung, kein Überschreiben und identische Route nach Neustart", async (t) => {
  const dir = await mkdtemp(tmpdir() + "/relay-m365-");
  t.after(() => rm(dir, { recursive: true, force: true }));
  const load = () => openDirectory(dir + "/services.json", [], origin);
  const state = await load(),
    { calls, send } = fixture(),
    app = express();
  app.use((req, res, next) => {
    req.person = { roles: [req.get("role")] };
    next();
  });
  management(app, state, origin);
  m365Setup(app, state, origin, send);
  const s = app.listen(0, "127.0.0.1");
  await once(s, "listening");
  t.after(() => s.close());
  const post = async (role = "Relay.Admin", site = origin) =>
    (
      await fetch(
        "http://127.0.0.1:" +
          s.address().port +
          "/portal/services/m365/register",
        {
          method: "POST",
          headers: { role, origin: site, "content-type": "application/json" },
          body: JSON.stringify({ base, writeTools: ["ms_send_email"] }),
        },
      )
    ).status;
  assert.equal(await post("Reader"), 403);
  assert.equal(await post("Relay.Admin", base), 403);
  assert.equal(calls.length, 0);
  assert.equal(await post(), 201);
  assert.equal(await post(), 409);
  assert.equal(calls.length, 3);
  const reboot = await load();
  assert.equal(
    reboot.directory.get("m365").provider.path,
    "/oauth/m365/callback",
  );
  assert.deepEqual(reboot.policy("m365").write, []);
  assert.equal(reboot.revision("m365"), state.revision("m365"));
});

test("Abweichende Rückrufe sowie unerwartete Client-Secrets verwerfen", async () => {
  for (const patch of [
    { redirect_uris: [base + "/wrong"] },
    { client_secret: "unexpected" },
    { scope: "other" },
  ]) {
    const { send } = fixture();
    await assert.rejects(
      registerM365(base, origin, async (url, opts) => {
        const result = await send(url, opts);
        return opts.method === "POST"
          ? Response.json({ ...(await result.json()), ...patch })
          : result;
      }),
    );
  }
});
