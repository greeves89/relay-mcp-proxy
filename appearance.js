import { parse } from "parse5";
import postcss from "postcss";
import { get } from "node:https";
import { resolve4 } from "node:dns/promises";
import ipaddr from "ipaddr.js";
import express from "express";
import { rateLimit } from "express-rate-limit";

export const defaults = { accent: "#bec323", font: "Torus-Regular" };
const fontName = /^[\p{L}\d][\p{L}\d ._-]{0,62}$/u;
export function validate({ accent, font }) {
  if (
    typeof accent !== "string" ||
    !/^#[0-9a-f]{6}$/i.test(accent) ||
    typeof font !== "string" ||
    !fontName.test(font)
  )
    throw Error("Ungültiges Design");
  return { accent: accent.toLowerCase(), font };
}
function htmlParts(html) {
  const out = { colors: [], inline: [], links: [] },
    nodes = [parse(html)];
  while (nodes.length) {
    const n = nodes.pop(),
      attrs = Object.fromEntries((n.attrs || []).map((a) => [a.name, a.value]));
    if (n.tagName === "meta" && attrs.name === "theme-color" && attrs.content)
      out.colors.push(attrs.content);
    if (n.tagName === "style")
      out.inline.push(n.childNodes.map((n) => n.value).join(""));
    if (
      n.tagName === "link" &&
      attrs.rel?.toLowerCase().split(/\s+/).includes("stylesheet") &&
      attrs.href
    )
      out.links.push(attrs.href);
    for (const child of n.childNodes || []) nodes.push(child);
  }
  return out;
}
function color(s) {
  if (/^#[\da-f]{3}$/i.test(s))
    return (
      "#" +
      s
        .slice(1)
        .split("")
        .map((c) => c + c)
        .join("")
    );
  if (/^#[\da-f]{6}$/i.test(s)) return s.toLowerCase();
  const rgb = s.match(/^rgba?\(\s*(\d{1,3})[ ,]+(\d{1,3})[ ,]+(\d{1,3})/i);
  if (rgb && rgb.slice(1).every((n) => Number(n) < 256))
    return (
      "#" +
      rgb
        .slice(1)
        .map((n) => Number(n).toString(16).padStart(2, "0"))
        .join("")
    );
}
export function extract(html, css) {
  const { colors, inline } = htmlParts(html);
  const palette = new Map(),
    fonts = new Map();
  function add(m, k, n) {
    if (k) m.set(k, (m.get(k) || 0) + n);
  }
  for (const sheet of [...inline, ...css]) {
    try {
      postcss.parse(sheet).walkDecls((d) => {
        if (d.prop === "font-family" && d.parent.name !== "font-face") {
          const name = d.value
            .split(",")[0]
            .trim()
            .replace(/^["']|["']$/g, "");
          if (
            fontName.test(name) &&
            !/icon|awesome|symbol|^monospace$|^sans-serif$|^inherit$|^serif$|^system-ui$/i.test(
              name,
            )
          )
            add(fonts, name, /\b(body|html)\b/.test(d.parent.selector) ? 5 : 1);
        }
        if (!/color|background|border|fill|^--/.test(d.prop)) return;
        for (const m of d.value.matchAll(
          /#[a-f0-9]{3,8}\b|rgba?\([^)]{1,55}\)/gi,
        )) {
          const c = color(m[0]);
          if (!c) continue;
          const v = c
            .slice(1)
            .match(/../g)
            .map((x) => parseInt(x, 16));
          if (Math.max(...v) - Math.min(...v) > 38)
            add(palette, c, /primary|brand|accent/i.test(d.prop) ? 10 : 1);
        }
      });
    } catch {
      continue;
    }
  }
  const best = (m) => [...m].sort((a, b) => b[1] - a[1]).map((e) => e[0]);
  const choices = [
    ...new Set([...colors.map(color).filter(Boolean), ...best(palette)]),
  ].slice(0, 6);
  const families = best(fonts).slice(0, 5);
  return {
    accent: choices[0] || defaults.accent,
    font: families[0] || defaults.font,
    choices,
    families,
  };
}

export const publicAddress = (ip) =>
  ipaddr.isValid(ip) &&
  ipaddr.parse(ip).kind() === "ipv4" &&
  ipaddr.parse(ip).range() === "unicast";
async function download(url, kind, signal, remaining = 3, origin) {
  if (
    (origin && url.origin !== origin) ||
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    !url.hostname.includes(".") ||
    url.hostname.endsWith(".local") ||
    ipaddr.isValid(url.hostname)
  )
    throw Error();
  const ips = await resolve4(url.hostname);
  if (!ips.length || !ips.every(publicAddress)) throw Error();
  // Die Verbindung nutzt genau die geprüfte Adresse. TLS prüft weiterhin den Hostnamen.
  const r = await new Promise((ok, fail) => {
    get(
      url,
      {
        signal,
        agent: false,
        family: 4,
        lookup: (_host, _opts, cb) => cb(null, ips[0], 4),
        headers: { Accept: kind, "User-Agent": "Relay-Design/1.0" },
      },
      ok,
    ).on("error", fail);
  });
  if (
    r.statusCode >= 300 &&
    r.statusCode < 400 &&
    remaining &&
    r.headers.location
  ) {
    r.destroy();
    return download(
      new URL(r.headers.location, url),
      kind,
      signal,
      remaining - 1,
      origin,
    );
  }
  if (
    r.statusCode !== 200 ||
    r.headers["content-type"]?.split(";")[0].trim() !== kind
  ) {
    r.destroy();
    throw Error();
  }
  const bytes = [];
  let total = 0;
  for await (const part of r) {
    total += part.length;
    if (total > 1200000) throw Error();
    bytes.push(part);
  }
  return { url, body: Buffer.concat(bytes).toString() };
}
export async function scan(value) {
  if (typeof value !== "string" || value.length > 1000) throw Error();
  const signal = AbortSignal.timeout(12000);
  const page = await download(
    new URL(value.includes("://") ? value : "https://" + value),
    "text/html",
    signal,
  );
  const links = htmlParts(page.body)
    .links.filter((link) => link.length < 1500)
    .slice(0, 5);
  const css = await Promise.all(
    links.map(async (link) => {
      try {
        const u = new URL(link, page.url);
        if (u.origin !== page.url.origin) return "";
        return (await download(u, "text/css", signal, 3, page.url.origin)).body;
      } catch {
        return "";
      }
    }),
  );
  const result = extract(page.body, css);
  if (!result.choices.length && !result.families.length) throw Error();
  return result;
}
export async function themeStore(db) {
  await db.query(
    "CREATE TABLE IF NOT EXISTS relay_settings (name text PRIMARY KEY, value jsonb NOT NULL)",
  );
  return {
    async read() {
      const data = await db.query(
        "SELECT value FROM relay_settings WHERE name=$1",
        ["appearance"],
      );
      return data.rows[0]?.value || defaults;
    },
    async save(value) {
      await db.query(
        "INSERT INTO relay_settings(name,value) VALUES ($1,$2) ON CONFLICT(name) DO UPDATE SET value=EXCLUDED.value",
        ["appearance", JSON.stringify(value)],
      );
    },
  };
}
export function appearance(app, settings) {
  let current = defaults;
  app.get("/theme", async (_req, res) =>
    res.json(validate(settings ? await settings.read() : current)),
  );
  app.use(
    "/portal/design",
    (req, res, next) =>
      req.person.roles.includes("Relay.Admin") ? next() : res.sendStatus(403),
    express.json({ limit: "4kb" }),
  );
  app.post(
    "/portal/design/scan",
    rateLimit({ limit: 8, windowMs: 60000 }),
    async (req, res) => {
      try {
        res.json(await scan(req.body.url));
      } catch {
        res.status(422).json({
          error:
            "Keine Gestaltung erkannt. Öffentliche HTTPS-Website prüfen oder Werte manuell setzen.",
        });
      }
    },
  );
  app.post("/portal/design/save", async (req, res) => {
    let value;
    try {
      value = req.body.reset === true ? defaults : validate(req.body);
    } catch {
      return res.sendStatus(400);
    }
    if (settings) await settings.save(value);
    else current = value;
    res.json(value);
  });
}
