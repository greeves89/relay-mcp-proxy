import { modernUpstream, modernForward } from "./modern-upstream.js";
import { createHash } from "node:crypto";
import { forward, permissions } from "./proxy.js";

function https(value) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.hash)
    throw Error("HTTPS-Endpunkt erforderlich");
  return url;
}
function provider(d, dispatcher) {
  const cfg = d.oauth;
  const authorize = https(cfg.authorize),
    endpoint = https(cfg.token);
  if (!cfg.clientId || !cfg.scope)
    throw Error("OAuth-Konfiguration unvollständig");
  const secret = cfg.secretEnv ? process.env[cfg.secretEnv] : null;
  if (cfg.secretEnv && !secret) throw Error("OAuth-Client nicht konfiguriert");
  const resource = cfg.resource ? https(cfg.resource).href : undefined;
  return {
    id: cfg.clientId,
    authorize,
    scope: cfg.scope,
    resource,
    path: "/oauth/" + d.id + "/callback",
    async exchange(fields) {
      const res = await fetch(endpoint, {
        dispatcher,
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(15000),
        body: new URLSearchParams({
          client_id: cfg.clientId,
          ...(secret ? { client_secret: secret } : {}),
          ...(resource ? { resource } : {}),
          ...fields,
        }),
      });
      if (!res.ok) throw Error("Autorisierung fehlgeschlagen");
      return res.json();
    },
  };
}

export function registry(definitions = [], dispatcher) {
  if (!Array.isArray(definitions)) throw Error("Dienstliste erforderlich");
  const result = new Map();
  for (const d of definitions) {
    if (
      typeof d.id !== "string" ||
      !/^[a-z][a-z0-9-]{0,40}$/.test(d.id) ||
      ["atlassian", "link"].includes(d.id) ||
      result.has(d.id)
    )
      throw Error("Dienstkennung ungültig oder doppelt");
    const transport = d.transport ?? "http";
    if (
      !["http", "sse"].includes(transport) ||
      !["none", "oauth", "bearer"].includes(d.auth)
    )
      throw Error("Transport oder Anmeldung ungültig");
    if ((d.modern && transport !== "http") || (d.skills && d.modern !== true))
      throw Error("Moderne Dienste benötigen HTTP");
    const url = https(d.url);
    const modernCall = (token, method, params) =>
      modernUpstream(url, token, dispatcher, method, params);
    if (
      !d.label ||
      typeof d.label !== "string" ||
      !d.grants ||
      Array.isArray(d.grants) ||
      !Object.keys(d.grants).length
    )
      throw Error("Name und Rollen erforderlich");
    for (const [role, names] of Object.entries(d.grants)) {
      if (
        !role ||
        !Array.isArray(names) ||
        !names.length ||
        names.some(
          (n) => typeof n !== "string" || !/^[a-zA-Z0-9_.-]{1,128}$/.test(n),
        )
      )
        throw Error("Explizite Werkzeugliste erforderlich");
    }
    const providerInfo = d.auth === "oauth" ? provider(d, dispatcher) : null;
    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify([
          d.id,
          url.href,
          d.auth,
          d.oauth,
          d.version ?? null,
          d.grants,
          d.transport,
          ...(d.modern ? [true, d.skills === true] : []),
        ]),
      )
      .digest("hex");
    result.set(d.id, {
      id: d.id,
      label: d.label,
      fingerprint,
      modern: d.modern === true,
      skills: d.skills === true,
      modernCall,
      displayUrl: url.origin + url.pathname,
      grants: d.grants,
      transport,
      auth: d.auth,
      provider: providerInfo,
      key: (id) => JSON.stringify([fingerprint, id]),
      allow: (roles) =>
        new Set(
          Object.entries(d.grants)
            .filter(([role]) => roles.includes(role))
            .flatMap(([, tools]) => tools),
        ),
      relay: (token, allowed, params) =>
        d.modern === true
          ? modernForward(
              (method, p) => modernCall(token, method, p),
              allowed,
              params,
            )
          : forward(url, token, allowed, params, transport, dispatcher),
    });
  }
  return result;
}
export function legacy(rovo, relay) {
  return {
    id: "atlassian",
    label: "Atlassian Cloud",
    grants: Object.fromEntries(
      ["Jira.Read", "Confluence.Read"].map((role) => [
        role,
        [...permissions([role])],
      ]),
    ),
    transport: "http",
    auth: "oauth",
    provider: rovo,
    key: (id) => id,
    allow: permissions,
    relay,
  };
}
export async function access(service, links, id) {
  if (service.auth === "none") return null;
  return links.access(service.key(id), (refresh_token) =>
    service.provider.exchange({ grant_type: "refresh_token", refresh_token }),
  );
}
