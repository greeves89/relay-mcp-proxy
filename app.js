import { adminOidc } from "./admin-oidc.js";
import { openAudit, operations } from "./operations.js";
import { ownSkills } from "./own-skills.js";
import { m365Setup } from "./m365.js";
import { discovery } from "./discovery.js";
import { modernRequest, modernResponse } from "./modern.js";
import { management } from "./directory.js";
import { portal } from "./portal.js";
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
import { access, legacy } from "./services.js";
import { appearance } from "./appearance.js";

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
  pilot = false,
  services = new Map(),
  settings,
  managed,
  skillsPath,
  oidc,
  backups,
  auditPath,
  registrationOpen,
  statsPath,
  adminPin,
  bridge,
  setupOnly = false,
}) {
  const directory = managed?.directory ?? new Map(services);
  if (rovo && (!bridge || relay))
    directory.set("atlassian", legacy(rovo, relay));
  const app = express(),
    states = new Map();
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    res.set({
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy":
        "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'",
    });
    if (
      (pilot || (setupOnly && process.env.NODE_ENV === "production")) &&
      req.headers.host !== new URL(origin).host
    )
      return res.sendStatus(403);
    if (req.headers.origin && req.headers.origin !== origin)
      return res.sendStatus(403);
    next();
  });
  app.get("/health", (_, res) =>
    res.json(
      bridge
        ? { ready: true, mode: "bridge" }
        : setupOnly
          ? { ready: false, mode: "setup" }
          : { ok: true },
    ),
  );
  const resource = origin + "/mcp";
  if (!setupOnly)
    app.get("/.well-known/oauth-protected-resource/mcp", (_, res) =>
      res.json({
        resource,
        authorization_servers: [issuer],
        scopes_supported: ["api://" + entra.id + "/Mcp.Read"],
      }),
    );
  app.use(rateLimit({ limit: 600, windowMs: 60000 }));
  const ui = portal(app, {
    origin,
    links,
    rovo,
    relay,
    pilot,
    audit,
    directory,
    managed,
    oidcLogin: !!oidc,
    statsPath,
    bridgeEnabled: !!bridge,
    adminPin: pilot ? undefined : adminPin,
    setupOnly,
  });
  if (!pilot) {
    adminOidc(app, origin, ui, oidc);
    operations(app, {
      origin,
      audit: openAudit(auditPath),
      bridge,
      backups,
      stats: ui.stats,
      oidc,
      pin: adminPin,
      registrationOpen,
      setupOnly,
    });
  }
  appearance(app, settings);
  let skillsFor = () => [];
  if (managed && !pilot) {
    if (skillsPath) skillsFor = ownSkills(app, managed, origin, skillsPath);
    management(app, managed, origin);
    if (bridge) m365Setup(app, managed, origin);
    discovery(app, managed, origin, links);
  }
  app.get("/portal/setup", (req, res) => {
    if (!req.person.roles.includes("Relay.Admin") || pilot)
      return res.sendStatus(403);
    res.json({
      origin,
      bridgeEnabled: !!bridge,
      webuiEnabled: bridge?.webuiEnabled,
      canManage: !!managed,
      setupOnly,
      issuer: setupOnly ? null : issuer,
      scope: setupOnly ? null : "api://" + entra.id + "/Mcp.Read",
      identity: setupOnly ? null : origin + entra.path,
      services: Array.from(directory.values(), (d) => ({
        id: d.id,
        label: d.label,
        endpoint: origin + "/mcp/" + d.id,
        clients: bridge?.clientProfiles?.(d.id),
        webuiCallback: bridge?.webuiCallback?.(d.id),
        callback: d.provider ? origin + d.provider.path : null,
        auth: d.auth,
        transport: d.transport,
        policy: managed?.policy(d.id),
        grants: d.grants,
      })),
    });
  });
  if (bridge) {
    bridge.install(app, directory, managed, ui.authFailure);
  } else {
    if (setupOnly) {
      app.use((_, res) =>
        res.status(503).json({
          ready: false,
          error: "Persönliche Anmeldung noch nicht eingerichtet",
        }),
      );
      app.use((err, req, res, next) =>
        res.sendStatus(err.status === 400 ? 400 : 500),
      );
      return app;
    }
    function start(
      res,
      provider,
      person,
      loginOnly = false,
      serviceId = "atlassian",
    ) {
      for (const [k, v] of states) if (v.until < Date.now()) states.delete(k);
      if (states.size >= 1000) return res.sendStatus(429);
      const state = random(),
        browser = random(),
        verifier = random(),
        nonce = random();
      states.set(state, {
        person,
        loginOnly,
        serviceId,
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
        code_challenge: createHash("sha256")
          .update(verifier)
          .digest("base64url"),
        ...(provider === entra
          ? { nonce }
          : provider.resource
            ? { resource: provider.resource }
            : {}),
      });
      res.redirect(url.href);
    }
    app.get(["/login", "/connect", "/connect/:service"], (req, res) => {
      const sid = req.params.service || "atlassian";
      if (pilot)
        return start(res, rovo, {
          id: random(),
          roles: [
            "Jira.Read",
            "Confluence.Read",
            ...Array.from(services.values()).map((s) => "Pilot." + s.id),
          ],
        });
      if (req.path !== "/login" && !directory.get(sid)?.provider)
        return res.sendStatus(404);
      start(res, entra, null, req.path === "/login", sid);
    });
    app.get(
      [entra.path, "/oauth/callback", "/oauth/:service/callback"],
      async (req, res) => {
        const provider =
          req.path === entra.path
            ? entra
            : directory.get(req.params.service || "atlassian")?.provider;
        if (!provider || provider.path !== req.path) return res.sendStatus(404);
        const { code, state } = req.query;
        const flow = states.get(state);
        if (
          !flow ||
          flow.provider !== provider ||
          flow.until < Date.now() ||
          typeof code !== "string" ||
          !req.headers.cookie
            ?.split(/;\s*/)
            .includes(cookie + "=" + flow.browser)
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
          if (flow.loginOnly) {
            res.clearCookie(cookie, opts);
            return ui.login(req, res, identity);
          }
          const service = directory.get(flow.serviceId);
          if (!service?.allow(identity.roles).size) return res.sendStatus(403);
          return start(res, service.provider, identity, false, service.id);
        }
        await links.save(
          directory.get(flow.serviceId).key(flow.person.id),
          tokens,
        );
        res.clearCookie(cookie, opts);
        ui.record(
          flow.person.id,
          "Verbindung",
          "ok",
          0,
          "Portal",
          flow.serviceId,
        );
        return ui.login(req, res, flow.person);
      },
    );
    app.get(
      "/.well-known/oauth-protected-resource/mcp/:service",
      (req, res) => {
        if (!directory.has(req.params.service)) return res.sendStatus(404);
        res.json({
          resource: origin + "/mcp/" + req.params.service,
          authorization_servers: [issuer],
          scopes_supported: ["api://" + entra.id + "/Mcp.Read"],
        });
      },
    );
  }
  app.use("/mcp", async (req, res, next) => {
    const sid = req.path.split("/")[1];
    const suffix = sid && sid !== "link" ? "/" + sid : "";
    if (bridge && !suffix) return res.sendStatus(404);
    req.service = directory.get(suffix ? sid : "atlassian");
    if (!req.service) return res.sendStatus(404);
    try {
      const match = /^Bearer ([^ ]+)$/i.exec(req.headers.authorization ?? "");
      if (!match) throw Error();
      req.identity = await verify(
        match[1],
        bridge ? req.service.id : undefined,
      );
      req.allowed = bridge
        ? req.identity.allowed
        : req.service.allow(req.identity.roles);
      if (!req.allowed.size) return res.sendStatus(403);
      next();
    } catch {
      res
        .set(
          "WWW-Authenticate",
          'Bearer resource_metadata="' +
            origin +
            "/.well-known/oauth-protected-resource/mcp" +
            suffix +
            '"',
        )
        .sendStatus(401);
    }
  });
  app.delete(["/mcp/link", "/mcp/:service/link"], async (req, res) => {
    await links.remove(
      bridge ? req.identity.id : req.service.key(req.identity.id),
    );
    res.sendStatus(204);
  });
  app.post(
    ["/mcp", "/mcp/:service"],
    express.json({ limit: "1mb" }),
    async (req, res) => {
      const { id } = req.identity,
        allowed = req.allowed;
      const tokenFor = () =>
        bridge
          ? bridge.access(id, req.service.id)
          : access(req.service, links, id);
      if (modernRequest(req))
        return modernResponse(
          req,
          res,
          origin,
          run,
          tokenFor,
          skillsFor(req.service.id),
        );
      const server = new Server(
        { name: "Relay", version: "0.7.1" },
        { capabilities: { tools: {} } },
      );
      async function run(params) {
        const started = Date.now();
        const audit = (id, tool, result) =>
          ui.record(
            id,
            tool,
            result,
            Date.now() - started,
            "MCP",
            req.service.id,
            params ? "call" : "list",
          );
        const tool = params?.name;
        if (tool !== undefined && !allowed.has(tool)) {
          audit(id, "unbekannt", "abgelehnt");
          throw new McpError(
            ErrorCode.InvalidParams,
            "Werkzeug nicht verfügbar",
          );
        }
        try {
          const token = await tokenFor();
          const result = await req.service.relay(token, allowed, params);
          audit(id, tool ?? "list", result.isError ? "Fehler" : "ok");
          return result;
        } catch {
          audit(id, tool ?? "list", "Fehler");
          throw new McpError(
            ErrorCode.InternalError,
            "Zugriff fehlgeschlagen. Verbindung unter " + origin + "/ prüfen.",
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
    },
  );
  app.all("/mcp", (_, res) => res.sendStatus(405));
  app.use((err, req, res, next) => {
    if (!res.headersSent) res.sendStatus(err.status === 400 ? 400 : 502);
  });
  return app;
}
