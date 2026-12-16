import { publicOrigin } from "./origin.js";
// Einmalige Registrierung nach Freigabe. Die Antwort bleibt in einer lokalen Datei.
import { open } from "node:fs/promises";
const app = new URL(publicOrigin());
const upstream = new URL(process.env.ROVO_MCP);
const auth = new URL(process.env.ROVO_AUTH_ORIGIN);
for (const u of [app, upstream, auth]) {
  if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash)
    throw Error("HTTPS erforderlich");
}
async function request(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw Error("Registrierung fehlgeschlagen, HTTP " + res.status);
  return res.json();
}
const metadata = await request(
  upstream.origin + "/.well-known/oauth-protected-resource" + upstream.pathname,
);
if (metadata.resource !== upstream.href) throw Error("Ressource abweichend");
const issuer = new URL(metadata.authorization_servers[0]);
if (issuer.origin !== auth.origin) throw Error("Aussteller abweichend");
const info = await request(
  auth.origin + "/.well-known/oauth-authorization-server" + issuer.pathname,
);
if (info.issuer !== issuer.href) throw Error("Aussteller abweichend");
for (const url of [
  info.registration_endpoint,
  info.authorization_endpoint,
  info.token_endpoint,
]) {
  if (new URL(url).origin !== auth.origin) throw Error("Unerwartetes Ziel");
}
const file = await open(".env.rovo", "wx", 0o600);
try {
  const reg = await request(info.registration_endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: "Relay",
      redirect_uris: [app.origin + "/oauth/callback"],
      response_types: ["code"],
      grant_types: ["authorization_code", "refresh_token"],
      token_endpoint_auth_method: "client_secret_post",
    }),
  });
  if (
    !reg.client_id ||
    !reg.client_secret ||
    reg.redirect_uris?.length !== 1 ||
    reg.redirect_uris[0] !== app.origin + "/oauth/callback" ||
    (reg.token_endpoint_auth_method &&
      reg.token_endpoint_auth_method !== "client_secret_post")
  )
    throw Error("Client oder Rückruf weicht von der Anforderung ab");
  const values = {
    ROVO_ID: reg.client_id,
    ROVO_SECRET: reg.client_secret,
    ROVO_AUTHORIZE: info.authorization_endpoint,
    ROVO_TOKEN: info.token_endpoint,
  };
  for (const v of Object.values(values))
    if (typeof v !== "string" || /[\s"'#]/.test(v))
      throw Error("Unerwartetes Format");
  await file.writeFile(
    Object.entries(values)
      .map(([k, v]) => k + "=" + v + "\n")
      .join(""),
  );
} finally {
  await file.close();
}
