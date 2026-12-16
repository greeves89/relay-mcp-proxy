import { Worker, workerData, isMainThread } from "node:worker_threads";
import { backup, DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import {
  lstatSync,
  realpathSync,
  mkdtempSync,
  linkSync,
  unlinkSync,
  rmdirSync,
} from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { allowed, limit, read, pack, unpack, backupKey } from "./backup.js";

function directories(data, target) {
  if (!isAbsolute(target) || !lstatSync(data).isDirectory())
    throw Error("Absolute und getrennte Backup-Pfade erforderlich");
  const info = lstatSync(target);
  const source = lstatSync(data);
  if (source.dev === info.dev && source.ino === info.ino)
    throw Error("Das Backup-Ziel ist das Datenverzeichnis");
  if (
    !info.isDirectory() ||
    (info.mode & 0o777) !== 0o700 ||
    info.uid !== process.getuid()
  )
    throw Error(
      "Eigenes privates Backup-Verzeichnis mit Modus 0700 erforderlich",
    );
  const a = realpathSync(data),
    b = realpathSync(target);
  const outside = (path) => path === ".." || path.startsWith(".." + sep);
  if (!outside(relative(a, b)) || !outside(relative(b, a)))
    throw Error("Backup-Verzeichnis muss außerhalb der Daten liegen");
  return { data: a, target: b };
}

// Relay tauscht JSON-Dateien atomar aus. Auch bei gleichem Inhalt muss
// jeder Wechsel während der SQLite-Kopie erkennbar sein.
function stamp(path, sqlite = false) {
  const f = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!f) return null;
  if (!f.isFile() || f.nlink !== 1n || f.size > limit)
    throw Error("Ungeeignete Quelldatei");
  return (
    sqlite ? [f.dev, f.ino] : [f.dev, f.ino, f.ctimeNs, f.mtimeNs, f.size]
  ).join("/");
}

function cleanup(path, dir = false) {
  try {
    if (dir) rmdirSync(path);
    else unlinkSync(path);
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
}

export async function onlineBackup(key, dataDir, backupDir) {
  const { data, target } = directories(dataDir, backupDir);
  const dbPath = join(data, "oauth.sqlite");
  const stamps = () =>
    allowed.map((n) => stamp(join(data, n), n === "oauth.sqlite"));
  const before = stamps();
  const files = new Map();
  let left = limit;
  const temp = mkdtempSync(join(data, ".relay-snapshot-"));
  const snapshot = join(temp, "oauth.sqlite");
  const name = "relay-" + Date.now() + "-" + randomUUID() + ".relay";
  let output;
  try {
    for (const [i, n] of allowed.entries()) {
      if (!before[i] || n === "oauth.sqlite") continue;
      const bytes = read(join(data, n), left);
      files.set(n, bytes);
      left -= bytes.length;
    }
    if (before[allowed.indexOf("oauth.sqlite")]) {
      const db = new DatabaseSync(dbPath, { readOnly: true });
      try {
        await backup(db, snapshot);
      } finally {
        db.close();
      }
      files.set("oauth.sqlite", read(snapshot, left));
    }
    if (stamps().some((s, i) => s !== before[i]))
      throw Error("Datenstand hat sich geändert");
    output = mkdtempSync(join(target, ".relay-archive-"));
    const pending = join(output, "pending");
    pack(key, files, pending);
    files.clear();
    unpack(key, pending);
    // Ein erst nach erfolgreicher Prüfung sichtbarer Name, ohne Überschreiben.
    linkSync(pending, join(target, name));
  } finally {
    if (output) {
      cleanup(join(output, "pending"));
      cleanup(output, true);
    }
    for (const suffix of ["-wal", "-shm", "-journal", ""])
      cleanup(snapshot + suffix);
    cleanup(temp, true);
  }
}

if (!isMainThread && workerData?.job === "relay-backup") {
  const { key, data, target } = workerData;
  await onlineBackup(Buffer.from(key), data, target);
}

function runWorker(config) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { job: "relay-backup", ...config },
      env: {},
      execArgv: [],
    });
    let failed = false;
    worker.on("error", () => {
      failed = true;
    });
    worker.once("exit", (code) =>
      !failed && code === 0 ? resolve() : reject(Error()),
    );
  });
}

export function startBackups(env, dataDir) {
  const enabled = !!env.RELAY_BACKUP_DIR;
  const state = {
    enabled,
    running: false,
    intervalMinutes: null,
    lastSuccess: null,
    lastFailure: null,
    nextRun: null,
  };
  let timer,
    active,
    stopped = false;
  const api = {
    status: () => ({ ...state }),
    async stop() {
      stopped = true;
      clearTimeout(timer);
      state.nextRun = null;
      await active;
    },
  };
  if (!enabled) return api;
  const value = env.RELAY_BACKUP_INTERVAL_MINUTES || "1440";
  if (!/^[1-9]\d{0,4}$/.test(value) || Number(value) > 10080)
    throw Error("Backup-Intervall muss 1 bis 10080 Minuten betragen");
  state.intervalMinutes = Number(value);
  const config = {
    key: backupKey(env),
    ...directories(dataDir, env.RELAY_BACKUP_DIR),
  };
  function start() {
    state.running = true;
    state.nextRun = null;
    active = runWorker(config)
      .then(
        () => {
          state.lastSuccess = Date.now();
        },
        () => {
          state.lastFailure = Date.now();
        },
      )
      .finally(() => {
        state.running = false;
        if (stopped) return;
        const failed =
          state.lastFailure !== null &&
          state.lastFailure >= (state.lastSuccess ?? 0);
        const delay =
          (failed
            ? Math.min(5, state.intervalMinutes)
            : state.intervalMinutes) * 60000;
        state.nextRun = Date.now() + delay;
        timer = setTimeout(start, delay);
        timer.unref();
      });
  }
  start();
  return api;
}
