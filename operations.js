import express from "express";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync, renameSync } from "node:fs";

const digest = (v) =>
  createHash("sha256").update(String(v)).digest("hex").slice(0, 16);
const serviceId = (id) =>
  typeof id === "string" && /^[a-z][a-z0-9-]{0,40}$/.test(id) ? id : null;
function actor(user) {
  if (user.oidcAdmin) return "OIDC · " + digest(user.id);
  if (user.pinAdmin) return "Admin-PIN";
  return "Konto · " + digest(user.id);
}
export function openAudit(file) {
  let rows = [],
    failed = false;
  if (file)
    try {
      rows = JSON.parse(readFileSync(file, "utf8"));
      if (
        !Array.isArray(rows) ||
        rows.some(
          (r) => !r || typeof r.action !== "string" || !Number.isFinite(r.time),
        )
      )
        throw Error();
    } catch (e) {
      if (e.code !== "ENOENT") throw Error("Adminprotokoll nicht lesbar");
    }
  function save(next) {
    if (file) {
      const tmp = file + "." + randomUUID();
      try {
        writeFileSync(tmp, JSON.stringify(next), {
          flag: "wx",
          mode: 0o600,
          flush: true,
        });
        renameSync(tmp, file);
      } catch {
        failed = true;
        throw Error("Adminprotokoll nicht schreibbar");
      }
    }
    rows = next;
    failed = false;
  }
  // Vor der Änderung bereits festhalten, falls der Prozess vor Antwortende ausfällt.
  function start(person, action, service) {
    const row = {
      key: randomUUID(),
      actor: actor(person),
      time: Date.now(),
      action,
      service: serviceId(service),
      status: null,
    };
    save([row, ...rows.slice(0, 999)]);
    return (status, id, target) => {
      const next = rows.map((r) =>
        r.key === row.key
          ? {
              ...row,
              status,
              service: serviceId(id) ?? row.service,
              ...(target ? { target: digest(target) } : {}),
            }
          : r,
      );
      save(next);
    };
  }
  return {
    start,
    recent: () => rows.slice(0, 100).map(({ key, ...entry }) => entry),
    status: () => ({ persistent: !!file, failed }),
  };
}
const verbs = new Map([
  ["clients", "Clientfreigabe geändert"],
  ["update", "Dienst geändert"],
  ["delete", "Dienst gelöscht"],
  ["permissions", "Rechte geändert"],
  ["state", "Dienststatus geändert"],
  ["skills", "Skills geändert"],
]);
export function operations(
  app,
  {
    origin,
    audit,
    bridge,
    backups,
    stats,
    oidc,
    pin,
    registrationOpen,
    setupOnly,
  },
) {
  const health = () => {
    const backup = backups?.status() ?? { enabled: false };
    const storage = audit.status();
    const statsFailed = !!stats?.()?.failed;
    const backupFailed =
      backup.enabled &&
      (backup.lastFailure > (backup.lastSuccess ?? 0) ||
        (backup.lastSuccess &&
          Date.now() - backup.lastSuccess > backup.intervalMinutes * 120000));
    return {
      setup: !!setupOnly && !bridge,
      ready: !storage.failed && !statsFailed && !backupFailed,
      backup,
      storage,
      statsFailed,
      oidc: !!oidc,
      pin: !!pin,
      registrationOpen: !!registrationOpen,
      started: Math.floor(Date.now() - process.uptime() * 1000),
    };
  };
  app.get("/health/ready", (_, res) => {
    const ready = health().ready;
    res.status(ready ? 200 : 503).json({ ready });
  });
  app.use("/portal", (req, res, next) => {
    if (!["PUT", "POST"].includes(req.method)) return next();
    const path = req.path.toLowerCase().replace(/\/$/, "");
    const match =
      /^\/services\/([^/]+)\/(update|delete|permissions|state|skills|clients)$/.exec(
        path,
      );
    const action = match
      ? verbs.get(match[2])
      : path === "/services"
        ? "Dienst angelegt"
        : path === "/design/save"
          ? "Design geändert"
          : path === "/operations/revoke"
            ? "Sitzung widerrufen"
            : null;
    if (!action) return next();
    if (
      req.headers.origin !== origin ||
      !req.person?.roles?.includes("Relay.Admin")
    )
      return res.sendStatus(403);
    let end;
    try {
      end = audit.start(req.person, action, match?.[1]);
    } catch {
      return res.sendStatus(503);
    }
    let ended = false;
    function finish(status) {
      if (ended) return;
      ended = true;
      try {
        end(
          status,
          res.locals.auditService ??
            (path === "/services" && status === 201 ? req.body?.id : null),
          res.locals.auditTarget,
        );
      } catch {
        console.error("Adminprotokoll konnte nicht abgeschlossen werden");
      }
    }
    res.once("finish", () => finish(res.statusCode));
    res.once("close", () => finish(499));
    next();
  });
  app.get("/portal/operations", (req, res) => {
    if (!req.person?.roles?.includes("Relay.Admin")) return res.sendStatus(403);
    res.json({
      health: health(),
      actor: actor(req.person),
      sessions: bridge?.listSessions?.() ?? [],
      direct: !!bridge,
      events: audit.recent(),
    });
  });
  app.post(
    "/portal/operations/revoke",
    express.json({ limit: "1kb" }),
    (req, res) => {
      if (
        !req.person?.roles?.includes("Relay.Admin") ||
        req.headers.origin !== origin
      )
        return res.sendStatus(403);
      const { id, confirm } = req.body ?? {};
      if (
        confirm !== true ||
        typeof id !== "string" ||
        !/^[a-f0-9-]{36}$/.test(id)
      )
        return res.sendStatus(400);
      const s = bridge?.listSessions?.().find((x) => x.id === id);
      if (!s) return res.sendStatus(404);
      res.locals.auditService = s.service;
      res.locals.auditTarget = id;
      return res.sendStatus(bridge.revokeSession(id) ? 204 : 404);
    },
  );
}
