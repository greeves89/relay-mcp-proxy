import { publicOrigin } from "./origin.js";
import { themeStore } from "./appearance.js";
import { openDirectory } from "./directory.js";
import { registry } from "./services.js";
import { permissions } from "./proxy.js";
import { readFileSync } from "node:fs";
import { verifier } from "./identity.js";
import { createRemoteJWKSet } from "jose";
import pg from "pg";
import { dirname, join } from "node:path";
import { application } from "./app.js";
import { store, forward } from "./proxy.js";

function env(k) {
  if (!process.env[k]) throw Error("Fehlende Einstellung " + k);
  return process.env[k];
}
function https(value) {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.hash ||
    url.search
  )
    throw Error("HTTPS erforderlich");
  return url;
}
const origin = publicOrigin();
const tenant = env("TENANT_ID"),
  id = env("APP_ID");
const authority = https(env("IDENTITY_ORIGIN")).origin + "/" + tenant;
const issuer = authority + "/v2.0";
const keys = createRemoteJWKSet(new URL(authority + "/discovery/v2.0/keys"));
const definitions = process.env.RELAY_CONFIG
  ? JSON.parse(readFileSync(process.env.RELAY_CONFIG, "utf8"))
  : [];
const managed = process.env.RELAY_SERVICES_FILE
  ? await openDirectory(process.env.RELAY_SERVICES_FILE, definitions, origin)
  : null;
const services = managed?.directory ?? registry(definitions);
const verify = verifier({
  tenant,
  issuer,
  id,
  keys,
  authorize: (roles) =>
    roles.includes("Relay.Admin") ||
    (process.env.ROVO_MCP && permissions(roles).size) ||
    [...services.values()].some((s) => s.allow(roles).size),
});
function provider(id, secret, authorize, endpoint, path, scope, resource) {
  return {
    id,
    authorize: https(authorize),
    scope,
    path,
    resource,
    async exchange(fields) {
      const res = await fetch(https(endpoint), {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(15000),
        body: new URLSearchParams({
          client_id: id,
          ...(secret ? { client_secret: secret } : {}),
          ...(resource ? { resource } : {}),
          ...fields,
        }),
      });
      if (!res.ok) throw Error();
      return res.json();
    },
  };
}
const entra = provider(
  id,
  env("APP_SECRET"),
  authority + "/oauth2/v2.0/authorize",
  authority + "/oauth2/v2.0/token",
  "/identity/callback",
  "openid profile",
);
let rovo, catalog;
if (process.env.ROVO_MCP) {
  const resource = https(env("ROVO_MCP"));
  // OAuth behält die kanonische Ressourcen-URL. Nur der MCP-Transport
  // fordert den vollständigen Katalog vor der lokalen Rollenfilterung an.
  catalog = new URL(resource);
  catalog.searchParams.set("tools", "all");
  rovo = provider(
    env("ROVO_ID"),
    process.env.ROVO_SECRET,
    env("ROVO_AUTHORIZE"),
    env("ROVO_TOKEN"),
    "/oauth/callback",
    "read:me read:account offline_access read:jira:agent-interface search:jira:agent-interface read:confluence:agent-interface search:confluence:agent-interface",
    resource.href,
  );
}
if (!rovo && !services.size && !managed)
  throw Error("Kein Dienst konfiguriert");
const db = new pg.Pool({
  connectionString: env("DATABASE_URL"),
  connectionTimeoutMillis: 5000,
});
db.on("error", () => console.error("Datenbankverbindung unterbrochen"));
const links = await store(db, Buffer.from(env("VAULT_KEY"), "base64"));
const app = application({
  skillsPath: process.env.RELAY_SERVICES_FILE
    ? join(dirname(process.env.RELAY_SERVICES_FILE), "skills.json")
    : undefined,
  auditPath: process.env.RELAY_SERVICES_FILE
    ? join(dirname(process.env.RELAY_SERVICES_FILE), "admin-audit.json")
    : undefined,
  statsPath: process.env.RELAY_STATS_FILE,
  managed,
  adminPin: process.env.ADMIN_PIN,
  origin,
  issuer,
  verify,
  links,
  entra,
  rovo,
  services,
  settings: await themeStore(db),
  relay: (token, allowed, params) => forward(catalog, token, allowed, params),
  audit: (person, tool, result, service) =>
    console.log(
      JSON.stringify({
        time: new Date().toISOString(),
        person,
        service,
        tool,
        result,
      }),
    ),
});
app.listen(3000, env("BIND_ADDRESS"));
