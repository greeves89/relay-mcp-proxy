import { randomUUID } from "node:crypto";

// Nur ein Port darf sich bei lokalem Neuanmelden ändern. Host, Schema und
// Pfad werden unverändert verglichen, ohne Normalisierung fremder Eingaben.
const loopback =
  /^http:\/\/(localhost|127\.0\.0\.1|\[::1\]):([1-9]\d{0,4})(\/(?:callback(?:\/[A-Za-z0-9_-]{12})?|mcp\/oauth\/callback|oauth\/callback|auth\/callback|redirect)?)$/;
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

export function clientPolicy(
  db,
  automatic = () => false,
  instance = () => undefined,
) {
  function get(service, type) {
    const row = db.get("profile", service + ":" + type);
    if (row && row.instance === instance(service)) return row;
    if (type === "local" && automatic(service))
      return { epoch: "initial", enabled: true };
  }
  function describe(service) {
    return Object.fromEntries(
      ["local", "web"].map((type) => {
        const row = get(service, type);
        return [
          type,
          { enabled: !!row?.enabled, uri: row?.uri, configured: !!row?.epoch },
        ];
      }),
    );
  }
  function update(service, type, action, uri) {
    if (
      !["local", "web"].includes(type) ||
      !["open", "close", "revoke"].includes(action)
    )
      throw Error();
    return db.transaction(() => {
      const old = get(service, type);
      if (
        action === "open" &&
        type === "web" &&
        (callbackType(uri) !== "web" || (old?.uri && old.uri !== uri))
      )
        throw Error();
      const row =
        action === "revoke"
          ? {}
          : old || {
              epoch: randomUUID(),
              uri: type === "web" ? uri : undefined,
            };
      if (action === "open" && !row.epoch) {
        row.epoch = randomUUID();
        if (type === "web") row.uri = uri;
      }
      db.set("profile", service + ":" + type, {
        ...row,
        enabled: action === "open",
        instance: instance(service),
      });
      return describe(service);
    });
  }
  function bind(service, uri) {
    const profile = callbackType(uri);
    if (!profile) return;
    const row = get(service, profile);
    if (!row?.enabled || (profile === "web" && row.uri !== uri)) return;
    return {
      profile,
      service,
      epoch: row.epoch,
      uri,
      instance: instance(service),
    };
  }
  function valid(c) {
    const row = get(c.service, c.profile);
    return (
      !!row?.epoch &&
      row.epoch === c.epoch &&
      c.instance === instance(c.service) &&
      callbackType(c.uri) === c.profile &&
      (c.profile === "local" || row.uri === c.uri)
    );
  }
  return { describe, update, bind, valid };
}
