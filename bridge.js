import express from "express";
import { createHash, randomBytes } from "node:crypto";
import { forward } from "./proxy.js";
const nonce = () => randomBytes(32).toString("base64url");
const challenge = (s) => createHash("sha256").update(s).digest("base64url");
export function bridge(origin, env = process.env, exchange = fetch) {
  const callback = env.WEBUI_REDIRECT_URI,
    cb = new URL(callback);
  if (
    cb.protocol !== "https:" ||
    cb.username ||
    cb.password ||
    cb.hash ||
    cb.search ||
    !/^\/oauth\/clients\/mcp:[\w-]+\/callback$/.test(cb.pathname)
  )
    throw Error("Fester WebUI-Rückruf erforderlich");
  const resource = origin + "/mcp/atlassian",
    redirect = origin + "/oauth/callback";
  for (const field of [
    "ROVO_ID",
    "ROVO_SECRET",
    "ROVO_TOKEN",
    "ROVO_AUTHORIZE",
    "ROVO_MCP",
    "ROVO_AUTH_ORIGIN",
  ])
    if (!env[field]) throw Error("Fehlend " + field);
  const upstream = new URL(env.ROVO_MCP);
  for (const url of [new URL(env.ROVO_TOKEN), new URL(env.ROVO_AUTHORIZE)])
    if (
      url.protocol !== "https:" ||
      url.origin !== new URL(env.ROVO_AUTH_ORIGIN).origin ||
      upstream.protocol !== "https:"
    )
      throw Error("Anbieter prüfen");
  const catalog = new URL(upstream);
  catalog.searchParams.set("tools", "all");
  const clients = new Map(),
    flows = new Map(),
    codes = new Map(),
    grants = new Map();
  function clean() {
    for (const m of [flows, codes, grants])
      for (const [id, v] of m) if (v.until <= Date.now()) m.delete(id);
  }
  setInterval(clean, 60000).unref();
  const validResource = (v) => v === undefined || v === resource;
  const validCallback = (v) =>
    typeof v === "string" && v.replace(/%3a/i, ":") === callback;
  function install(app) {
    const meta = {
      issuer: origin,
      registration_endpoint: origin + "/register",
      authorization_endpoint: origin + "/authorize",
      token_endpoint: origin + "/token",
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: [
        "none",
        "client_secret_post",
        "client_secret_basic",
      ],
      scopes_supported: ["mcp:read"],
    };
    app.get("/.well-known/oauth-authorization-server", (_, res) =>
      res.json(meta),
    );
    app.get(
      [
        "/.well-known/oauth-protected-resource",
        "/.well-known/oauth-protected-resource/mcp/atlassian",
      ],
      (_, res) =>
        res.json({
          resource,
          authorization_servers: [origin],
          scopes_supported: ["mcp:read"],
        }),
    );
    app.post("/register", express.json({ limit: "16kb" }), (req, res) => {
      const b = req.body || {},
        uris = b.redirect_uris,
        method = b.token_endpoint_auth_method || "client_secret_post";
      if (!Array.isArray(uris) || uris.length !== 1 || !validCallback(uris[0]))
        return res.status(400).json({ error: "invalid_redirect_uri" });
      if (
        !meta.token_endpoint_auth_methods_supported.includes(method) ||
        clients.size >= 100
      )
        return res.status(400).json({ error: "invalid_client_metadata" });
      const client_id = nonce(),
        client_secret = method === "none" ? undefined : nonce();
      clients.set(client_id, { method, secret: client_secret, uri: uris[0] });
      res
        .status(201)
        .json({
          client_id,
          client_secret,
          redirect_uris: uris,
          token_endpoint_auth_method: method,
          grant_types: ["authorization_code"],
          response_types: ["code"],
          scope: "mcp:read",
        });
    });
    app.get("/authorize", (req, res) => {
      const q = req.query,
        c = clients.get(q.client_id);
      if (
        !c ||
        q.redirect_uri !== c.uri ||
        q.response_type !== "code" ||
        !validResource(q.resource) ||
        typeof q.state !== "string" ||
        !q.state ||
        q.state.length > 2048 ||
        q.code_challenge_method !== "S256" ||
        typeof q.code_challenge !== "string" ||
        !/^[\w-]{43}$/.test(q.code_challenge) ||
        flows.size >= 300
      )
        return res.status(400).send("Client, Zieladresse oder PKCE prüfen.");
      const state = nonce(),
        browser = nonce(),
        verifier = nonce();
      flows.set(state, { browser, verifier, q, until: Date.now() + 300000 });
      res.cookie("__Host-relay", browser, {
        secure: true,
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        maxAge: 300000,
      });
      const u = new URL(env.ROVO_AUTHORIZE);
      u.search = new URLSearchParams({
        response_type: "code",
        redirect_uri: redirect,
        client_id: env.ROVO_ID,
        resource: upstream.href,
        scope:
          "read:me read:account read:jira:agent-interface search:jira:agent-interface read:confluence:agent-interface search:confluence:agent-interface",
        state,
        code_challenge_method: "S256",
        code_challenge: challenge(verifier),
      });
      res.redirect(u.href);
    });
    app.get("/oauth/callback", async (req, res) => {
      clean();
      const f = flows.get(req.query.state);
      if (
        !f ||
        !req.headers.cookie?.split(/;\s*/).includes("__Host-relay=" + f.browser)
      )
        return res.sendStatus(400);
      flows.delete(req.query.state);
      res.clearCookie("__Host-relay", {
        path: "/",
        secure: true,
        httpOnly: true,
        sameSite: "lax",
      });
      const u = new URL(f.q.redirect_uri);
      u.searchParams.set("state", f.q.state);
      if (typeof req.query.code !== "string") {
        u.searchParams.set("error", "access_denied");
        return res.redirect(303, u.href);
      }
      const r = await exchange(env.ROVO_TOKEN, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(15000),
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: req.query.code,
          client_id: env.ROVO_ID,
          client_secret: env.ROVO_SECRET,
          resource: upstream.href,
          redirect_uri: redirect,
          code_verifier: f.verifier,
        }),
      });
      if (!r.ok)
        return res.status(502).send("Anbieter hat den Austausch abgelehnt.");
      const token = await r.json();
      if (!token.access_token || !(token.expires_in > 60))
        return res.sendStatus(502);
      const code = nonce();
      codes.set(code, {
        q: f.q,
        token: token.access_token,
        expires: Date.now() + Math.min(1800, token.expires_in - 30) * 1000,
        until: Date.now() + 60000,
      });
      u.searchParams.set("code", code);
      res.redirect(303, u.href);
    });
    app.post(
      "/token",
      express.urlencoded({ extended: false, limit: "12kb" }),
      (req, res) => {
        clean();
        const b = req.body || {},
          flow = codes.get(b.code);
        const basic = req.headers.authorization?.startsWith("Basic ")
          ? Buffer.from(req.headers.authorization.slice(6), "base64")
              .toString()
              .split(":")
          : null;
        const [id, secret] = basic || [b.client_id, b.client_secret],
          client = clients.get(id);
        if (
          !client ||
          client.secret !== secret ||
          !!basic !== (client.method === "client_secret_basic")
        )
          return res.status(401).json({ error: "invalid_client" });
        if (
          !flow ||
          flow.q.client_id !== id ||
          b.redirect_uri !== client.uri ||
          b.grant_type !== "authorization_code" ||
          !validResource(b.resource) ||
          typeof b.code_verifier !== "string" ||
          challenge(b.code_verifier) !== flow.q.code_challenge
        )
          return res.status(400).json({ error: "invalid_grant" });
        codes.delete(b.code);
        const access_token = nonce();
        grants.set(challenge(access_token), {
          token: flow.token,
          until: flow.expires,
        });
        res.json({
          access_token,
          token_type: "Bearer",
          expires_in: Math.floor((flow.expires - Date.now()) / 1000),
          scope: "mcp:read",
        });
      },
    );
  }
  function lookup(id) {
    const g = grants.get(id);
    if (!g || g.until <= Date.now()) throw Error();
    return g.token;
  }
  return {
    install,
    verify: async (token) => {
      const id = challenge(token);
      lookup(id);
      return { id, roles: ["Jira.Read", "Confluence.Read"] };
    },
    links: {
      access: async (id) => lookup(id),
      remove: async (id) => grants.delete(id),
    },
    relay: (token, allowed, params) => forward(catalog, token, allowed, params),
  };
}
