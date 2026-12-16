import { createHash, randomBytes } from "node:crypto";
import { createRemoteJWKSet, customFetch, jwtVerify } from "jose";
import { rateLimit } from "express-rate-limit";

const cookie = "__Host-relay-admin-oidc";
const cookieOptions = {
  secure: true,
  httpOnly: true,
  sameSite: "lax",
  path: "/",
};
const ttl = 300000;
const random = () => randomBytes(32).toString("base64url");
const digest = (value) =>
  createHash("sha256").update(value).digest("base64url");
function https(value) {
  if (typeof value !== "string" || !/^https:\/\/[^\s\\?#]+$/.test(value))
    throw Error("HTTPS-Adresse erforderlich");
  const u = new URL(value);
  if (u.username || u.password) throw Error("Ungültige Adresse");
  return u;
}
export function oidcConfig(env) {
  const {
    RELAY_OIDC_ISSUER: issuer,
    RELAY_OIDC_CLIENT_ID: clientId,
    RELAY_OIDC_CLIENT_SECRET: secret,
    RELAY_OIDC_ADMIN_SUBS: raw,
  } = env;
  if (!issuer && !clientId && !secret && !raw) return null;
  try {
    https(issuer);
    const subjects = JSON.parse(raw);
    if (
      typeof clientId !== "string" ||
      !clientId.trim() ||
      typeof secret !== "string" ||
      !secret.trim() ||
      !Array.isArray(subjects) ||
      !subjects.length ||
      subjects.some(
        (s) =>
          typeof s !== "string" ||
          !s.trim() ||
          s.length > 255 ||
          /[\p{Cc}\p{Cf}]/u.test(s),
      )
    )
      throw Error();
    return { issuer, clientId, secret, subjects: new Set(subjects) };
  } catch {
    throw Error("OIDC-Konfiguration für die Administration prüfen");
  }
}
async function json(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw Error();
  return response.json();
}
async function discover(issuer) {
  const metadata = await json(
    issuer.replace(/\/$/, "") + "/.well-known/openid-configuration",
  );
  if (metadata.issuer !== issuer) throw Error();
  const endpoint = (value) => {
    const u = https(value);
    if (u.origin !== new URL(issuer).origin) throw Error();
    return u;
  };
  const methods = metadata.token_endpoint_auth_methods_supported ?? [
    "client_secret_basic",
  ];
  if (
    !Array.isArray(methods) ||
    !methods.some((m) =>
      ["client_secret_basic", "client_secret_post"].includes(m),
    )
  )
    throw Error();
  if (
    metadata.code_challenge_methods_supported &&
    !metadata.code_challenge_methods_supported.includes("S256")
  )
    throw Error();
  return {
    auth: endpoint(metadata.authorization_endpoint),
    token: endpoint(metadata.token_endpoint),
    basic: methods.includes("client_secret_basic"),
    keys: createRemoteJWKSet(endpoint(metadata.jwks_uri), {
      [customFetch]: (url, opts) => fetch(url, { ...opts, redirect: "error" }),
    }),
  };
}
export function adminOidc(app, origin, ui, config) {
  if (!config) return;
  if (https(origin).origin !== origin)
    throw Error("Öffentlicher HTTPS-Ursprung für OIDC erforderlich");
  const { issuer, clientId, secret, subjects } = config;
  const flows = new Map();
  const redirect_uri = origin + "/admin/oidc/callback";
  let provider,
    until = 0;
  const limit = rateLimit({
    windowMs: 60000,
    limit: 60,
    keyGenerator: () => "admin-oidc",
    legacyHeaders: false,
    standardHeaders: true,
  });
  app.get("/admin/oidc", limit, async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      if (!provider || until <= Date.now()) {
        until = Date.now() + 3600000;
        provider = discover(issuer).catch((e) => {
          provider = null;
          throw e;
        });
      }
      const upstream = await provider;
      const now = Date.now();
      for (const [key, f] of flows) if (f.until <= now) flows.delete(key);
      if (flows.size >= 300) return res.sendStatus(429);
      const state = random(),
        nonce = random(),
        verifier = random(),
        browser = random();
      flows.set(state, {
        nonce,
        verifier,
        browser,
        upstream,
        until: now + ttl,
      });
      const url = new URL(upstream.auth);
      url.search = new URLSearchParams({
        response_type: "code",
        scope: "openid",
        client_id: clientId,
        redirect_uri,
        nonce,
        state,
        code_challenge: digest(verifier),
        code_challenge_method: "S256",
      });
      res.cookie(cookie, browser, { ...cookieOptions, maxAge: ttl });
      return res.redirect(303, url.href);
    } catch {
      return res.sendStatus(502);
    }
  });
  app.get("/admin/oidc/callback", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const { state, code, iss } = req.query;
    const flow = flows.get(state);
    if (
      !flow ||
      flow.until <= Date.now() ||
      !req.headers.cookie?.split(/;\s*/).includes(cookie + "=" + flow.browser)
    )
      return res.sendStatus(400);
    flows.delete(state);
    res.clearCookie(cookie, cookieOptions);
    if (
      req.query.error !== undefined ||
      typeof code !== "string" ||
      !code ||
      code.length > 8192 ||
      (iss !== undefined && iss !== issuer)
    )
      return res.sendStatus(400);
    const { upstream, nonce, verifier } = flow;
    try {
      const body = new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri,
        code_verifier: verifier,
      });
      const headers = {};
      if (upstream.basic) {
        const encoded = (v) => new URLSearchParams({ v }).toString().slice(2);
        headers.Authorization =
          "Basic " +
          Buffer.from(encoded(clientId) + ":" + encoded(secret)).toString(
            "base64",
          );
      } else {
        body.set("client_id", clientId);
        body.set("client_secret", secret);
      }
      const tokens = await json(upstream.token, {
        method: "POST",
        body,
        headers,
      });
      if (tokens.error || typeof tokens.id_token !== "string") throw Error();
      const { payload: p } = await jwtVerify(tokens.id_token, upstream.keys, {
        issuer,
        audience: clientId,
        algorithms: ["RS256", "ES256", "PS256"],
        requiredClaims: ["sub", "exp", "iat", "nonce"],
        maxTokenAge: 300,
      });
      if (
        p.nonce !== nonce ||
        !subjects.has(p.sub) ||
        (p.azp !== undefined && p.azp !== clientId) ||
        (Array.isArray(p.aud) && p.aud.length !== 1)
      )
        throw Error();
      return ui.login(req, res, {
        id: "oidc:" + digest(JSON.stringify([issuer, p.sub])),
        roles: ["Relay.Admin"],
        pinAdmin: true,
        oidcAdmin: true,
      });
    } catch {
      ui.authFailure?.("Admin-OIDC", true);
      return res.sendStatus(403);
    }
  });
}
