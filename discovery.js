import { endpoint, dispatcher } from "./directory.js";
import { access } from "./services.js";
import { forward } from "./proxy.js";
import { modernUpstream, modernForward } from "./modern-upstream.js";

// Die Listenfilter der beiden MCP-Adapter laufen vor der Ausgabe für jeden
// Werkzeugnamen. Hier wird ausschließlich der Name notiert. Keine Freigabe,
// keine Übernahme von Beschreibungen, Schemas oder Werkzeugantworten.
async function namesOnly(list) {
  const names = new Set();
  const filter = {
    has(name) {
      if (typeof name === "string" && /^[a-zA-Z0-9_.-]{1,128}$/.test(name))
        names.add(name);
      if (names.size > 1000) throw Error("Katalog zu groß");
      return false;
    },
  };
  await list(filter);
  return [...names].sort();
}
function publicTools(url, modern) {
  return namesOnly((filter) =>
    modern
      ? modernForward(
          (method, params) =>
            modernUpstream(url, null, dispatcher, method, params),
          filter,
        )
      : forward(url, null, filter, undefined, "http", dispatcher),
  );
}
export function discovery(app, managed, origin, links) {
  let pending = 0;
  app.post("/portal/services/discover", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const person = req.person;
    if (
      !person?.roles?.includes("Relay.Admin") ||
      req.headers.origin !== origin
    )
      return res.sendStatus(403);
    const body = req.body ?? {};
    const { auth, transport, modern = false, id, revision } = body;
    if (
      transport !== "http" ||
      !["none", "oauth", "bearer"].includes(auth) ||
      typeof modern !== "boolean" ||
      Object.keys(body).some(
        (k) =>
          !["auth", "transport", "modern", "id", "revision", "url"].includes(k),
      )
    )
      return res.sendStatus(400);
    let url;
    try {
      url = new URL(endpoint(body.url, origin));
    } catch {
      return res.sendStatus(400);
    }
    if (pending >= 4) return res.sendStatus(429);
    pending++;
    try {
      if (auth === "none")
        return res.json({ tools: await publicTools(url, modern) });
      // Persönliche Verbindungen bleiben an die unveränderte Dienstdefinition
      // und die aktuelle Portalsitzung gebunden. Der PIN hat keine Identität.
      if (
        person.pinAdmin ||
        !person.id ||
        !id ||
        !revision ||
        !managed.records.has(id)
      )
        return res.sendStatus(422);
      const service = managed.directory.get(id);
      const current = () =>
        managed.directory.get(id) === service &&
        managed.revision(id) === revision;
      if (!current()) return res.sendStatus(409);
      if (
        !service ||
        service.auth !== auth ||
        service.transport !== transport ||
        service.modern !== modern ||
        service.displayUrl !== url.href ||
        !service.allow(person.roles).size
      )
        return res.sendStatus(422);
      let token;
      try {
        token = await access(service, links, person.id);
      } catch {
        return res.sendStatus(422);
      }
      if (!current()) return res.sendStatus(409);
      if (!token) return res.sendStatus(422);
      const tools = await namesOnly((filter) => service.relay(token, filter));
      if (!current()) return res.sendStatus(409);
      return res.json({ tools });
    } catch {
      return res.sendStatus(502);
    } finally {
      pending--;
    }
  });
}
