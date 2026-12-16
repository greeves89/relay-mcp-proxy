import { createMcpHandler, Server } from "@modelcontextprotocol/server";
import { z } from "zod";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { skillRequest } from "./skills.js";
const extension = "io.modelcontextprotocol/skills";
const text = readFileSync(new URL("./jira-skill.md", import.meta.url), "utf8");
const uri = "skill://relay/jira-lesen/SKILL.md";
const skill = {
  uri,
  frontmatter: {
    name: "jira-lesen",
    description: text.match(/^description: (.+)$/m)[1],
  },
  resources: [
    {
      uri,
      size: Buffer.byteLength(text),
      digest: "sha256:" + createHash("sha256").update(text).digest("hex"),
    },
  ],
};
// Eigene Anleitungen bleiben je Dienst getrennt und dürfen nicht vom Anbieter überschrieben werden.
function catalog(d, allowed, own, remote) {
  const files = new Map();
  if (d.id === "atlassian" && allowed.has("getJiraIssue"))
    files.set(uri, { skill, text });
  const prefix = "skill://relay-local/" + d.id + "/";
  for (const { name, description, body } of own) {
    const uri = prefix + name + "/SKILL.md";
    const text = [
      "---",
      "name: " + JSON.stringify(name),
      "description: " + JSON.stringify(description),
      "---",
      "",
      body,
      "",
    ].join("\n");
    const digest = "sha256:" + createHash("sha256").update(text).digest("hex");
    files.set(uri, {
      text,
      skill: {
        uri,
        frontmatter: { name, description },
        resources: [{ uri, digest, size: Buffer.byteLength(text) }],
      },
    });
  }
  if (!files.size) return remote;
  return async (method, p) => {
    if (method === "skills/list") {
      const page = remote ? await remote(method, p) : { skills: [] };
      const entries = page.skills.filter(
        (x) => !x.uri.startsWith(prefix) && !files.has(x.uri),
      );
      return {
        ...page,
        skills: p.cursor
          ? entries
          : [...[...files.values()].map((f) => f.skill), ...entries],
      };
    }
    const f = files.get(p.uri);
    if (!f && remote && !p.uri.startsWith(prefix)) return remote(method, p);
    if (!f) throw Error("Unbekannte Datei");
    if (method === "skills/get") return { skill: f.skill };
    if (method === "resources/read")
      return {
        contents: [{ uri: p.uri, text: f.text, mimeType: "text/markdown" }],
      };
    throw Error("Unbekannte Methode");
  };
}
export function modernRequest(req) {
  return (
    req.headers["mcp-protocol-version"] === "2026-07-28" ||
    req.body?.params?._meta?.["io.modelcontextprotocol/protocolVersion"] ===
      "2026-07-28" ||
    req.body?.method === "server/discover"
  );
}
export async function modernResponse(req, res, origin, run, token, own = []) {
  const d = req.service;
  let call;
  if (d.skills && d.modern && !req.body?.method?.startsWith?.("tools/")) {
    const upstream = async (method, params) =>
      d.modernCall(await token(), method, params);
    const { capabilities: c } = await upstream("server/discover", {});
    if (c?.resources && c.extensions?.[extension]) call = upstream;
  }
  call = catalog(d, req.allowed, own, call);
  const handler = createMcpHandler(() => {
    const server = new Server(
      { name: "Relay", version: "0.7.0" },
      {
        capabilities: {
          tools: {},
          ...(call ? { resources: {}, extensions: { [extension]: {} } } : {}),
        },
      },
    );
    server.setRequestHandler("tools/list", async () => run());
    server.setRequestHandler("tools/call", async ({ params }) =>
      run({ name: params.name, arguments: params.arguments ?? {} }),
    );
    if (call) {
      const checked = async (method, p) => {
        try {
          const r = await skillRequest(call, method, p);
          return {
            resultType: "complete",
            ttlMs: 0,
            cacheScope: "private",
            ...(method === "skills/list"
              ? {
                  skills: r.skills,
                  ...(r.nextCursor ? { nextCursor: r.nextCursor } : {}),
                }
              : method === "skills/get"
                ? { skill: r.skill }
                : { contents: r.contents }),
          };
        } catch {
          throw Error("Skill nicht verfügbar");
        }
      };
      for (const method of ["skills/list", "skills/get"])
        server.setRequestHandler(
          method,
          { params: z.object({}).passthrough(), result: z.any() },
          (p) => checked(method, p),
        );
      server.setRequestHandler("resources/list", async () => ({
        resources: [],
      }));
      server.setRequestHandler("resources/templates/list", async () => ({
        resourceTemplates: [],
      }));
      server.setRequestHandler("resources/read", async ({ params }) =>
        checked("resources/read", params),
      );
    }
    return server;
  });
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers))
    if (k.startsWith("mcp-") || ["accept", "content-type"].includes(k))
      headers.set(k, v);
  const response = await handler.fetch(
    new Request(origin + req.path, {
      method: "POST",
      headers,
      body: JSON.stringify(req.body),
    }),
  );
  for (const [k, v] of response.headers)
    if (k.startsWith("mcp-") || k === "content-type") res.set(k, v);
  res.status(response.status).end(Buffer.from(await response.arrayBuffer()));
}
