import { createHash } from "node:crypto";

// Bewusst statische, kanonische Skill-URIs. Keine lokale Ablage oder Ausführung.
function check(ok) {
  if (!ok) throw new Error("Skill oder Datei nicht verifizierbar");
}
function path(uri) {
  check(
    typeof uri === "string" && uri.length <= 2048 && uri.startsWith("skill://"),
  );
  const parts = uri.slice(8).split("/");
  check(
    parts.length >= 2 &&
      parts.every(
        (x) => /^[a-zA-Z0-9._-]+$/.test(x) && x !== "." && x !== "..",
      ),
  );
  return parts;
}
function manifest(skill) {
  const parts = path(skill?.uri);
  check(
    parts.at(-1) === "SKILL.md" && parts.at(-2) === skill.frontmatter?.name,
  );
  check(
    typeof skill.frontmatter.description === "string" &&
      skill.frontmatter.description.trim(),
  );
  const root = skill.uri.slice(0, -8);
  check(Array.isArray(skill.resources) && skill.resources.length <= 512);
  const files = new Map();
  let total = 0;
  for (const entry of skill.resources) {
    path(entry?.uri);
    check(entry.uri.startsWith(root) && !files.has(entry.uri));
    check(
      typeof entry.digest === "string" &&
        /^sha256:[0-9a-f]{64}$/.test(entry.digest),
    );
    check(
      Number.isSafeInteger(entry.size) &&
        entry.size >= 0 &&
        (total += entry.size) <= 16777216,
    );
    files.set(entry.uri, entry);
  }
  check(files.has(skill.uri));
  return files;
}
async function page(call, cursor) {
  if (cursor !== undefined)
    check(
      typeof cursor === "string" && cursor.length > 0 && cursor.length <= 4096,
    );
  const r = await call("skills/list", cursor === undefined ? {} : { cursor });
  check(Array.isArray(r?.skills));
  const skills = r.skills.filter((s) => s?.resources !== "dynamic");
  const seen = new Set();
  for (const s of skills) {
    manifest(s);
    check(!seen.has(s.uri));
    seen.add(s.uri);
  }
  return { ...r, skills };
}
export async function skillRequest(call, method, params = {}) {
  if (method === "skills/list") return page(call, params.cursor);
  const { uri } = params;
  const main = path(uri).at(-1) === "SKILL.md";
  check(method === "resources/read" || (method === "skills/get" && main));
  let entry;
  // Dieselbe authentifizierte Verbindung für Manifest und Inhalt, ohne benutzerübergreifenden Cache.
  if (main) {
    const r = await call("skills/get", { uri });
    check(r?.skill?.uri === uri);
    entry = manifest(r.skill).get(uri);
    if (method === "skills/get") return r;
  } else {
    let cursor;
    const seen = new Set();
    for (let n = 0; n < 16; n++) {
      const r = await page(call, cursor);
      for (const s of r.skills) {
        entry = manifest(s).get(uri);
        if (entry) break;
      }
      if (entry || !r.nextCursor) break;
      check(!seen.has(r.nextCursor));
      seen.add(r.nextCursor);
      cursor = r.nextCursor;
    }
  }
  check(entry);
  const r = await call("resources/read", { uri });
  check(Array.isArray(r?.contents) && r.contents.length === 1);
  const c = r.contents[0];
  check(
    c?.uri === uri &&
      ((typeof c.text === "string" && c.blob === undefined) ||
        (typeof c.blob === "string" && c.text === undefined)),
  );
  const bytes =
    c.text !== undefined ? Buffer.from(c.text) : Buffer.from(c.blob, "base64");
  check(
    c.text !== undefined
      ? bytes.toString() === c.text
      : bytes.toString("base64") === c.blob,
  );
  check(
    bytes.length === entry.size &&
      "sha256:" + createHash("sha256").update(bytes).digest("hex") ===
        entry.digest,
  );
  return r;
}
