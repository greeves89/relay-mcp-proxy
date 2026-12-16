import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { Agent } from "undici";
import { modernUpstream, modernForward } from "./modern-upstream.js";

async function setup(t, respond) {
  const token = randomBytes(32).toString("base64url");
  const calls = [];
  const server = createServer(async (req, res) => {
    const body = [];
    for await (const chunk of req) body.push(chunk);
    const message = JSON.parse(Buffer.concat(body));
    calls.push({
      message,
      authorized: req.headers.authorization === "Bearer " + token,
      method: req.method,
    });
    const result = respond(message, res);
    if (res.writableEnded) return;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = new URL("http://127.0.0.1:" + server.address().port + "/mcp");
  const dispatcher = new Agent();
  t.after(async () => {
    server.close();
    await dispatcher.close();
  });
  return {
    calls,
    run: (method, params) =>
      modernUpstream(url, token, dispatcher, method, params),
  };
}

const uri = "https://docs.example.com/demo/SKILL.md";
const skill = {
  uri,
  frontmatter: { name: "demo", description: "Demo" },
  resources: "dynamic",
};
const tool = { name: "lookup", inputSchema: { type: "object" } };
const discover = {
  supportedVersions: ["2026-07-28"],
  capabilities: {
    tools: {},
    resources: {},
    extensions: { "io.modelcontextprotocol/skills": {} },
  },
};
const wire = (result) => ({
  resultType: "complete",
  ttlMs: 0,
  cacheScope: "private",
  ...result,
});
test("MCP 2026 mit Skills, Ressourcen und Werkzeugen", async (t) => {
  const results = {
    "server/discover": discover,
    "skills/list": { skills: [skill] },
    "skills/get": { skill },
    "resources/read": { contents: [{ uri, text: "Demo" }] },
    "tools/list": { tools: [tool] },
    "tools/call": { content: [{ type: "text", text: "OK" }], isError: false },
  };
  const { calls, run } = await setup(t, ({ method }) => wire(results[method]));
  for (const [method, result] of Object.entries(results)) {
    const actual = await run(method, { uri, name: "lookup" });
    for (const [key, value] of Object.entries(result))
      assert.deepEqual(actual[key], value);
  }
  assert.ok(calls.every((c) => c.authorized && c.method === "POST"));
  assert.equal(
    calls.filter((c) => c.message.method === "tools/call").length,
    1,
  );
});
test("Unklare Schreibantwort wird nicht wiederholt oder an einen anderen Ursprung umgeleitet", async (t) => {
  const { calls, run } = await setup(t, ({ method }, res) => {
    if (method === "server/discover") return wire(discover);
    res.writeHead(307, { location: "http://127.0.0.1:1/other" });
    res.end();
  });
  await assert.rejects(run("tools/call", { name: "save" }));
  assert.deepEqual(
    calls.map((c) => c.message.method),
    ["server/discover", "tools/call"],
  );
});
test("Kein Fallback bei abweichender Protokollversion", async (t) => {
  const { calls, run } = await setup(t, () =>
    wire({ ...discover, supportedVersions: ["2025-11-25"] }),
  );
  await assert.rejects(run("tools/call", { name: "save" }));
  assert.deepEqual(
    calls.map((c) => c.message.method),
    ["server/discover"],
  );
});
test("Gefilterte Seiten, gesperrte Werkzeuge, Fehler und nicht abgeschlossene Antworten", async () => {
  const allowed = new Set(["lookup"]);
  const pages = [];
  const result = await modernForward(async (method, { cursor }) => {
    assert.equal(method, "tools/list");
    pages.push(cursor);
    return wire(
      cursor
        ? { tools: [tool] }
        : { tools: [{ ...tool, name: "save" }], nextCursor: "next" },
    );
  }, allowed);
  assert.deepEqual(pages, [undefined, "next"]);
  assert.deepEqual(result, { tools: [tool] });
  let count = 0;
  const error = { isError: true, content: [{ type: "text", text: "Fehler" }] };
  const call = async (method, params) => {
    count++;
    assert.equal(method, "tools/call");
    assert.equal(params.name, "lookup");
    return wire(error);
  };
  await assert.rejects(modernForward(call, allowed, { name: "save" }));
  assert.equal(count, 0);
  assert.deepEqual(
    await modernForward(call, allowed, { name: "lookup" }),
    error,
  );
  assert.equal(count, 1);
  await assert.rejects(
    modernForward(
      async () => ({ resultType: "input_required", ...error }),
      allowed,
      { name: "lookup" },
    ),
  );
  await assert.rejects(
    modernForward(async () => ({ tools: [], nextCursor: "repeat" }), allowed),
  );
});
test("Unvollständige Antwort auf einen Schreibaufruf wird ohne Wiederholung abgelehnt", async (t) => {
  const { calls, run } = await setup(t, ({ method }) =>
    method === "server/discover"
      ? wire(discover)
      : { content: [{ type: "text", text: "OK" }] },
  );
  await assert.rejects(run("tools/call", { name: "save" }));
  assert.deepEqual(
    calls.map((c) => c.message.method),
    ["server/discover", "tools/call"],
  );
});
