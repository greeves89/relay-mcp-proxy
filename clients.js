import { randomUUID } from "node:crypto";

// Nur ein Port darf sich bei lokalem Neuanmelden ändern. Host, Schema und
// Pfad werden unverändert verglichen, ohne Normalisierung fremder Eingaben.
const loopback =
  /^http:\/\/(localhost|127\.0\.0\.1|\[::1\]):([1-9]\d{0,4})(\/(?:callback|mcp\/oauth\/callback|oauth\/callback|auth\/callback|redirect)?)$/;
export function callbackType(uri) {
  if (typeof uri !== "string" || uri.length > 1024 || /[\s\\?#]/.test(uri))
    return null;
  const match = loopback.exec(uri);
  if (match) return Number(match[2]) <= 65535 ? "local" : null;
  try {
    const u = new URL(uri);
    if (
      u.protocol === "https:" &&
      u.href === uri &&
      !u.username &&
      !u.password &&
      u.hostname.includes(".") &&
      u.pathname !== "/" &&
      !u.hostname.endsWith(".localhost")
    )
      return "web";
  } catch {}
  return null;
}
export function matchesCallback(c, uri) {
  if (c.uri === uri) return true;
  if (c.profile !== "local" || callbackType(uri) !== "local") return false;
  const a = loopback.exec(c.uri),
    b = loopback.exec(uri);
  return !!a && a[1] === b[1] && a[3] === b[3];
}

export function clientPolicy(db, now = Date.now) {
  const get = (service, type) => db.get("profile", service + ":" + type);
  const active = (type) => {
    const row = db.get("window", type);
    return row?.until > now() ? row : undefined;
  };
  function describe(service) {
    const result = {};
    for (const type of ["local", "web"]) {
      const current = get(service, type),
        w = active(type);
      result[type] = {
        enabled: !!current,
        uri: current?.uri,
        until: w?.service === service ? w.until : 0,
      };
    }
    return result;
  }
  function update(service, type, action, uri) {
    if (
      !["local", "web"].includes(type) ||
      !["open", "close", "revoke"].includes(action)
    )
      throw Error();
    const key = service + ":" + type;
    return db.transaction(() => {
      const old = get(service, type),
        w = active(type);
      if (action === "open") {
        if (
          type === "web" &&
          (callbackType(uri) !== "web" || (old && old.uri !== uri))
        )
          throw Error();
        if (w && w.service !== service) throw Error();
        db.set(
          "profile",
          key,
          old || { epoch: randomUUID(), uri: type === "web" ? uri : undefined },
        );
        const until = now() + 600000;
        db.set("window", type, { service, until });
      } else {
        if (w?.service === service) db.remove("window", type);
        if (action === "revoke") db.remove("profile", key);
      }
      return describe(service);
    });
  }
  function bind(uri) {
    const profile = callbackType(uri);
    const w = profile && active(profile);
    if (!w) return;
    const row = get(w.service, profile);
    if (!row || (profile === "web" && row.uri !== uri)) return;
    return { profile, service: w.service, epoch: row.epoch, uri };
  }
  function valid(c) {
    const row = get(c.service, c.profile);
    return (
      !!row &&
      row.epoch === c.epoch &&
      callbackType(c.uri) === c.profile &&
      (c.profile === "local" || row.uri === c.uri)
    );
  }
  return { describe, update, bind, valid };
}
