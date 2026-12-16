import { registry } from "./services.js";
import express from "express";
import { Agent } from "undici";
import { resolve4 } from "node:dns";
import { isIP } from "node:net";
import { publicAddress } from "./appearance.js";
import { atlassianCatalog, permissions } from "./proxy.js";
import { createHash, randomUUID } from "node:crypto";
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
  if (
    typeof value !== "string" ||
    value.length > 1500 ||
    !/^https:\/\/[^\s\\?#]+$/i.test(value)
  )
    throw Error();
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
  const { modern = false, skills = false } = input;
  if (
    typeof modern !== "boolean" ||
    typeof skills !== "boolean" ||
    (modern && transport !== "http") ||
    (skills && !modern) ||
    typeof label !== "string" ||
    !label.trim() ||
    /[\p{Cc}\p{Cf}]/u.test(label) ||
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
    modern,
    skills,
    tools: [...new Set(tools)],
    url: endpoint(input.url, origin),
  };
  if (input.writeTools !== undefined && !Array.isArray(input.writeTools))
    throw Error();
  d.writeTools = [...new Set(input.writeTools ?? [])];
  if (d.tools.some(unsafeRead) || d.writeTools.some((n) => reserved.has(n)))
    throw Error();
  if (d.writeTools.length) {
    if (
      d.writeTools.length > 200 ||
      d.writeTools.some((n) => d.tools.includes(n)) ||
      typeof input.writeRole !== "string" ||
      !/^[a-z][\w.-]{0,80}$/i.test(input.writeRole) ||
      ["relay.admin", role.toLowerCase()].includes(
        input.writeRole.toLowerCase(),
      )
    )
      throw Error();
    d.writeRole = input.writeRole;
  }
  if (auth === "oauth") {
    const { authorize, token, clientId, scope, resource } = input.oauth;
    if (
      typeof clientId !== "string" ||
      !clientId.trim() ||
      clientId.length > 512 ||
      /[\s\p{Cc}\p{Cf}]/u.test(clientId) ||
      typeof scope !== "string" ||
      !scope.trim() ||
      scope.length > 2048 ||
      /[\p{Cc}\p{Cf}]/u.test(scope) ||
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
  const grants = { [d.role]: d.tools };
  if (d.writeTools.length) grants[d.writeRole] = d.writeTools;
  return registry([{ ...d, grants }], dispatcher).get(d.id);
}
const readCatalog = [
  ...new Set([
    ...atlassianCatalog["Jira.Read"],
    ...atlassianCatalog["Confluence.Read"],
  ]),
];
const writeCatalog = [
  ...atlassianCatalog["Jira.Write"],
  ...atlassianCatalog["Confluence.Write"],
];
// Sammelaufrufe könnten die Freigabe je Werkzeug umgehen.
const reserved = new Set([
  "executeRead",
  "executeWrite",
  "executeDestructive",
  ...[
    "deleteJiraIssue",
    "deleteJiraComment",
    "deleteJiraIssueAttachment",
    "createJiraProject",
    "updateJiraProject",
    "getJiraWorkflows",
    "getJiraWorkflowEditorLink",
    "getJiraScreen",
    "updateJiraScreen",
  ],
]);
const unsafeRead = (name) => reserved.has(name) || writeCatalog.includes(name);
function adapter(input) {
  if (
    !Array.isArray(input.read) ||
    !Array.isArray(input.write) ||
    !input.read.length ||
    input.read.some((n) => !readCatalog.includes(n)) ||
    input.write.some((n) => !writeCatalog.includes(n))
  )
    throw Error();
  return {
    id: "atlassian",
    read: [...new Set(input.read)],
    write: [...new Set(input.write)],
    enabled: true,
  };
}
const digest = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
export async function openDirectory(file, initial, origin) {
  const directory = registry(initial),
    records = new Map();
  let rows = [];
  try {
    rows = JSON.parse(await readFile(file, "utf8"));
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  if (!Array.isArray(rows)) throw Error("Ungültiges Dienstverzeichnis");
  for (const row of rows) {
    if (
      typeof row.enabled !== "boolean" ||
      (row.version !== undefined &&
        (typeof row.version !== "string" ||
          (!/^[a-f0-9-]{36}$/.test(row.version) &&
            !/^[a-f0-9]{64}$/.test(row.version))))
    )
      throw Error("Ungültiger Dienststatus");
    if (records.has(row.id) || directory.has(row.id))
      throw Error("Doppelte Dienstkennung");
    const d = row.id === "atlassian" ? adapter(row) : clean(row, origin);
    d.version = row.version ?? digest(row);
    d.instanceId = row.instanceId ?? d.version;
    d.enabled = row.enabled === true;
    records.set(d.id, d);
    if (d.id !== "atlassian") {
      const service = build(d);
      if (d.enabled) directory.set(d.id, service);
    }
  }
  function policy(id) {
    const row = records.get(id),
      s = directory.get(id);
    if (id === "atlassian")
      return {
        enabled: !!s && (row?.enabled ?? true),
        read: row?.read ?? [...permissions(["Jira.Read", "Confluence.Read"])],
        write: row?.write ?? [],
      };
    if (row)
      return { enabled: row.enabled, read: row.tools, write: row.writeTools };
    return {
      enabled: !!s,
      read: [...new Set(Object.values(s?.grants ?? {}).flat())].filter(
        (n) => !unsafeRead(n),
      ),
      write: [],
    };
  }
  function revision(id) {
    const d = records.get(id),
      s = directory.get(id);
    const fields = [id, d?.version, s?.fingerprint, policy(id)];
    if (d?.modern) fields.push(d.modern, d.skills);
    return digest(fields);
  }
  function describe() {
    return [...new Set([...directory.keys(), ...records.keys()])]
      .filter((id) => id !== "atlassian" || directory.has(id))
      .map((id) => {
        const d = records.get(id),
          s = directory.get(id);
        const base = {
          id,
          label: s?.label ?? d?.label,
          auth: s?.auth ?? d?.auth,
          ...policy(id),
          revision: revision(id),
        };
        if (id === "atlassian") return { ...base, catalog: atlassianCatalog };
        if (!d) return base;
        return { ...d, ...base, managed: true };
      });
  }
  let busy = false;
  async function save(id, value) {
    if (busy) throw Error("Speicherung läuft");
    busy = true;
    try {
      const next = new Map(records);
      const d = value
        ? {
            ...value,
            version: randomUUID(),
            instanceId: records.get(id)?.instanceId ?? randomUUID(),
          }
        : null;
      const service = d && id !== "atlassian" ? build(d) : null;
      if (d) next.set(id, d);
      else next.delete(id);
      const tmp = file + "." + randomUUID();
      await writeFile(tmp, JSON.stringify([...next.values()]), {
        mode: 0o600,
        flag: "wx",
      });
      await rename(tmp, file);
      if (d) records.set(id, d);
      else records.delete(id);
      if (id !== "atlassian") {
        if (d?.enabled) directory.set(id, service);
        else directory.delete(id);
      }
    } finally {
      busy = false;
    }
  }
  return {
    directory,
    records,
    save,
    policy,
    revision,
    describe,
    get busy() {
      return busy;
    },
  };
}
export { endpoint, dispatcher };
export function management(app, state, origin) {
  const { directory, records, save, revision } = state;
  app.use(
    "/portal/services",
    (req, res, next) =>
      req.person.roles.includes("Relay.Admin") ? next() : res.sendStatus(403),
    express.json({ limit: "32kb" }),
    (req, res, next) => (state.busy ? res.sendStatus(409) : next()),
  );
  function editable(req, res, next) {
    const id = req.params.id;
    if (id === "atlassian" || !records.has(id)) return res.sendStatus(400);
    if (req.body?.revision !== revision(id)) return res.sendStatus(409);
    next();
  }
  const upsert = async (req, res) => {
    let d;
    try {
      d = clean(req.body, origin);
      build(d);
      if (
        (req.params.id && d.id !== req.params.id) ||
        (d.writeTools.length && req.body.confirmWrite !== true)
      )
        throw Error();
    } catch {
      return res.sendStatus(400);
    }
    if (!req.params.id) {
      if (directory.has(d.id) || records.has(d.id)) return res.sendStatus(409);
      if (records.size >= 100) return res.sendStatus(400);
    }
    await save(d.id, { ...d, enabled: records.get(d.id)?.enabled ?? true });
    res
      .status(req.params.id ? 200 : 201)
      .json({ endpoint: origin + "/mcp/" + d.id });
  };
  app.post("/portal/services", upsert);
  app.post("/portal/services/:id/update", editable, upsert);
  app.post("/portal/services/:id/delete", editable, async (req, res) => {
    if (req.body.confirm !== req.params.id) return res.sendStatus(400);
    await save(req.params.id, null);
    res.json({ deleted: true });
  });
  app.post("/portal/services/atlassian/permissions", async (req, res) => {
    if (!directory.has("atlassian")) return res.sendStatus(404);
    if (req.body?.revision !== revision("atlassian"))
      return res.sendStatus(409);
    let d;
    try {
      d = adapter(req.body);
      d.enabled = state.policy("atlassian").enabled;
      if (d.write.length && req.body.confirmWrite !== true) throw Error();
    } catch {
      return res.sendStatus(400);
    }
    await save("atlassian", d);
    res.json({ saved: true });
  });
  app.post("/portal/services/:id/state", async (req, res) => {
    const current = records.get(req.params.id);
    if (
      !current ||
      current.id === "atlassian" ||
      typeof req.body?.enabled !== "boolean"
    )
      return res.sendStatus(400);
    if (
      req.body.revision !== undefined &&
      req.body.revision !== revision(current.id)
    )
      return res.sendStatus(409);
    const d = { ...current, enabled: req.body.enabled };
    await save(d.id, d);
    res.json({ enabled: d.enabled });
  });
}
