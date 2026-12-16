// Offline-Werkzeug für den lokalen Datenspeicher. Keine Webroute.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import {
  constants,
  openSync,
  closeSync,
  fstatSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  readdirSync,
  lstatSync,
} from "node:fs";
import { join } from "node:path";
const magic = Buffer.from("RELAY-BACKUP-1\n");
export const allowed = [
  "admin-audit.json",
  "skills.json",
  "services.json",
  "appearance.json",
  "usage.json",
  "oauth.sqlite",
];
export const limit = 128 * 1024 * 1024;
function requireThat(ok) {
  if (!ok) throw Error();
}
export function read(path, max) {
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const info = fstatSync(fd);
    requireThat(
      info.isFile() && info.size > 0 && info.size <= max && info.nlink === 1,
    );
    const bytes = readFileSync(fd);
    requireThat(bytes.length === info.size);
    return bytes;
  } finally {
    closeSync(fd);
  }
}
function check(name, bytes) {
  requireThat(allowed.includes(name) && bytes.length > 0);
  if (name === "oauth.sqlite")
    requireThat(bytes.subarray(0, 16).equals(Buffer.from("SQLite format 3\0")));
  else requireThat(JSON.parse(bytes.toString("utf8")) !== null);
}
function backup(key, dir, target) {
  requireThat(lstatSync(dir).isDirectory());
  const names = readdirSync(dir);
  requireThat(!names.some((n) => n.startsWith("oauth.sqlite-")));
  const files = new Map();
  let remaining = limit;
  for (const name of allowed) {
    if (!names.includes(name)) continue;
    const contents = read(join(dir, name), remaining);
    remaining -= contents.length;
    files.set(name, contents);
  }
  return pack(key, files, target);
}
export function pack(key, files, target) {
  const manifest = [],
    parts = [];
  let size = magic.length + 12 + 16;
  for (const [name, contents] of files) {
    check(name, contents);
    parts.push(contents);
    size += contents.length;
    manifest.push([name, contents.length]);
  }
  requireThat(parts.length > 0);
  const index = Buffer.from(JSON.stringify(manifest) + "\n");
  requireThat(size + index.length <= limit);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(magic);
  const encrypted = [
    magic,
    iv,
    cipher.update(index),
    ...parts.map((b) => cipher.update(b)),
    cipher.final(),
    cipher.getAuthTag(),
  ];
  writeFileSync(target, Buffer.concat(encrypted), {
    mode: 0o600,
    flag: "wx",
    flush: true,
  });
  return manifest.map(([name]) => name);
}
export function unpack(key, source, target) {
  const bytes = read(source, limit);
  requireThat(
    bytes.length > magic.length + 28 &&
      bytes.subarray(0, magic.length).equals(magic),
  );
  const start = magic.length + 12;
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key,
    bytes.subarray(magic.length, start),
  );
  decipher.setAAD(magic);
  decipher.setAuthTag(bytes.subarray(-16));
  // Vor erfolgreicher Tag-Prüfung keinerlei Inhalte interpretieren oder schreiben.
  const plain = Buffer.concat([
    decipher.update(bytes.subarray(start, -16)),
    decipher.final(),
  ]);
  let offset = plain.indexOf(10) + 1;
  requireThat(offset > 1 && offset <= 2048);
  const manifest = JSON.parse(plain.subarray(0, offset).toString("utf8"));
  requireThat(
    Array.isArray(manifest) &&
      manifest.length > 0 &&
      manifest.length <= allowed.length,
  );
  const files = new Map();
  for (const entry of manifest) {
    requireThat(Array.isArray(entry) && entry.length === 2);
    const [name, size] = entry;
    requireThat(
      !files.has(name) &&
        Number.isSafeInteger(size) &&
        size > 0 &&
        size <= plain.length - offset,
    );
    const contents = plain.subarray(offset, offset + size);
    check(name, contents);
    files.set(name, contents);
    offset += size;
  }
  requireThat(offset === plain.length);
  if (target) {
    mkdirSync(target, { mode: 0o700 });
    for (const [name, contents] of files)
      writeFileSync(join(target, name), contents, {
        flag: "wx",
        mode: 0o600,
        flush: true,
      });
  }
  return [...files.keys()];
}
export function backupKey(env) {
  const raw = env.RELAY_BACKUP_KEY;
  const key = Buffer.from(raw || "", "base64");
  if (!(
    key.length === 32 &&
    key.toString("base64") === raw &&
    ![env.RELAY_STATE_KEY, env.VAULT_KEY].some(
      (value) => value && Buffer.from(value, "base64").equals(key),
    )
  ))
    throw Error(
      "RELAY_BACKUP_KEY muss ein separater Base64-Schlüssel mit 32 Bytes sein",
    );
  return key;
}
if (import.meta.main)
  try {
    const [action, source, target, ...extra] = process.argv.slice(2);
    requireThat(
      source &&
        !extra.length &&
        (action === "verify"
          ? target === undefined
          : (action === "backup" || action === "restore") && target),
    );
    const key = backupKey(process.env);
    const names =
      action === "backup"
        ? backup(key, source, target)
        : unpack(key, source, target);
    console.log("Erfolgreich geprüft – " + names.join(", "));
  } catch {
    console.error(
      "Aktion fehlgeschlagen. Argumente, Schlüssel, Dateiformat, Speicherplatz und neue Zielpfade prüfen. Unvollständige Ausgaben nicht verwenden.",
    );
    process.exitCode = 1;
  }
