import { usageStats } from "./stats.js";
import express from "express";
import { access } from "./services.js";
import { rateLimit } from "express-rate-limit";
import { randomBytes, timingSafeEqual, createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { permissions } from "./proxy.js";

const key = "__Host-portal";
const ttl = 30 * 60 * 1000;
const opts = { secure: true, httpOnly: true, sameSite: "lax", path: "/" };
const readCookie = (req) =>
  req.headers.cookie
    ?.split(/;\s*/)
    .find((x) => x.startsWith(key + "="))
    ?.slice(key.length + 1);

export function portal(
  app,
  {
    origin,
    links,
    rovo,
    relay,
    pilot,
    audit,
    directory,
    managed,
    adminPin,
    bridgeEnabled,
    setupOnly,
    oidcLogin,
    statsPath,
  },
) {
  const sessions = new Map(),
    history = new Map();
  const stats = usageStats(statsPath);
  function authFailure(service, denied = false) {
    stats.record(service, "", denied ? "abgelehnt" : "Fehler", 0, "session");
  }
  function record(
    id,
    tool,
    result,
    ms,
    source = "MCP",
    service = "atlassian",
    kind = tool === "list" ? "list" : "call",
  ) {
    if (source === "MCP") stats.record(service, tool, result, ms, kind);
    if (!history.has(id) && history.size >= 1000)
      history.delete(history.keys().next().value);
    const items = history.get(id) || [];
    items.unshift({ tool, result, ms, time: Date.now(), source, service });
    history.set(id, items.slice(0, 100));
    audit(id, tool, result, service);
  }
  function end(token) {
    const session = sessions.get(token);
    sessions.delete(token);
    if (session && pilot) {
      history.delete(session.id);
      links.remove(session.id).catch(() => {});
    }
  }
  function expire() {
    stats.prune();
    const now = Date.now();
    for (const [id, s] of sessions) if (s.until <= now) end(id);
    for (const [id, items] of history) {
      while (items.length && items.at(-1).time < now - 86400000) items.pop();
      if (!items.length) history.delete(id);
    }
  }
  const timer = setInterval(expire, 60000);
  timer.unref();
  function login(req, res, identity) {
    expire();
    end(readCookie(req));
    if (sessions.size >= 500) return res.sendStatus(503);
    const token = randomBytes(32).toString("base64url");
    sessions.set(token, {
      ...identity,
      until: Date.now() + ttl,
      tools: null,
      catalogs: new Map(),
    });
    res.cookie(key, token, { ...opts, maxAge: ttl });
    if (identity.pinAdmin && !identity.oidcAdmin) return res.sendStatus(204);
    res.redirect(303, "/");
  }
  app.get("/icons.js", (_, res) =>
    res.sendFile(
      fileURLToPath(
        new URL("node_modules/lucide/dist/umd/lucide.min.js", import.meta.url),
      ),
    ),
  );
  for (const name of [
    "index.html",
    "portal.css",
    "portal-client.js",
    "stats-client.js",
    "stats.css",
  ]) {
    app.get(name === "index.html" ? "/" : "/" + name, (req, res) =>
      res.sendFile(fileURLToPath(new URL(name, import.meta.url))),
    );
  }
  if (adminPin && !/^[0-9]{12,32}$/.test(adminPin))
    throw Error("ADMIN_PIN muss 12 bis 32 Ziffern enthalten");
  const digest = (value) => createHash("sha256").update(value).digest();
  const expected = adminPin ? digest(adminPin) : null;
  app.get("/mode", (_, res) =>
    res.json({
      pilot,
      oidcLogin: !!oidcLogin,
      pinLogin: !!expected,
      setupOnly,
      bridgeEnabled,
    }),
  );
  if (expected)
    app.post(
      "/admin/login",
      (req, res, next) =>
        req.headers.origin === origin && req.is("application/json")
          ? next()
          : res.sendStatus(403),
      rateLimit({
        windowMs: 60000,
        limit: 5,
        skipSuccessfulRequests: true,
        keyGenerator: () => "admin",
        legacyHeaders: false,
        standardHeaders: true,
      }),
      express.json({ limit: "1kb" }),
      (req, res) => {
        const value = req.body?.pin;
        if (
          typeof value !== "string" ||
          !timingSafeEqual(expected, digest(value))
        ) {
          authFailure("Admin-PIN");
          return res.sendStatus(401);
        }
        login(req, res, {
          id: randomBytes(32).toString("hex"),
          roles: ["Relay.Admin"],
          pinAdmin: true,
        });
      },
    );
  app.use("/portal", (req, res, next) => {
    if (req.method !== "GET" && req.headers.origin !== origin)
      return res.sendStatus(403);
    expire();
    req.person = sessions.get(readCookie(req));
    if (!req.person) return res.sendStatus(401);
    if (
      req.person.pinAdmin &&
      !req.path.startsWith("/services/") &&
      req.path !== "/services" &&
      ![
        "/status",
        "/setup",
        "/operations",
        "/operations/revoke",
        "/design/scan",
        "/design/save",
        "/logout",
      ].includes(req.path)
    )
      return res.sendStatus(403);
    next();
  });
  app.get("/portal/status", async (req, res) => {
    const { id, roles, until, catalogs } = req.person;
    const admin = roles.includes("Relay.Admin");
    const statistics = admin ? stats.snapshot() : undefined;
    const usage = new Map();
    for (const row of statistics?.rows || []) {
      if (row.kind === "session") continue;
      const sum = usage.get(row.service) || {
        service: row.service,
        lists: 0,
        calls: 0,
        errors: 0,
        ms: 0,
      };
      if (row.kind === "list") sum.lists += row.count;
      else sum.calls += row.count;
      sum.errors += row.errors + row.denied;
      sum.ms += row.ms;
      usage.set(row.service, sum);
    }
    const management = admin
      ? {
          origin,
          statistics,
          usage: [...usage.values()],
          bridgeEnabled,
          canManage: !!managed,
          setupOnly,
          directory: managed?.describe?.() ?? [
            ...[...directory.values()]
              .filter((d) => !managed?.records.has(d.id))
              .map(({ label, id }) => ({ label, id, enabled: true })),
            ...[...(managed?.records.values() || [])].map(
              ({ label, id, enabled }) => ({
                label,
                id,
                enabled,
                managed: true,
              }),
            ),
          ],
        }
      : {};
    if (req.person.pinAdmin)
      return res.json({
        admin: true,
        pinAdmin: true,
        ...management,
        until,
        roles: [],
        events: [],
        services: [],
      });
    const visible = Array.from(directory.values()).filter(
      (d) => d.allow(roles).size,
    );
    const services = await Promise.all(
      visible.map(async (d) => {
        const connected = d.auth === "none" || (await links.has(d.key(id)));
        return {
          id: d.id,
          label: d.label,
          transport: d.transport,
          auth: d.auth,
          connected,
          tools: connected ? catalogs.get(d.id) || null : null,
          endpoint: pilot ? null : origin + "/mcp/" + d.id,
        };
      }),
    );
    const first = services.find((s) => s.id === "atlassian") || services[0];
    res.json({
      ...first,
      ...management,
      pilot,
      services,
      until,
      admin: roles.includes("Relay.Admin"),
      roles: roles.filter((x) => ["Jira.Read", "Confluence.Read"].includes(x)),
      events: (history.get(id) || []).filter((e) => {
        const allow = directory.get(e.service)?.allow(roles);
        return (
          allow?.size &&
          (["list", "unbekannt", "Verbindung"].includes(e.tool) ||
            allow.has(e.tool))
        );
      }),
    });
  });
  app.post(
    "/portal/token/:service",
    express.json({ limit: "12kb" }),
    async (req, res) => {
      const s = req.person,
        d = directory.get(req.params.service);
      if (!d?.allow(s.roles).size || d.auth !== "bearer" || pilot)
        return res.sendStatus(403);
      const token = req.body?.token;
      if (typeof token !== "string" || !/^\S{1,8192}$/.test(token))
        return res.sendStatus(400);
      await links.save(d.key(s.id), { access_token: token, expires_in: 86400 });
      s.catalogs.delete(d.id);
      res.sendStatus(204);
    },
  );
  app.post(["/portal/check", "/portal/check/:service"], async (req, res) => {
    const s = req.person,
      d = directory.get(req.params.service || "atlassian");
    if (!d?.allow(s.roles).size) return res.sendStatus(403);
    if (s.busy || Date.now() - s.last < 5000) return res.sendStatus(429);
    s.busy = true;
    s.last = Date.now();
    try {
      const token = await access(d, links, s.id);
      const allowed = d.allow(s.roles);
      const result = await d.relay(token, allowed);
      const names = result.tools
        .map((t) => t.name)
        .filter((n) => allowed.has(n))
        .sort();
      s.catalogs.set(d.id, names);
      if (d.id === "atlassian") s.tools = names;
      record(s.id, "list", "ok", Date.now() - s.last, "Portal", d.id);
      res.sendStatus(200);
    } catch {
      s.catalogs.delete(d.id);
      if (d.id === "atlassian") s.tools = null;
      record(s.id, "list", "Fehler", Date.now() - s.last, "Portal", d.id);
      res.sendStatus(502);
    } finally {
      s.busy = false;
    }
  });
  app.post("/portal/test/:service", async (req, res) => {
    const s = req.person,
      service = req.params.service;
    if (!["jira", "confluence"].includes(service)) return res.sendStatus(404);
    if (
      !s.tools ||
      !s.roles.includes(service === "jira" ? "Jira.Read" : "Confluence.Read")
    )
      return res.sendStatus(403);
    if (s.busy || Date.now() - s.probed < 2000) return res.sendStatus(429);
    s.busy = true;
    s.probed = Date.now();
    try {
      const token = await links.access(s.id, (refresh_token) =>
        rovo.exchange({ grant_type: "refresh_token", refresh_token }),
      );
      const allowed = permissions(s.roles);
      const answer = await probe(service, s.tools, async (name, args) => {
        if (!allowed.has(name)) throw Error();
        const now = Date.now();
        let outcome = "Fehler";
        try {
          const r = await relay(token, allowed, { name, arguments: args });
          if (r.isError)
            throw Error(
              r.content?.some((i) => /\b404\b/.test(i.text))
                ? "404"
                : "upstream",
            );
          outcome = "ok";
          return r;
        } finally {
          record(s.id, name, outcome, Date.now() - now, "Portal");
        }
      });
      res.json({ answer });
    } catch (e) {
      res.json({
        answer:
          e.message === "404"
            ? "404 · Site und App prüfen"
            : "Zugriff nicht bestätigt",
      });
    } finally {
      s.busy = false;
    }
  });
  app.post("/portal/logout", (req, res) => {
    end(readCookie(req));
    res.clearCookie(key, opts);
    res.sendStatus(204);
  });
  return {
    login,
    stats: stats.snapshot,
    record,
    authFailure,
    flushStats: stats.flush,
  };
}
function inspectResult(result, visit) {
  const stack = [result.structuredContent];
  for (const item of result.content || []) {
    if (item.type === "text")
      try {
        stack.push(JSON.parse(item.text));
      } catch {}
  }
  while (stack.length) {
    const obj = stack.pop();
    if (!obj || typeof obj !== "object") continue;
    visit(obj);
    stack.push(
      ...Object.values(obj)
        .filter((x) => x && typeof x === "object")
        .slice(0, 200),
    );
  }
}

export async function probe(service, tools, call) {
  const jira = service === "jira";
  const name = (
    jira
      ? ["listJiraProjects", "getVisibleJiraProjects"]
      : ["listConfluenceSpaces", "getConfluenceSpaces"]
  ).find((n) => tools.includes(n));
  if (!name || !tools.includes("getAccessibleAtlassianResources"))
    return "Werkzeug nicht verfügbar";
  const sites = await call("getAccessibleAtlassianResources", {});
  const ids = new Set();
  inspectResult(sites, (x) => {
    const id = x.cloudId || x.cloud_id || x.id;
    if (
      typeof id === "string" &&
      /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)
    )
      ids.add(id);
  });
  if (!ids.size)
    for (const item of sites.content || []) {
      if (item.type === "text")
        for (const match of item.text.matchAll(
          /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/gi,
        ))
          ids.add(match[0]);
    }
  if (ids.size !== 1)
    return ids.size
      ? "Mehrere Sites · Auswahl erforderlich"
      : "Keine Site erkannt";
  const result = await call(name, {
    cloudId: [...ids][0],
    ...(jira ? { maxResults: 1 } : { limit: 1 }),
  });
  let found = false,
    empty = false;
  inspectResult(result, (x) => {
    if (x.id && (x.name || x.key)) found = true;
    if (
      ["values", "results", "projects", "spaces"].some(
        (k) => Array.isArray(x[k]) && !x[k].length,
      )
    )
      empty = true;
  });
  return found
    ? "Datensatz gelesen"
    : empty
      ? "Liste leer"
      : "Kein Datensatz bestätigt";
}
