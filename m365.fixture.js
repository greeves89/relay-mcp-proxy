import assert from "node:assert/strict";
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
export { base, fixture };
