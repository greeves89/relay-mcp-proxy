import { endpoint, dispatcher } from "./directory.js";

// Nur öffentliche Metadaten und eine Registrierung. Keine Sitzung oder
// Zugangsdaten an die vom Administrator konfigurierte Adresse weiterreichen.
async function json(url, signal, send, body) {
  const response = await send(url, {
    dispatcher,
    redirect: "error",
    signal,
    ...(body
      ? {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }
      : {}),
  });
  if (!response.ok) throw Error();
  let text = "";
  for await (const chunk of response.body) {
    text += Buffer.from(chunk).toString("utf8");
    if (text.length > 32768) throw Error();
  }
  return JSON.parse(text);
}

export async function registerM365(value, origin, send = fetch) {
  const url = new URL(endpoint(value, origin));
  if (url.pathname !== "/") throw Error();
  const base = url.origin;
  const signal = AbortSignal.timeout(12000);
  const api = base + "/api/v1/oauth/";
  const resource = base + "/api/v1/mcp/msgraph";
  const cb = origin + "/oauth/m365/callback";
  const meta = await json(
    base + "/.well-known/oauth-protected-resource",
    signal,
    send,
  );
  const has = (list, item) => Array.isArray(list) && list.includes(item);
  if (
    meta.resource !== resource ||
    !has(meta.authorization_servers, base) ||
    !has(meta.scopes_supported, "msgraph")
  )
    throw Error();
  const auth = await json(
    base + "/.well-known/oauth-authorization-server",
    signal,
    send,
  );
  if (
    auth.issuer !== base ||
    auth.authorization_endpoint !== api + "authorize" ||
    auth.token_endpoint !== api + "token" ||
    auth.registration_endpoint !== api + "register" ||
    !has(auth.code_challenge_methods_supported, "S256") ||
    !has(auth.token_endpoint_auth_methods_supported, "none") ||
    !has(auth.grant_types_supported, "authorization_code") ||
    !has(auth.grant_types_supported, "refresh_token")
  )
    throw Error();
  const client = await json(api + "register", signal, send, {
    client_name: "Relay M365",
    redirect_uris: [cb],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
    scope: "msgraph",
  });
  if (
    client.token_endpoint_auth_method !== "none" ||
    "client_secret" in client ||
    client.scope !== "msgraph" ||
    !has(client.redirect_uris, cb) ||
    client.redirect_uris.length !== 1 ||
    typeof client.client_id !== "string" ||
    !/^[a-zA-Z0-9._~-]{1,512}$/.test(client.client_id)
  )
    throw Error();
  return {
    id: "m365",
    label: "Microsoft 365 über AI Employee",
    url: resource,
    transport: "http",
    auth: "oauth",
    role: "M365.Read",
    tools: [
      "ms_list_emails",
      "ms_read_email",
      "ms_list_calendar_events",
      "ms_list_chats",
      "ms_list_chat_messages",
    ],
    writeTools: [],
    oauth: {
      authorize: auth.authorization_endpoint,
      token: auth.token_endpoint,
      clientId: client.client_id,
      scope: "msgraph",
    },
  };
}

export function m365Setup(app, state, origin, send = fetch) {
  let pending = false;
  const exists = () => state.directory.has("m365") || state.records.has("m365");
  app.post("/portal/services/m365/register", async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (
      req.headers.origin !== origin ||
      !req.person?.roles?.includes("Relay.Admin")
    )
      return res.sendStatus(403);
    if (pending || exists() || state.records.size >= 100)
      return res.sendStatus(409);
    pending = true;
    try {
      const d = await registerM365(req.body?.base, origin, send);
      if (exists() || state.busy || state.records.size >= 100)
        return res.sendStatus(409);
      await state.save("m365", { ...d, enabled: true });
      res.status(201).json({ endpoint: origin + "/mcp/m365" });
    } catch {
      res.sendStatus(502);
    } finally {
      pending = false;
    }
  });
}
