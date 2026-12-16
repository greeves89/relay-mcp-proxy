// Separater, lokaler Browserpilot. Kein externer MCP-Zugriff ohne Entra.
import { application } from "./app.js";
import { forward } from "./proxy.js";
const origin = "http://localhost:17441";
const resource = new URL(process.env.ROVO_MCP);
const auth = new URL(process.env.ROVO_AUTH_ORIGIN);
if (
  [auth, resource].some(
    (u) =>
      u.protocol !== "https:" || u.username || u.password || u.search || u.hash,
  )
)
  throw Error("Ungültige Anbieteradresse");
async function request(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw Error("Anbieter HTTP " + res.status);
  return res.json();
}
const metadata = await request(
  resource.origin + "/.well-known/oauth-protected-resource" + resource.pathname,
);
const issuer = new URL(metadata.authorization_servers[0]);
if (issuer.origin !== auth.origin || metadata.resource !== resource.href)
  throw Error("Anbieter prüfen");
const info = await request(
  auth.origin + "/.well-known/oauth-authorization-server" + issuer.pathname,
);
if (
  info.issuer !== issuer.href ||
  [
    info.authorization_endpoint,
    info.token_endpoint,
    info.registration_endpoint,
  ].some((u) => new URL(u).origin !== auth.origin)
)
  throw Error("Anbieter prüfen");
const appInfo = await request(info.registration_endpoint, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    client_name: "Relay Read Portal",
    redirect_uris: [origin + "/oauth/callback"],
    response_types: ["code"],
    grant_types: ["authorization_code"],
    token_endpoint_auth_method: "client_secret_post",
  }),
});
if (
  !appInfo.client_id ||
  !appInfo.client_secret ||
  appInfo.token_endpoint_auth_method !== "client_secret_post"
)
  throw Error("Clientregistrierung fehlgeschlagen");
const rovo = {
  id: appInfo.client_id,
  path: "/oauth/callback",
  authorize: info.authorization_endpoint,
  resource: resource.href,
  scope:
    "read:me read:account read:jira:agent-interface search:jira:agent-interface read:confluence:agent-interface search:confluence:agent-interface",
  exchange: (fields) =>
    request(info.token_endpoint, {
      method: "POST",
      body: new URLSearchParams({
        client_id: appInfo.client_id,
        client_secret: appInfo.client_secret,
        resource: resource.href,
        ...fields,
      }),
    }),
};
const vault = new Map();
const links = {
  async save(id, t) {
    if (!t.access_token || !(t.expires_in > 0)) throw Error();
    vault.set(id, {
      token: t.access_token,
      until: Date.now() + Math.min(t.expires_in, 1800) * 1000,
    });
  },
  async has(id) {
    return vault.get(id)?.until > Date.now();
  },
  async access(id) {
    if (!(await links.has(id))) throw Error();
    return vault.get(id).token;
  },
  async remove(id) {
    vault.delete(id);
  },
};
setInterval(() => {
  for (const [id, t] of vault) if (t.until <= Date.now()) vault.delete(id);
}, 60000).unref();
const catalog = new URL(resource);
catalog.searchParams.set("tools", "all");
const deny = async () => {
  throw Error("Entra erforderlich");
};
import { registry } from "./services.js";
import { readFileSync } from "node:fs";
const services = registry(
  process.env.RELAY_CONFIG
    ? JSON.parse(readFileSync(process.env.RELAY_CONFIG, "utf8"))
    : [],
);
if ([...services.values()].some((s) => s.auth !== "none"))
  throw Error("Im Pilot nur öffentliche Zusatzdienste");
const app = application({
  services,
  origin,
  pilot: true,
  issuer: origin,
  verify: deny,
  links,
  entra: { path: "/identity/callback", exchange: deny },
  rovo,
  relay: (token, allowed, params) => forward(catalog, token, allowed, params),
  audit: () => {},
});
app.listen(17441, "0.0.0.0");
