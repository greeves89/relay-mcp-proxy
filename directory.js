import { registry } from "./services.js";
import express from "express";
import { Agent } from "undici";
import { resolve4 } from "node:dns";
import { isIP } from "node:net";
import { publicAddress } from "./appearance.js";
import { randomUUID } from "node:crypto";
import { readFile, writeFile, rename } from "node:fs/promises";

// DNS direkt beim Verbindungsaufbau prüfen, auch nach Änderungen beim Anbieter.
const dispatcher = new Agent({
  connect: {
    family: 4,
    lookup(host, options, done) {
      resolve4(host, (err, ips) => {
        if (err || !ips?.length || !ips.every(publicAddress))
          return done(Error("Kein öffentliches Ziel"));
        if (options.all)
          return done(
            null,
            ips.map((address) => ({ address, family: 4 })),
          );
        done(null, ips[0], 4);
      });
    },
  },
});
function endpoint(value, origin) {
  if (typeof value !== "string" || value.length > 1500) throw Error();
  const u = new URL(value);
  if (
    u.protocol !== "https:" ||
    u.port ||
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    u.origin === origin ||
    isIP(u.hostname) ||
    !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(u.hostname) ||
    /\.(local|internal|localhost)$/.test(u.hostname)
  )
    throw Error();
  return u.href;
}
function clean(input, origin) {
  const { id, label, auth, role, transport, tools } = input;
  if (
    typeof label !== "string" ||
    !label.trim() ||
    label.length > 80 ||
    typeof role !== "string" ||
    !/^[a-z][\w.-]{0,80}$/i.test(role) ||
    role.toLowerCase() === "relay.admin" ||
    !Array.isArray(tools) ||
    tools.length > 200 ||
    !tools.length
  )
    throw Error();
  const d = {
    id,
    label: label.trim(),
    auth,
    role,
    transport,
    tools: [...new Set(tools)],
    url: endpoint(input.url, origin),
  };
  if (auth === "oauth") {
    const { authorize, token, clientId, scope, resource } = input.oauth;
    if (
      typeof clientId !== "string" ||
      !clientId.trim() ||
      typeof scope !== "string" ||
      !scope.trim() ||
      input.oauth.secretEnv
    )
      throw Error();
    d.oauth = {
      authorize: endpoint(authorize, origin),
      token: endpoint(token, origin),
      clientId,
      scope,
      ...(resource ? { resource: endpoint(resource, origin) } : {}),
    };
  }
  return d;
}
function build(d) {
  return registry([{ ...d, grants: { [d.role]: d.tools } }], dispatcher).get(
    d.id,
  );
}
export async function openDirectory(file, initial, origin) {
  const directory = registry(initial);
  const records = new Map();
  let rows = [];
  try {
    rows = JSON.parse(await readFile(file, "utf8"));
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  for (const row of rows) {
    const d = clean(row, origin),
      service = build(d);
    if (records.has(d.id) || directory.has(d.id))
      throw Error("Doppelte Dienstkennung");
    records.set(d.id, { ...d, enabled: row.enabled === true });
    if (row.enabled === true) directory.set(d.id, service);
  }
  let busy = false;
  async function save(d, service) {
    if (busy) throw Error("Speicherung läuft");
    busy = true;
    try {
      const next = new Map(records).set(d.id, d);
      const tmp = file + "." + randomUUID();
      await writeFile(tmp, JSON.stringify([...next.values()]), {
        mode: 0o600,
        flag: "wx",
      });
      await rename(tmp, file);
      records.set(d.id, d);
      if (d.enabled) directory.set(d.id, service);
      else directory.delete(d.id);
    } finally {
      busy = false;
    }
  }
  return { directory, records, save };
}
export function management(app, state, origin) {
  const { directory, records, save } = state;
  app.use(
    "/portal/services",
    (req, res, next) =>
      req.person.roles.includes("Relay.Admin") ? next() : res.sendStatus(403),
    express.json({ limit: "32kb" }),
  );
  app.post("/portal/services", async (req, res) => {
    let d, service;
    try {
      d = clean(req.body, origin);
      service = build(d);
    } catch {
      return res.sendStatus(400);
    }
    if (directory.has(d.id) || records.has(d.id)) return res.sendStatus(409);
    if (records.size >= 100) return res.sendStatus(400);
    await save({ ...d, enabled: true }, service);
    res.status(201).json({ endpoint: origin + "/mcp/" + d.id });
  });
  app.post("/portal/services/:id/state", async (req, res) => {
    const current = records.get(req.params.id);
    if (!current || typeof req.body?.enabled !== "boolean")
      return res.sendStatus(400);
    const d = { ...current, enabled: req.body.enabled };
    await save(d, build(d));
    res.json({ enabled: d.enabled });
  });
}
