import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  existsSync,
  statSync,
  rmSync,
  symlinkSync,
  readdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCipheriv, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
const key = () => randomBytes(32).toString("base64");
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "relay-backup-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  function run(secret, ...args) {
    return spawnSync(process.execPath, ["backup.js", ...args], {
      env: { RELAY_BACKUP_KEY: secret },
      encoding: "utf8",
    });
  }
  return {
    dir,
    run,
    archive: join(dir, "test.relay"),
    out: join(dir, "recovered"),
  };
}
test("Offline-Sicherung schließt fremde Dateien aus, SQLite und JSON bleiben lesbar", (t) => {
  const { dir, archive, out, run } = fixture(t),
    secret = key();
  const files = [
    "admin-audit.json",
    "appearance.json",
    "oauth.sqlite",
    "services.json",
    "skills.json",
    "usage.json",
  ];
  for (const name of files.filter((x) => x.endsWith(".json")))
    writeFileSync(
      join(dir, name),
      JSON.stringify({ name, marker: "Markierung" }),
    );
  writeFileSync(join(dir, ".env"), "Testkonfiguration");
  const db = new DatabaseSync(join(dir, "oauth.sqlite"));
  db.exec("CREATE TABLE state (id INTEGER PRIMARY KEY)");
  db.close();
  assert.equal(run(secret, "backup", dir, archive).status, 0);
  assert.equal(statSync(archive).mode & 0o777, 0o600);
  const bytes = readFileSync(archive);
  assert.ok(!bytes.includes("Markierung") && !bytes.includes("SQLite format"));
  assert.notEqual(run(secret, "backup", dir, archive).status, 0);
  assert.deepEqual(readFileSync(archive), bytes);
  assert.equal(run(secret, "verify", archive).status, 0);
  assert.equal(run(secret, "restore", archive, out).status, 0);
  assert.deepEqual(readdirSync(out).sort(), files);
  for (const name of files)
    assert.deepEqual(
      readFileSync(join(dir, name)),
      readFileSync(join(out, name)),
    );
  assert.notEqual(run(secret, "restore", archive, out).status, 0);
});
test("Kein Ziel bei Manipulation, falschem Schlüssel oder abgeschnittenem Archiv", (t) => {
  const { dir, archive, out, run } = fixture(t),
    secret = key();
  writeFileSync(join(dir, "services.json"), "[]");
  assert.notEqual(run("", "backup", dir, archive).status, 0);
  assert.equal(run(secret, "backup", dir, archive).status, 0);
  assert.notEqual(run(key(), "restore", archive, out).status, 0);
  const bytes = readFileSync(archive);
  bytes[bytes.length - 1] ^= 1;
  for (const invalid of [bytes, bytes.subarray(0, 20)]) {
    writeFileSync(archive, invalid);
    assert.notEqual(run(secret, "restore", archive, out).status, 0);
    assert.equal(existsSync(out), false);
  }
});
test("Keine leeren Sicherungen, SQLite-Nebendateien oder symbolischen Verweise", (t) => {
  const { dir, archive, run } = fixture(t),
    secret = key();
  assert.notEqual(run(secret, "backup", dir, archive).status, 0);
  writeFileSync(join(dir, "usage.json"), "{}");
  const wal = join(dir, "oauth.sqlite-wal");
  writeFileSync(wal, "");
  assert.notEqual(run(secret, "backup", dir, archive).status, 0);
  rmSync(wal);
  symlinkSync(join(dir, "usage.json"), join(dir, "appearance.json"));
  assert.notEqual(run(secret, "backup", dir, archive).status, 0);
  assert.equal(existsSync(archive), false);
});
test("Nur erlaubte Dateinamen, auch mit gültigem Archivschlüssel", (t) => {
  const { dir, archive, out, run } = fixture(t),
    secret = key();
  const magic = Buffer.from("RELAY-BACKUP-1\n"),
    iv = randomBytes(12);
  const cipher = createCipheriv(
    "aes-256-gcm",
    Buffer.from(secret, "base64"),
    iv,
  );
  cipher.setAAD(magic);
  const encrypted = cipher.update(
    JSON.stringify([["../unexpected", 2]]) + "\n{}",
  );
  writeFileSync(
    archive,
    Buffer.concat([magic, iv, encrypted, cipher.final(), cipher.getAuthTag()]),
  );
  assert.notEqual(run(secret, "restore", archive, out).status, 0);
  assert.equal(existsSync(out), false);
  assert.equal(existsSync(join(dir, "unexpected")), false);
});
test("OAuth-Zuordnung bleibt nach Wiederherstellung nur mit passendem Schlüssel und Ursprung lesbar", async (t) => {
  const { openVault } = await import("./vault.js");
  const { dir, archive, out, run } = fixture(t),
    secret = key(),
    stateKey = key(),
    origin = "https://relay.example.com";
  const db = openVault(join(dir, "oauth.sqlite"), stateKey, origin);
  db.set("fixture", "id", { enabled: true });
  db.close();
  assert.equal(run(secret, "backup", dir, archive).status, 0);
  assert.equal(run(secret, "restore", archive, out).status, 0);
  const file = join(out, "oauth.sqlite");
  assert.throws(() => openVault(file, key(), origin));
  assert.throws(() => openVault(file, stateKey, "https://other.example.com"));
  const restored = openVault(file, stateKey, origin);
  assert.deepEqual(restored.get("fixture", "id"), { enabled: true });
  restored.close();
});
test("Wiederhergestellte OAuth-Daten bleiben an Schlüssel und Ursprung gebunden", async (t) => {
  const { openVault } = await import("./vault.js");
  const { dir, archive, out, run } = fixture(t),
    origin = "https://relay.example.com",
    state = key(),
    secret = key();
  const original = openVault(join(dir, "oauth.sqlite"), state, origin);
  original.set("client", "beispiel", { service: "wissen" });
  original.close();
  assert.equal(run(secret, "backup", dir, archive).status, 0);
  assert.equal(run(secret, "restore", archive, out).status, 0);
  const path = join(out, "oauth.sqlite");
  assert.throws(() => openVault(path, key(), origin));
  assert.throws(() => openVault(path, state, "https://andere.example.com"));
  const restored = openVault(path, state, origin);
  try {
    assert.deepEqual(restored.get("client", "beispiel"), { service: "wissen" });
  } finally {
    restored.close();
  }
});
