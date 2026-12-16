import { clientPolicy, matchesCallback } from "./clients.js";
import express from "express";
import { rateLimit } from "express-rate-limit";
import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { forward, atlassianCatalog, permissions } from "./proxy.js";
import { openVault } from "./vault.js";
const nonce = () => randomBytes(32).toString("base64url");
const hash = (v) => createHash("sha256").update(v).digest("base64url");
const equal = (a, b) =>
  typeof a === "string" &&
  typeof b === "string" &&
  timingSafeEqual(Buffer.from(hash(a)), Buffer.from(hash(b)));
const esc = (s) =>
  String(s).replace(/[&<>"']/g, (x) => "&#" + x.charCodeAt(0) + ";");
const day = 86400000;
function validLink(value) {
  const u = new URL(value);
  if (u.protocol !== "https:" || u.username || u.password || u.hash || u.search)
    throw Error("Ungültige Anbieteradresse");
  return u;
}
function adapter(env, exchange) {
  const root = validLink(env.ROVO_AUTH_ORIGIN).origin;
  const authorize = validLink(env.ROVO_AUTHORIZE),
    token = validLink(env.ROVO_TOKEN),
    upstream = validLink(env.ROVO_MCP);
  if (
    !env.ROVO_ID ||
    !env.ROVO_SECRET ||
    authorize.origin !== root ||
    token.origin !== root
  )
    throw Error("OAuth-Anbieter prüfen");
  const catalog = new URL(upstream);
  catalog.searchParams.set("tools", "all");
  return {
    id: env.ROVO_ID,
    path: "/oauth/callback",
    resource: upstream.href,
    authorize,
    relay: (token, allowed, params) => forward(catalog, token, allowed, params),
    async exchange(fields) {
      const r = await exchange(token, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(15000),
        body: new URLSearchParams({
          client_id: env.ROVO_ID,
          client_secret: env.ROVO_SECRET,
          resource: upstream.href,
          ...fields,
        }),
      });
      if (!r.ok) throw Error("Anbieter hat den Austausch abgelehnt");
      return r.json();
    },
  };
}
function upstreamScope(policy, write) {
  const scopes = ["read:me", "read:account", "offline_access"];
  for (const name of ["Jira", "Confluence"]) {
    const product = name.toLowerCase();
    if (
      policy.read.some(
        (n) =>
          n !== "getAccessibleAtlassianResources" &&
          atlassianCatalog[name + ".Read"].includes(n),
      )
    )
      scopes.push(
        "read:" + product + ":agent-interface",
        "search:" + product + ":agent-interface",
      );
    if (
      write &&
      policy.write.some((n) => atlassianCatalog[name + ".Write"].includes(n))
    )
      scopes.push("write:" + product + ":agent-interface");
  }
  return scopes.join(" ");
}
export function bridge(
  origin,
  env = process.env,
  exchange = fetch,
  { dbPath = ":memory:", onRenewal } = {},
) {
  const callback = env.WEBUI_REDIRECT_URI,
    web = !callback && env.RELAY_DIRECT === "true" ? null : validLink(callback);
  if (web && !/^\/oauth\/clients\/mcp:[\w-]+\/callback$/.test(web.pathname))
    throw Error("Fester WebUI-Rückruf erforderlich");
  const atlassian = env.ROVO_MCP ? adapter(env, exchange) : null;
  const db = openVault(dbPath, env.RELAY_STATE_KEY, origin);
  const profiles = clientPolicy(
    db,
    (id) => !!service(id)?.provider,
    (id) => managed?.records.get(id)?.instanceId,
  );
  const flows = new Map(),
    codes = new Map(),
    rotating = new Set();
  const redirectFor = (id) =>
    !web
      ? null
      : id === "atlassian"
        ? callback
        : web.origin + "/oauth/clients/mcp:relay-" + id + "/callback";
  const resource = (id) => origin + "/mcp/" + id;
  const validResource = (id, v) => v === undefined || v === resource(id);
  let directory, managed, onFailure;
  function service(id) {
    const d = directory.get(id);
    if (!d) return;
    const provider = id === "atlassian" ? atlassian : d.provider;
    if (id === "atlassian" && !provider) return;
    // Keine Übertragung von betrieblich konfigurierten Entra-Rollen auf die direkte Anmeldung.
    if (id !== "atlassian" && !managed?.records.has(id)) return;
    const policy = managed?.policy(id) ?? {
      read: [...permissions(["Jira.Read", "Confluence.Read"])],
      write: [],
      enabled: true,
    };
    if (!policy.enabled) return;
    const rev = hash(
      JSON.stringify([
        managed?.revision(id),
        provider?.id,
        provider?.resource,
        provider?.authorize?.href,
        redirectFor(id),
      ]),
    );
    return { d, policy, provider, rev };
  }
  function clean() {
    for (const m of [flows, codes])
      for (const [id, v] of m) if (v.until <= Date.now()) m.delete(id);
    db.clean();
  }
  clean();
  // Auch nach abgelaufenem Access bleibt ein Refresh eine aktive Sitzung.
  // Beide verschlüsselten Kopien erhalten atomar dasselbe Pseudonym.
  db.transaction(() => {
    const ids = new Map();
    for (const kind of ["access", "refresh"]) {
      for (const { k, until, value } of db.entries(kind)) {
        const id = ids.get(value.a) ?? value.sessionId ?? randomUUID();
        ids.set(value.a, id);
        if (value.sessionId === id && Number.isSafeInteger(value.created))
          continue;
        value.sessionId = id;
        value.created = value.deadline - 30 * day;
        db.set(kind, k, value, until);
      }
    }
  });
  const timer = setInterval(clean, 60000);
  timer.unref();
  const err = (res, error = "invalid_grant", status = 400) =>
    res.status(status).json({ error });
  const failed = (res, id, deny = false) => {
    onFailure?.(id, deny);
    return err(res);
  };
  const metadata = {
    issuer: origin,
    registration_endpoint: origin + "/register",
    authorization_endpoint: origin + "/authorize",
    token_endpoint: origin + "/token",
    revocation_endpoint: origin + "/revoke",
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: [
      "none",
      "client_secret_post",
      "client_secret_basic",
    ],
    // Manche Clients fordern alle global genannten Scopes an. Schreibrechte stehen nur am Dienst.
    scopes_supported: ["mcp:read"],
  };
  const expanded = (id, isWrite) =>
    isWrite ? "mcp:read mcp:write" : "mcp:read";
  const useClient = (id, sid) => {
    const c = db.get("client", id);
    if (c?.bindings) {
      const binding = sid
        ? c.bindings.find((x) => x.service === sid)
        : c.bindings.length === 1
          ? c.bindings[0]
          : undefined;
      return binding && profiles.valid(binding)
        ? { ...c, ...binding }
        : undefined;
    }
    if (c?.profile)
      return profiles.valid(c) &&
        c.instance === managed?.records.get(c.service)?.instanceId
        ? c
        : undefined;
    return c && redirectFor(c.service) === c.uri.replace(/%3a/i, ":")
      ? c
      : undefined;
  };
  function client(req) {
    const b = req.body || {};
    let id = b.client_id,
      secret = b.client_secret,
      method = secret === undefined ? "none" : "client_secret_post";
    if (req.headers.authorization) {
      if (
        !req.headers.authorization.startsWith("Basic ") ||
        secret !== undefined
      )
        return;
      const pair = Buffer.from(req.headers.authorization.slice(6), "base64")
        .toString()
        .split(":");
      if (pair.length !== 2 || (id && id !== pair[0])) return;
      [id, secret] = pair;
      method = "client_secret_basic";
    }
    const grant =
      req.path === "/revoke" && typeof b.token === "string"
        ? db.get("access", hash(b.token)) || db.get("refresh", hash(b.token))
        : b.grant_type === "refresh_token" &&
            typeof b.refresh_token === "string"
          ? db.get("refresh", hash(b.refresh_token))
          : codes.get(b.code);
    const c = useClient(id, grant?.service);
    if (
      !c ||
      method !== c.method ||
      (method !== "none" &&
        (typeof secret !== "string" || !equal(hash(secret), c.digest)))
    )
      return;
    return { ...c, id };
  }
  function finish(f, res, tokens) {
    const u = new URL(f.q.redirect_uri);
    u.searchParams.set("state", f.q.state);
    res.clearCookie(f.cookie, {
      path: "/",
      secure: true,
      httpOnly: true,
      sameSite: "lax",
    });
    if (!tokens) {
      u.searchParams.set("error", "access_denied");
      return res.redirect(303, u.href);
    }
    const code = nonce();
    codes.set(code, { ...f, ...tokens, until: Date.now() + 60000 });
    u.searchParams.set("code", code);
    res.redirect(303, u.href);
  }
  function consume(req, state) {
    cleanFlows();
    const f = flows.get(state);
    if (
      !f ||
      service(f.service)?.rev !== f.rev ||
      !req.headers.cookie?.split(/;\s*/).includes(f.cookie + "=" + f.browser)
    )
      return;
    flows.delete(state);
    return f;
  }
  function cleanFlows() {
    for (const m of [flows, codes])
      for (const [id, v] of m) if (v.until <= Date.now()) m.delete(id);
  }
  function upstream(t, old) {
    if (
      typeof t?.access_token !== "string" ||
      !t.access_token ||
      !(Number(t.expires_in) > 30) ||
      !Number.isFinite(Number(t.expires_in))
    )
      throw Error();
    return {
      token: t.access_token,
      ...(typeof t.scope === "string"
        ? { providerScopes: t.scope.trim().split(/\s+/) }
        : {}),
      upRefresh: t.refresh_token || old,
      expiry: Date.now() + Math.floor(Number(t.expires_in) * 1000) - 15000,
    };
  }
  function issue(res, g, previous) {
    const now = Date.now(),
      ttl = Math.floor(
        (Math.min(g.expiry, g.deadline, now + 1800000) - now) / 1000,
      );
    if (ttl < 1) return err(res);
    const access_token = nonce(),
      refresh_token =
        g.upRefresh || g.expiry > now + 1800000 ? nonce() : undefined;
    const a = hash(access_token),
      r = refresh_token ? hash(refresh_token) : null;
    const record = {
      ...g,
      a,
      r,
      sessionId: g.sessionId ?? randomUUID(),
      created: g.created ?? now,
    };
    db.transaction(() => {
      if (previous) drop(previous);
      else db.set("client", g.client, db.get("client", g.client));
      db.set("access", a, record, now + ttl * 1000);
      if (r)
        db.set(
          "refresh",
          r,
          record,
          Math.min(g.deadline, g.upRefresh ? g.deadline : g.expiry),
        );
    });
    res.json({
      access_token,
      refresh_token,
      token_type: "Bearer",
      expires_in: ttl,
      scope: expanded(g.service, g.write),
    });
  }
  function drop(g) {
    db.remove("access", g.a);
    if (g.r) db.remove("refresh", g.r);
  }
  async function refresh(b, c, res) {
    if (typeof b.refresh_token !== "string") return err(res);
    const k = hash(b.refresh_token),
      g = db.get("refresh", k);
    if (
      !g ||
      g.client !== c.id ||
      rotating.has(k) ||
      service(g.service)?.rev !== g.rev ||
      g.service !== c.service
    )
      return err(res);
    if (b.scope !== undefined && b.scope !== expanded(g.service, g.write))
      return err(res, "invalid_scope");
    rotating.add(k);
    try {
      // Das Anbieter-Token soll die nächste Relay-Laufzeit mit zwei Minuten Puffer abdecken.
      const rotateProvider = Boolean(
        g.upRefresh &&
        g.expiry <= Math.min(g.deadline, Date.now() + 1800000) + 120000,
      );
      if (rotateProvider) {
        const tokens = await service(g.service).provider.exchange({
          grant_type: "refresh_token",
          refresh_token: g.upRefresh,
        });
        Object.assign(g, upstream(tokens, g.upRefresh));
      }
      if (!db.get("refresh", k) || service(g.service)?.rev !== g.rev)
        return err(res);
      const response = issue(res, g, g);
      if (res.statusCode === 200) onRenewal?.(rotateProvider);
      return response;
    } catch {
      return failed(res, c.service);
    } finally {
      rotating.delete(k);
    }
  }
  function install(app, dir, state, authFailure) {
    directory = dir;
    managed = state;
    onFailure = authFailure;
    app.post(
      "/portal/services/:id/clients",
      express.json({ limit: "4kb" }),
      (req, res) => {
        if (
          req.headers.origin !== origin ||
          !req.person?.roles?.includes("Relay.Admin")
        )
          return res.sendStatus(403);
        const id = req.params.id;
        if (!service(id)) return res.sendStatus(404);
        const { profile, action, uri } = req.body || {};
        try {
          res.json(profiles.update(id, profile, action, uri));
        } catch {
          return res.sendStatus(409);
        }
      },
    );
    app.get("/.well-known/oauth-authorization-server", (_, res) =>
      res.json(metadata),
    );
    app.get(
      [
        "/.well-known/oauth-protected-resource",
        "/.well-known/oauth-protected-resource/mcp/:id",
      ],
      (req, res) => {
        const id = req.params.id || "atlassian",
          target = service(id);
        if (!target) return res.sendStatus(404);
        res.json({
          resource: resource(id),
          authorization_servers: [origin],
          scopes_supported: expanded(id, target.policy.write.length).split(" "),
        });
      },
    );
    app.post(
      "/register",
      rateLimit({
        windowMs: 60000,
        limit: 20,
        keyGenerator: () => "registration",
      }),
      express.json({ limit: "16kb" }),
      (req, res) => {
        if (env.RELAY_DCR_DISABLED === "true")
          return err(res, "registration_closed", 403);
        const b = req.body || {},
          uris = b.redirect_uris,
          method = b.token_endpoint_auth_method || "client_secret_post";
        if (
          !Array.isArray(uris) ||
          uris.length !== 1 ||
          typeof uris[0] !== "string"
        )
          return err(res, "invalid_redirect_uri");
        const webId = [...directory.keys()].find(
          (id) =>
            redirectFor(id) === uris[0].replace(/%3a/i, ":") && service(id),
        );
        // DCR kennt den Ressourcennamen oft erst beim Start der Anmeldung.
        const bindings = webId
          ? []
          : [...directory.keys()]
              .filter((id) => service(id))
              .map((id) => profiles.bind(id, uris[0]))
              .filter(Boolean);
        if (!webId && !bindings.length) return err(res, "invalid_redirect_uri");
        const id = webId || bindings[0].service;
        const pending = db
          .entries("client")
          .filter((x) => x.until < Number.MAX_SAFE_INTEGER);
        if (
          pending.length >= 100 ||
          pending.filter((x) => x.value.uri === uris[0]).length >= 20
        )
          return err(res, "temporarily_unavailable", 429);
        if (
          !metadata.token_endpoint_auth_methods_supported.includes(method) ||
          db.count("client") >= 500
        )
          return err(res, "invalid_client_metadata");
        const client_id = nonce(),
          client_secret = method === "none" ? undefined : nonce();
        db.set(
          "client",
          client_id,
          {
            ...(webId ? { service: id } : { bindings }),
            method,
            digest: client_secret ? hash(client_secret) : null,
            uri: uris[0],
          },
          Date.now() + 1800000,
        );
        res.status(201).json({
          client_id,
          client_secret,
          redirect_uris: uris,
          token_endpoint_auth_method: method,
          grant_types: metadata.grant_types_supported,
          response_types: ["code"],
          scope: expanded(
            id,
            bindings.length > 1 ? false : service(id).policy.write.length,
          ),
        });
      },
    );
    app.get("/authorize", (req, res) => {
      cleanFlows();
      const q = req.query,
        c = useClient(
          q.client_id,
          [...directory.keys()].find((id) => resource(id) === q.resource),
        ),
        target = c && service(c.service);
      if (
        !c ||
        !target ||
        !matchesCallback(c, q.redirect_uri) ||
        q.response_type !== "code" ||
        !validResource(c.service, q.resource) ||
        typeof q.state !== "string" ||
        !q.state ||
        q.state.length > 2048 ||
        q.code_challenge_method !== "S256" ||
        typeof q.code_challenge !== "string" ||
        !/^[\w-]{43}$/.test(q.code_challenge) ||
        flows.size >= 300
      )
        return err(res, "invalid_request");
      const scopes = q.scope ?? "mcp:read";
      if (
        typeof scopes !== "string" ||
        scopes
          .trim()
          .split(/\s+/)
          .some(
            (s) =>
              ![
                "mcp:read",
                "mcp:write",
                "offline_access",
                "openid",
                "profile",
                "email",
                "",
              ].includes(s),
          )
      )
        return err(res, "invalid_scope");
      const write = scopes.split(/\s+/).includes("mcp:write");
      if (write && !target.policy.write.length)
        return err(res, "invalid_scope");
      const state = nonce(),
        browser = nonce(),
        verifier = nonce(),
        { d, provider, policy, rev } = target;
      const f = {
        cookie: "__Host-relay-" + state,
        browser,
        verifier,
        q,
        service: c.service,
        external: !!c.profile,
        write,
        rev,
        until: Date.now() + 300000,
      };
      flows.set(state, f);
      res.cookie(f.cookie, browser, {
        secure: true,
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        maxAge: 300000,
      });
      if (c.profile || !provider || (write && c.service !== "atlassian")) {
        const bearer = d.auth === "bearer";
        return res
          .type("html")
          .send(
            '<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/portal.css"><title>Relay · Freigabe</title><main class="wrap"><article><h1>' +
              esc(d.label) +
              "</h1><p>" +
              esc(d.displayUrl || resource(c.service)) +
              (c.profile
                ? "</p><p>Rückruf an " +
                  esc(q.redirect_uri) +
                  "</p><p>Nur bestätigen, wenn du diese Anmeldung selbst gestartet hast."
                : "") +
              "</p><h2>Lesen</h2><p>" +
              esc(policy.read.join(", ")) +
              "</p>" +
              (write
                ? "<h2>Schreiben</h2><p>" +
                  esc(policy.write.join(", ")) +
                  "</p>"
                : "") +
              '<form action="/consent" method="post"><input type="hidden" name="state" value="' +
              state +
              '">' +
              (bearer
                ? '<label>Persönliches Token für diesen Dienst<input type="password" name="token" autocomplete="off"></label>'
                : "") +
              '<button name="approve" value="no">Abbrechen</button><button name="approve" value="yes" class="primary">Zugriff erlauben</button></form></article></main></html>',
          );
      }
      return authorizeProvider(f, state, res);
    });
    function authorizeProvider(f, state, res) {
      const { provider, policy } = service(f.service);
      const u = new URL(provider.authorize);
      u.search = new URLSearchParams({
        response_type: "code",
        redirect_uri: origin + provider.path,
        client_id: provider.id,
        ...(provider.resource ? { resource: provider.resource } : {}),
        scope:
          f.service === "atlassian"
            ? upstreamScope(policy, f.write)
            : provider.scope,
        state,
        code_challenge_method: "S256",
        code_challenge: hash(f.verifier),
      });
      res.redirect(303, u.href);
    }
    app.post(
      "/consent",
      express.urlencoded({ extended: false, limit: "12kb" }),
      (req, res) => {
        if (req.headers.origin !== origin) return res.sendStatus(403);
        const f = consume(req, req.body?.state);
        if (
          !f ||
          (!f.external && f.service === "atlassian") ||
          f.sent ||
          !useClient(f.q.client_id, f.service)
        )
          return err(res);
        if (req.body.approve !== "yes") return finish(f, res, null);
        const { d, provider } = service(f.service);
        if (provider) {
          const state = nonce();
          flows.set(state, { ...f, sent: true });
          return authorizeProvider(f, state, res);
        }
        const token = d.auth === "bearer" ? req.body.token : null;
        if (
          d.auth === "bearer" &&
          (typeof token !== "string" || !/^\S{1,8192}$/.test(token))
        )
          return err(res);
        return finish(f, res, { token, expiry: Date.now() + day });
      },
    );
    app.get(
      ["/oauth/callback", "/oauth/:service/callback"],
      async (req, res) => {
        const f = consume(req, req.query.state),
          target = f && service(f.service);
        if (
          !target?.provider ||
          (f.external && (!f.sent || !useClient(f.q.client_id, f.service))) ||
          req.path !== target.provider.path ||
          (f.write && f.service !== "atlassian" && !f.sent)
        )
          return err(res);
        if (typeof req.query.code !== "string") {
          onFailure?.(f.service, true);
          return finish(f, res, null);
        }
        try {
          const t = await target.provider.exchange({
            grant_type: "authorization_code",
            code: req.query.code,
            redirect_uri: origin + target.provider.path,
            code_verifier: f.verifier,
          });
          return finish(f, res, upstream(t));
        } catch {
          return failed(res, f.service);
        }
      },
    );
    app.post(
      ["/token", "/revoke"],
      express.urlencoded({ extended: false, limit: "12kb" }),
      async (req, res) => {
        cleanFlows();
        const b = req.body || {},
          c = client(req);
        if (!c) return err(res, "invalid_client", 401);
        if (req.path === "/revoke") {
          if (typeof b.token !== "string") return err(res);
          const k = hash(b.token),
            g = db.get("access", k) || db.get("refresh", k);
          if (g?.client === c.id) db.transaction(() => drop(g));
          return res.sendStatus(200);
        }
        if (!validResource(c.service, b.resource))
          return err(res, "invalid_target");
        if (b.grant_type === "refresh_token") return refresh(b, c, res);
        const flow = codes.get(b.code);
        if (
          !flow ||
          flow.q.client_id !== c.id ||
          flow.service !== c.service ||
          service(c.service)?.rev !== flow.rev ||
          b.redirect_uri !== flow.q.redirect_uri ||
          b.grant_type !== "authorization_code" ||
          typeof b.code_verifier !== "string" ||
          hash(b.code_verifier) !== flow.q.code_challenge
        )
          return err(res);
        codes.delete(b.code);
        const { token, expiry, upRefresh, service: id, rev, write } = flow;
        return issue(res, {
          client: c.id,
          providerScopes: flow.providerScopes,
          service: id,
          rev,
          write,
          token,
          expiry,
          upRefresh,
          deadline: Date.now() + 30 * day,
        });
      },
    );
  }
  function lookup(id, sid) {
    const g = db.get("access", id);
    if (
      !g ||
      sid !== g.service ||
      service(sid)?.rev !== g.rev ||
      !useClient(g.client, g.service)
    )
      throw Error();
    return g;
  }
  function allowedWrites(g, sid, p) {
    return g.write
      ? p.write.filter((name) => {
          if (sid !== "atlassian" || !g.providerScopes) return true;
          return ["Jira", "Confluence"].some(
            (product) =>
              atlassianCatalog[product + ".Write"].includes(name) &&
              g.providerScopes.includes(
                "write:" + product.toLowerCase() + ":agent-interface",
              ),
          );
        })
      : [];
  }
  function sessions() {
    const rows = new Map();
    for (const kind of ["access", "refresh"]) {
      for (const { value: g, until } of db.entries(kind)) {
        const target = service(g.service);
        if (!target || target.rev !== g.rev || !useClient(g.client, g.service))
          continue;
        rows.set(g.sessionId, { grant: g, expires: until });
      }
    }
    return rows;
  }
  function listSessions() {
    return [...sessions()]
      .map(([id, { grant: g, expires }]) => ({
        id,
        service: g.service,
        created: g.created,
        expires,
        write:
          allowedWrites(g, g.service, service(g.service).policy).length > 0,
      }))
      .sort((a, b) => b.created - a.created || a.id.localeCompare(b.id));
  }
  function revokeSession(id) {
    if (typeof id !== "string" || id.length !== 36) return false;
    return db.transaction(() => {
      const row = sessions().get(id);
      if (!row) return false;
      drop(row.grant);
      return true;
    });
  }
  return {
    webuiEnabled: !!web,
    clientProfiles: profiles.describe,
    webuiCallback: redirectFor,
    listSessions,
    revokeSession,
    install,
    close() {
      clearInterval(timer);
      db.close();
    },
    verify: async (token, sid) => {
      const id = hash(token),
        g = lookup(id, sid),
        p = service(sid).policy;
      const writes = allowedWrites(g, sid, p);
      return {
        id,
        roles: [],
        allowed: new Set([...p.read, ...writes]),
      };
    },
    access: (id, sid) => lookup(id, sid).token,
    links: {
      remove: async (id) => {
        const g = db.get("access", id);
        if (g) db.transaction(() => drop(g));
      },
    },
    relay: atlassian?.relay,
  };
}
