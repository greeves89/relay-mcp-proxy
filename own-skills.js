import express from "express";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync, renameSync, unlinkSync } from "node:fs";

function validate(skills) {
  if (!Array.isArray(skills) || skills.length > 10)
    throw Error("Skill-Liste ungültig");
  const names = new Set(["jira-lesen"]);
  return skills.map(({ name, description, body }) => {
    if (
      typeof name !== "string" ||
      name.length > 64 ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) ||
      names.has(name) ||
      typeof description !== "string" ||
      !description.trim() ||
      description.length > 500 ||
      /[\x00-\x1f\x7f\u2028\u2029]/.test(description) ||
      typeof body !== "string" ||
      !body.trim() ||
      body.length > 32000 ||
      body.includes("\0")
    )
      throw Error("Skill ungültig");
    names.add(name);
    return { name, description, body };
  });
}

export function ownSkills(app, managed, origin, file = "/data/skills.json") {
  let records = new Map();
  try {
    for (const row of JSON.parse(readFileSync(file, "utf8"))) {
      if (!row.id || !row.identity || !row.revision || records.has(row.id))
        throw Error("Ungültige Skill-Datei");
      records.set(row.id, { ...row, skills: validate(row.skills) });
    }
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  function identity(id) {
    const row = managed.records.get(id);
    const service = managed.directory.get(id);
    const key =
      id === "atlassian" && (service || row)
        ? "atlassian"
        : row
          ? (row.instanceId ?? row.version)
          : service?.fingerprint;
    if (!key) return;
    return createHash("sha256")
      .update(JSON.stringify([origin, id, key]))
      .digest("hex");
  }
  function current(id) {
    const key = identity(id);
    if (!key) return;
    const saved = records.get(id);
    return saved?.identity === key
      ? saved
      : { id, identity: key, revision: key, skills: [] };
  }
  const route = "/portal/services/:id/skills";
  function guard(req, res, next) {
    res.set("Cache-Control", "no-store");
    if (
      !req.person?.roles?.includes("Relay.Admin") ||
      ((req.method === "PUT" || req.headers.origin) &&
        req.headers.origin !== origin)
    )
      return res.sendStatus(403);
    if (!current(req.params.id)) return res.sendStatus(404);
    next();
  }
  app.get(route, guard, (req, res) => {
    const { skills, revision } = current(req.params.id);
    res.json({ skills, revision });
  });
  app.put(route, guard, express.json({ limit: "2mb" }), (req, res) => {
    const id = req.params.id,
      row = current(id);
    if (!row || managed.busy || req.body?.revision !== row.revision)
      return res.sendStatus(409);
    if (req.body.confirm !== true) return res.sendStatus(400);
    let skills;
    try {
      skills = validate(req.body.skills);
    } catch {
      return res.sendStatus(400);
    }
    const revision = randomUUID();
    const next = new Map(
      [...records].filter(([key, v]) => identity(key) === v.identity),
    );
    next.set(id, { ...row, skills, revision });
    // Kurzer synchroner Austausch verhindert parallele Schreibvorgänge im Einzelprozess.
    const temp = file + "." + randomUUID();
    try {
      writeFileSync(temp, JSON.stringify([...next.values()]), {
        mode: 0o600,
        flag: "wx",
        flush: true,
      });
      renameSync(temp, file);
    } catch (error) {
      if (error.code !== "EEXIST") {
        try {
          unlinkSync(temp);
        } catch {}
      }
      return res.sendStatus(500);
    }
    records = next;
    res.json({ skills, revision });
  });
  return (id) => structuredClone(current(id)?.skills ?? []);
}
