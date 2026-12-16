import test from "node:test";
import assert from "node:assert/strict";
import { registry } from "./services.js";
import { application } from "./app.js";
import { once } from "node:events";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
const spec = (id, role) => ({
  id,
  label: id,
  url: "https://" + id + ".example.com/mcp",
  auth: "none",
  grants: { [role]: ["lookup"] },
});
test("Katalog akzeptiert nur explizite Dienste und Rollen", () => {
  const a = spec("docs", "Docs.Read");
  for (const bad of [
    { url: "http://example.com" },
    { id: "../x" },
    { id: "atlassian" },
    { auth: "unknown" },
    { grants: {} },
  ])
    assert.throws(() => registry([{ ...a, ...bad }]));
  assert.throws(() => registry([a, a]));
});
test("Zwei Dienste mit gleichem Werkzeug, unterschiedliche Rollen und Konten", async (t) => {
  const seen = [];
  const services = registry([
    spec("docs", "Docs.Read"),
    spec("support", "Support.Read"),
  ]);
  for (const s of services.values())
    s.relay = async (token, allowed, p) => {
      seen.push(s.id);
      return p
        ? { content: [{ type: "text", text: s.id }] }
        : { tools: [{ name: "lookup", inputSchema: { type: "object" } }] };
    };
  const app = application({
    origin: "https://example.com",
    issuer: "https://example.com",
    services,
    entra: { id: "test", path: "/identity/callback" },
    verify: async (id) => ({
      id,
      roles: id === "a" ? ["Docs.Read"] : ["Support.Read"],
    }),
    links: {},
    audit: () => {},
  });
  const listener = app.listen(0, "127.0.0.1");
  await once(listener, "listening");
  t.after(() => listener.close());
  const root = "http://127.0.0.1:" + listener.address().port;
  for (const [id, name, other] of [
    ["a", "docs", "support"],
    ["b", "support", "docs"],
  ]) {
    const headers = { Authorization: "Bearer " + id };
    assert.equal(
      (await fetch(root + "/mcp/" + other, { method: "POST", headers })).status,
      403,
    );
    const c = new Client({ name: "test", version: "1" });
    await c.connect(
      new StreamableHTTPClientTransport(new URL(root + "/mcp/" + name), {
        requestInit: { headers },
      }),
    );
    assert.equal((await c.listTools()).tools[0].name, "lookup");
    assert.equal(
      (await c.callTool({ name: "lookup", arguments: {} })).content[0].text,
      name,
    );
    await assert.rejects(c.callTool({ name: "write", arguments: {} }));
    await c.close();
  }
  assert.deepEqual(seen, ["docs", "docs", "support", "support"]);
});
