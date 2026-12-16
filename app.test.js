import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { application } from "./app.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { dispatch, forward } from "./proxy.js";

async function fixture(t, relay) {
  const origin = "https://example.com",
    audit = [],
    saved = [];
  const provider = {
    id: "demo",
    authorize: origin + "/authorize",
    scope: "read",
    exchange: async () => ({
      id_token: "a",
      access_token: "demo",
      expires_in: 3600,
    }),
  };
  const app = application({
    origin,
    issuer: origin,
    entra: { ...provider, path: "/identity/callback" },
    rovo: { ...provider, path: "/oauth/callback", resource: origin + "/mcp" },
    verify: async (id) => {
      if (!["a", "b"].includes(id)) throw Error();
      return { id, roles: [id === "a" ? "Jira.Read" : "Confluence.Read"] };
    },
    links: { access: async (id) => id, save: async (id) => saved.push(id) },
    audit: (...args) => audit.push(args),
    relay:
      relay ??
      ((id, allowed, params) =>
        dispatch(
          {
            listTools: async () => ({
              tools: [
                "getJiraIssue",
                "getConfluencePage",
                "createJiraIssue",
              ].map((name) => ({ name, inputSchema: { type: "object" } })),
            }),
            callTool: async () => ({ content: [{ type: "text", text: id }] }),
          },
          allowed,
          params,
        )),
  });
  const server = app.listen(0, "localhost");
  await once(server, "listening");
  t.after(() => server.close());
  const url = new URL("http://localhost:" + server.address().port + "/mcp");
  return {
    url,
    audit,
    saved,
    async client(id) {
      const c = new Client({ name: "test", version: "1" });
      await c.connect(
        new StreamableHTTPClientTransport(url, {
          requestInit: { headers: { Authorization: "Bearer " + id } },
        }),
      );
      t.after(() => c.close());
      return c;
    },
  };
}
test("Zwei getrennte MCP-Sitzungen über lokalen Proxy und MCP-Gegenstelle", async (t) => {
  const upstream = await fixture(t);
  const proxy = await fixture(t, (token, allowed, params) =>
    forward(upstream.url, token, allowed, params),
  );
  const [a, b] = await Promise.all([proxy.client("a"), proxy.client("b")]);
  for (const [client, name, id] of [
    [a, "getJiraIssue", "a"],
    [b, "getConfluencePage", "b"],
  ]) {
    assert.deepEqual(
      (await client.listTools()).tools.map((x) => x.name),
      [name],
    );
    assert.equal(
      (await client.callTool({ name, arguments: {} })).content[0].text,
      id,
    );
  }
  const before = upstream.audit.length;
  await assert.rejects(a.callTool({ name: "createJiraIssue", arguments: {} }));
  await assert.rejects(b.callTool({ name: "getJiraIssue", arguments: {} }));
  assert.equal(upstream.audit.length, before);
  assert.equal((await fetch(proxy.url, { method: "POST" })).status, 401);
  assert.equal(
    (
      await fetch(proxy.url, {
        headers: { Origin: "https://other.example.com" },
      })
    ).status,
    403,
  );
});
test("Browserbindung, PKCE und einmaliger Rückruf", async (t) => {
  const { url, saved } = await fixture(t);
  const get = (path, cookie = "") =>
    fetch(new URL(path, url), { redirect: "manual", headers: { cookie } });
  let r = await get("/connect");
  for (const path of ["/identity/callback", "/oauth/callback"]) {
    const q = new URL(r.headers.get("location")).searchParams;
    assert.equal(q.get("code_challenge_method"), "S256");
    const target = path + "?code=x&state=" + q.get("state");
    const cookie = r.headers.get("set-cookie").split(";")[0];
    assert.equal((await get(target)).status, 400);
    r = await get(target, cookie);
    assert.equal((await get(target, cookie)).status, 400);
  }
  assert.equal(r.status, 200);
  assert.deepEqual(saved, ["a"]);
});
