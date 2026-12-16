import express from "express";
import { rateLimit } from "express-rate-limit";
import { createHash, randomBytes } from "node:crypto";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
  McpError,
  ErrorCode,
} from "@modelcontextprotocol/sdk/types.js";
import { permissions } from "./proxy.js";

const random = () => randomBytes(32).toString("base64url");
const cookie = "__Host-mcp";
const opts = { secure: true, httpOnly: true, sameSite: "lax", path: "/" };
export function application({
  origin,
  issuer,
  verify,
  links,
  entra,
  rovo,
  relay,
  audit,
}) {
  const app = express(),
    states = new Map();
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    res.set({
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    });
    if (req.headers.origin && req.headers.origin !== origin)
      return res.sendStatus(403);
    next();
  });
  app.get("/health", (_, res) => res.json({ ok: true }));
  const resource = origin + "/mcp";
  app.get("/.well-known/oauth-protected-resource/mcp", (_, res) =>
    res.json({
      resource,
      authorization_servers: [issuer],
      scopes_supported: ["api://" + entra.id + "/Mcp.Read"],
    }),
  );
  app.use(rateLimit({ limit: 600, windowMs: 60000 }));
  function start(res, provider, person) {
    for (const [k, v] of states) if (v.until < Date.now()) states.delete(k);
    if (states.size >= 1000) return res.sendStatus(429);
    const state = random(),
      browser = random(),
      verifier = random(),
      nonce = random();
    states.set(state, {
      person,
      browser,
      verifier,
      nonce,
      provider,
      until: Date.now() + 300000,
    });
    res.cookie(cookie, browser, { ...opts, maxAge: 300000 });
    const url = new URL(provider.authorize);
    url.search = new URLSearchParams({
      response_type: "code",
      client_id: provider.id,
      scope: provider.scope,
      redirect_uri: origin + provider.path,
      state,
      code_challenge_method: "S256",
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      ...(provider === entra ? { nonce } : { resource: rovo.resource }),
    });
    res.redirect(url.href);
  }
  app.get("/connect", (_, res) => start(res, entra));
  for (const provider of [entra, rovo])
    app.get(provider.path, async (req, res) => {
      const { code, state } = req.query;
      const flow = states.get(state);
      if (
        !flow ||
        flow.provider !== provider ||
        flow.until < Date.now() ||
        typeof code !== "string" ||
        !req.headers.cookie?.split(/;\s*/).includes(cookie + "=" + flow.browser)
      )
        return res.sendStatus(400);
      states.delete(state);
      const tokens = await provider.exchange({
        grant_type: "authorization_code",
        code,
        code_verifier: flow.verifier,
        redirect_uri: origin + provider.path,
      });
      if (provider === entra) {
        const identity = await verify(tokens.id_token, flow.nonce);
        return start(res, rovo, identity.id);
      }
      await links.save(flow.person, tokens);
      res.clearCookie(cookie, opts);
      res.send("Konto verbunden. Dieses Fenster kann geschlossen werden.");
    });
  app.use("/mcp", async (req, res, next) => {
    try {
      const match = /^Bearer ([^ ]+)$/i.exec(req.headers.authorization ?? "");
      if (!match) throw Error();
      req.identity = await verify(match[1]);
      if (!permissions(req.identity.roles).size) return res.sendStatus(403);
      next();
    } catch {
      res
        .set(
          "WWW-Authenticate",
          'Bearer resource_metadata="' +
            origin +
            '/.well-known/oauth-protected-resource/mcp"',
        )
        .sendStatus(401);
    }
  });
  app.delete("/mcp/link", async (req, res) => {
    await links.remove(req.identity.id);
    res.sendStatus(204);
  });
  app.post("/mcp", express.json({ limit: "1mb" }), async (req, res) => {
    const { id, roles } = req.identity;
    const allowed = permissions(roles);
    const server = new Server(
      { name: "read-proxy", version: "0.1.0" },
      { capabilities: { tools: {} } },
    );
    async function run(params) {
      const tool = params?.name;
      if (tool !== undefined && !allowed.has(tool)) {
        audit(id, "unbekannt", "abgelehnt");
        throw new McpError(ErrorCode.InvalidParams, "Werkzeug nicht verfügbar");
      }
      try {
        const token = await links.access(id, (refresh_token) =>
          rovo.exchange({ grant_type: "refresh_token", refresh_token }),
        );
        const result = await relay(token, allowed, params);
        audit(id, tool ?? "list", result.isError ? "Fehler" : "ok");
        return result;
      } catch {
        audit(id, tool ?? "list", "Fehler");
        throw new McpError(
          ErrorCode.InternalError,
          "Zugriff fehlgeschlagen. Verbindung unter " +
            origin +
            "/connect prüfen.",
        );
      }
    }
    server.setRequestHandler(ListToolsRequestSchema, () => run());
    server.setRequestHandler(CallToolRequestSchema, (r) => run(r.params));
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on("close", () => server.close().catch(() => {}));
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  app.all("/mcp", (_, res) => res.sendStatus(405));
  app.use((err, req, res, next) => {
    if (!res.headersSent) res.sendStatus(err.status === 400 ? 400 : 502);
  });
  return app;
}
