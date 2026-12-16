import { DatabaseSync } from "node:sqlite";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { chmodSync } from "node:fs";

// Eine Instanz pro Datei. Nur die Hashwerte zufälliger Kennungen dienen als Indizes.
export function openVault(path, keyText, origin) {
  const key =
    path === ":memory:"
      ? randomBytes(32)
      : Buffer.from(keyText || "", "base64");
  if (key.length !== 32)
    throw Error("RELAY_STATE_KEY muss genau 32 Bytes in Base64 enthalten");
  const db = new DatabaseSync(path);
  if (path !== ":memory:") chmodSync(path, 0o600);
  db.exec(
    "PRAGMA secure_delete=ON;PRAGMA synchronous=FULL;CREATE TABLE IF NOT EXISTS records(kind TEXT,k TEXT,until INTEGER,data BLOB NOT NULL,PRIMARY KEY(kind,k))",
  );
  const find = db.prepare(
    "SELECT until,data FROM records WHERE kind=? AND k=?",
  );
  const put = db.prepare(
    "INSERT OR REPLACE INTO records(kind,k,until,data) VALUES(?,?,?,?)",
  );
  const remove = db.prepare("DELETE FROM records WHERE kind=? AND k=?");
  const prune = db.prepare("DELETE FROM records WHERE until<=?");
  const total = db.prepare("SELECT COUNT(*) AS n FROM records WHERE kind=?");
  const keys = db.prepare(
    "SELECT k,until FROM records WHERE kind=? AND until>?",
  );
  function entries(kind) {
    return keys.all(kind, Date.now()).flatMap(({ k, until }) => {
      const value = get(kind, k);
      return value ? [{ k, until, value }] : [];
    });
  }
  function get(kind, k) {
    if (typeof k !== "string") return;
    const row = find.get(kind, k);
    if (!row || row.until <= Date.now()) return;
    const b = Buffer.from(row.data);
    const c = createDecipheriv("aes-256-gcm", key, b.subarray(0, 12));
    c.setAAD(Buffer.from(JSON.stringify([origin, kind, k, row.until])));
    c.setAuthTag(b.subarray(12, 28));
    return JSON.parse(
      Buffer.concat([c.update(b.subarray(28)), c.final()]).toString(),
    );
  }
  function set(kind, k, value, until = Number.MAX_SAFE_INTEGER) {
    const iv = randomBytes(12),
      c = createCipheriv("aes-256-gcm", key, iv);
    c.setAAD(Buffer.from(JSON.stringify([origin, kind, k, until])));
    const body = Buffer.concat([c.update(JSON.stringify(value)), c.final()]);
    put.run(kind, k, until, Buffer.concat([iv, c.getAuthTag(), body]));
  }
  function transaction(fn) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const r = fn();
      db.exec("COMMIT");
      return r;
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }
  try {
    if (!get("meta", "check")) {
      if (db.prepare("SELECT count(*) AS n FROM records").get().n)
        throw Error();
      set("meta", "check", { version: 1 });
    }
  } catch {
    db.close();
    throw Error("OAuth-Speicher passt nicht zu Ursprung und Schlüssel");
  }
  return {
    get,
    set,
    entries,
    transaction,
    remove: (kind, k) => remove.run(kind, k),
    clean: () => prune.run(Date.now()),
    count: (kind) => total.get(kind).n,
    close: () => db.close(),
  };
}
