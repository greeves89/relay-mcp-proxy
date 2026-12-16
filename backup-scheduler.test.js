import test from "node:test";
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { startBackups, onlineBackup } from "./backup-scheduler.js";
import { unpack } from "./backup.js";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "relay-online-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, "data"),
    target = join(root, "backups");
  for (const dir of [data, target]) mkdirSync(dir, { mode: 0o700 });
  const key = randomBytes(32);
  const env = {
    RELAY_BACKUP_KEY: key.toString("base64"),
    RELAY_BACKUP_DIR: target,
  };
  return { data, target, key, env, root };
}

test("Ohne Ziel inaktiv, ungeeignete Ziele und Schlüssel abweisen", async (t) => {
  const { data, target, env, root } = fixture(t);
  const off = startBackups({}, data);
  assert.equal(off.status().enabled, false);
  await off.stop();
  const link = join(root, "alias");
  symlinkSync(target, link);
  const child = join(data, "copy");
  mkdirSync(child, { mode: 0o700 });
  for (const dir of [data, root, child, link, "relative"])
    assert.throws(() => startBackups({ ...env, RELAY_BACKUP_DIR: dir }, data));
  for (const override of [
    { RELAY_BACKUP_KEY: "" },
    { RELAY_STATE_KEY: env.RELAY_BACKUP_KEY },
    { RELAY_BACKUP_INTERVAL_MINUTES: "0" },
    { RELAY_BACKUP_INTERVAL_MINUTES: "1.2" },
  ])
    assert.throws(() => startBackups({ ...env, ...override }, data));
  chmodSync(target, 0o755);
  assert.throws(() => startBackups(env, data));
});

test("Online-Archiv enthält bestätigte SQLite-Daten aus WAL und JSON, keine laufende Transaktion", async (t) => {
  const { data, target, env, key, root } = fixture(t);
  const db = new DatabaseSync(join(data, "oauth.sqlite"));
  t.after(() => db.close());
  db.exec(
    "PRAGMA journal_mode=WAL;CREATE TABLE items (id INTEGER PRIMARY KEY);INSERT INTO items VALUES(1);BEGIN;INSERT INTO items VALUES(2)",
  );
  writeFileSync(join(data, "admin-audit.json"), '["Testereignis"]');
  writeFileSync(join(data, "skills.json"), "[]");
  writeFileSync(join(data, "private.json"), "{}");
  const task = startBackups(env, data);
  assert.equal(task.status().running, true);
  await task.stop();
  const status = task.status();
  assert.ok(status.lastSuccess > 0);
  assert.equal(status.lastFailure, null);
  assert.equal(status.nextRun, null);
  assert.equal(status.running, false);
  assert.equal(JSON.stringify(status).includes(env.RELAY_BACKUP_KEY), false);
  assert.equal(JSON.stringify(status).includes(target), false);
  const names = readdirSync(target);
  assert.equal(names.length, 1);
  assert.ok(names[0].endsWith(".relay"));
  const file = join(target, names[0]);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(readFileSync(file).includes("Testereignis"), false);
  const out = join(root, "restore");
  assert.deepEqual(unpack(key, file, out).sort(), [
    "admin-audit.json",
    "oauth.sqlite",
    "skills.json",
  ]);
  const restored = new DatabaseSync(join(out, "oauth.sqlite"), {
    readOnly: true,
  });
  try {
    assert.deepEqual(
      restored
        .prepare("SELECT id FROM items")
        .all()
        .map((row) => row.id),
      [1],
    );
  } finally {
    restored.close();
  }
  db.exec("COMMIT");
  assert.equal(db.prepare("SELECT count(*) AS n FROM items").get().n, 2);
  assert.deepEqual(
    readdirSync(data).filter((name) => name.startsWith(".relay-")),
    [],
  );
});

test("JSON-Austausch während SQLite-Kopie verwirft den Lauf", async (t) => {
  const { data, target, key } = fixture(t);
  const db = new DatabaseSync(join(data, "oauth.sqlite"));
  db.exec("CREATE TABLE state (id INTEGER)");
  db.close();
  const json = join(data, "usage.json");
  writeFileSync(json, "{}");
  const pending = onlineBackup(key, data, target);
  writeFileSync(json + ".new", '{"version":1}');
  renameSync(json + ".new", json);
  await assert.rejects(pending);
  assert.deepEqual(readdirSync(target), []);
  assert.equal(existsSync(json), true);
});

test("Fehlerstatus und JSON-Sicherung ohne SQLite, ältere Archive bleiben erhalten", async (t) => {
  const { data, target, key, env } = fixture(t);
  writeFileSync(join(data, "services.json"), "[]");
  await onlineBackup(key, data, target);
  await onlineBackup(key, data, target);
  const before = readdirSync(target);
  assert.equal(before.length, 2);
  symlinkSync(join(data, "services.json"), join(data, "usage.json"));
  const task = startBackups(env, data);
  await task.stop();
  assert.equal(task.status().lastSuccess, null);
  assert.ok(task.status().lastFailure > 0);
  assert.deepEqual(readdirSync(target), before);
});

test("Neuer Versuch nach Fehler und kein weiterer Lauf nach Stop", async (t) => {
  const { data, env, target } = fixture(t);
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
  const task = startBackups(env, data);
  t.after(() => task.stop());
  const untilIdle = async () => {
    const end = performance.now() + 5000;
    while (task.status().running) {
      assert.ok(performance.now() < end);
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  await untilIdle();
  assert.equal(task.status().lastFailure, 1000);
  assert.equal(task.status().nextRun, 301000);
  writeFileSync(join(data, "services.json"), "[]");
  t.mock.timers.tick(300000);
  assert.ok(task.status().running);
  await untilIdle();
  assert.equal(task.status().lastSuccess, 301000);
  assert.equal(task.status().nextRun, 301000 + 86400000);
  await task.stop();
  t.mock.timers.tick(86400001);
  assert.equal(task.status().running, false);
  assert.equal(readdirSync(target).length, 1);
});
