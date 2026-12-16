import { readFileSync } from "node:fs";
import { rename, writeFile, unlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";

const day = 86400000;
const stamp = (ms) => new Date(ms).toISOString().slice(0, 10);
const key = (r) => JSON.stringify([r.date, r.service, r.kind, r.tool]);

// Nur aggregierte Zähler je UTC-Kalendertag, ohne Aufrufparameter oder Identitäten.
export function usageStats(file, clock = Date.now) {
  const buckets = new Map();
  let today,
    dirty = false,
    failed = false,
    writing;
  function add(row) {
    const { date, service, tool, kind, count, errors, denied, ms } = row;
    if (
      !/^\d{4}-\d\d-\d\d$/.test(date) ||
      typeof service !== "string" ||
      typeof tool !== "string" ||
      !["session", "call", "list"].includes(kind) ||
      ![count, errors, denied, ms].every(
        (n) => Number.isSafeInteger(n) && n >= 0,
      ) ||
      errors + denied > count
    )
      throw Error("Ungültige Nutzungsstatistik");
    buckets.set(key(row), {
      date,
      service,
      kind,
      tool,
      count,
      errors,
      denied,
      ms,
    });
  }
  if (file)
    try {
      const data = JSON.parse(readFileSync(file, "utf8"));
      if (data.version !== 1 || !Array.isArray(data.rows))
        throw Error("Format der Nutzungsstatistik nicht unterstützt");
      for (const row of data.rows) add(row);
    } catch (e) {
      if (e.code !== "ENOENT")
        throw Error("Nutzungsstatistik konnte nicht geladen werden");
    }
  // Gleichzeitige Aufrufe teilen einen Schreibvorgang. Letzter gültiger Stand bleibt bei Fehlern erhalten.
  function flush() {
    if (!file) return Promise.resolve();
    if (writing) return writing;
    if (!dirty) return Promise.resolve();
    writing = (async () => {
      while (dirty) {
        dirty = false;
        const temp = file + "." + randomUUID();
        try {
          await writeFile(
            temp,
            JSON.stringify({ version: 1, rows: [...buckets.values()] }),
            { mode: 0o600, flag: "wx", flush: true },
          );
          await rename(temp, file);
          failed = false;
        } catch {
          await unlink(temp).catch(() => {});
          if (!failed)
            console.error("Nutzungsstatistik konnte nicht gespeichert werden");
          failed = true;
          dirty = true;
          break;
        }
      }
    })().finally(() => {
      writing = undefined;
    });
    return writing;
  }
  function prune() {
    const now = clock();
    if (today !== stamp(now)) {
      today = stamp(now);
      const from = stamp(now - 29 * day);
      for (const [k, row] of buckets)
        if (row.date < from || row.date > today) {
          buckets.delete(k);
          dirty = true;
        }
    }
    if (dirty) void flush();
  }
  prune();
  function record(service, tool, result, ms, kind) {
    prune();
    if (kind !== "session" && kind !== "list") kind = "call";
    const row = {
      date: today,
      service,
      kind,
      tool: kind === "call" && result !== "abgelehnt" ? tool : "",
      count: 0,
      errors: 0,
      denied: 0,
      ms: 0,
    };
    const k = key(row),
      sum = buckets.get(k) || row;
    sum.count++;
    if (result === "abgelehnt") sum.denied++;
    else if (result !== "ok") sum.errors++;
    sum.ms += Number.isSafeInteger(ms) ? Math.max(ms, 0) : 0;
    buckets.set(k, sum);
    dirty = !!file;
    void flush();
  }
  function snapshot() {
    prune();
    return {
      today,
      persistent: !!file,
      failed,
      rows: [...buckets.values()].map((row) => ({ ...row })),
    };
  }
  return { record, snapshot, flush, prune };
}
