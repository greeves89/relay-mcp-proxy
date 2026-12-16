import { verifier } from "./identity.js";
import { createRemoteJWKSet } from "jose";
import pg from "pg";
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
const origin = https(env("PUBLIC_ORIGIN")).origin;
const tenant = env("TENANT_ID"),
  id = env("APP_ID");
const authority = https(env("IDENTITY_ORIGIN")).origin + "/" + tenant;
const issuer = authority + "/v2.0";
const keys = createRemoteJWKSet(new URL(authority + "/discovery/v2.0/keys"));
const verify = verifier({ tenant, issuer, id, keys });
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
const resource = https(env("ROVO_MCP"));
const rovo = provider(
  env("ROVO_ID"),
  process.env.ROVO_SECRET,
  env("ROVO_AUTHORIZE"),
  env("ROVO_TOKEN"),
  "/oauth/callback",
  "read:me read:account offline_access read:jira:agent-interface search:jira:agent-interface read:confluence:agent-interface search:confluence:agent-interface",
  resource.href,
);
const db = new pg.Pool({
  connectionString: env("DATABASE_URL"),
  connectionTimeoutMillis: 5000,
});
db.on("error", () => console.error("Datenbankverbindung unterbrochen"));
const links = await store(db, Buffer.from(env("VAULT_KEY"), "base64"));
const app = application({
  origin,
  issuer,
  verify,
  links,
  entra,
  rovo,
  relay: (token, allowed, params) => forward(resource, token, allowed, params),
  audit: (person, tool, result) =>
    console.log(
      JSON.stringify({ time: new Date().toISOString(), person, tool, result }),
    ),
});
app.listen(3000, env("BIND_ADDRESS"));
