import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { application } from "./app.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { dispatch, forward } from "./proxy.js";

async function fixture(t, relay, admin = false) {
  const origin = "https://example.com",
    audit = [],
    saved = [];
  const provider = {
    id: "demo",
    authorize: origin + "/authorize",
    scope: "read",
    exchange: async ({ code }) => ({
      id_token: code === "b" ? "b" : "a",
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
      return {
        id,
        roles: [
          ...(admin ? ["Relay.Admin"] : []),
          id === "a" ? "Jira.Read" : "Confluence.Read",
        ],
      };
    },
    links: {
      has: async (id) => saved.includes(id),
      access: async (id) => id,
      save: async (id) => saved.push(id),
    },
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
  assert.equal(r.status, 303);
  assert.deepEqual(saved, ["a"]);
});

test("Portal: Login, eigener Verlauf, Löschung der Sitzung, keine Inhalte", async (t) => {
  const { url } = await fixture(t);
  const get = (path, cookie = "", method = "GET") =>
    fetch(new URL(path, url), {
      redirect: "manual",
      method,
      headers: {
        cookie,
        ...(method === "POST" ? { origin: "https://example.com" } : {}),
      },
    });
  assert.equal((await get("/portal/status")).status, 401);
  let r = await get("/connect");
  for (const path of ["/identity/callback", "/oauth/callback"]) {
    const state = new URL(r.headers.get("location")).searchParams.get("state");
    r = await get(
      path + "?code=x&state=" + state,
      r.headers.get("set-cookie").split(";")[0],
    );
  }
  const cookie = r.headers
    .getSetCookie()
    .find((x) => x.startsWith("__Host-portal="))
    .split(";")[0];
  assert.equal((await get("/portal/status", cookie)).status, 200);
  assert.equal(
    (
      await fetch(new URL("/portal/check", url), {
        method: "POST",
        headers: { cookie },
      })
    ).status,
    403,
  );
  assert.equal((await get("/portal/check", cookie, "POST")).status, 200);
  const info = await (await get("/portal/status", cookie)).json();
  assert.deepEqual(info.tools, ["getJiraIssue"]);
  assert.ok(info.events.some((e) => e.tool === "list"));
  assert.equal(JSON.stringify(info).includes("access_token"), false);
  assert.equal((await get("/portal/logout", cookie, "POST")).status, 204);
  assert.equal((await get("/portal/status", cookie)).status, 401);
});

test("Lesetest wählt keine fremde Site aus und gibt nur das Ergebnis zurück", async () => {
  const { probe } = await import("./portal.js");
  const tools = [
    "getAccessibleAtlassianResources",
    "listJiraProjects",
    "listConfluenceSpaces",
  ];
  const id = "12345678-1111-2222-3333-123456789012";
  const call = async (name, args) => {
    if (name === tools[0]) return { structuredContent: { sites: [{ id }] } };
    assert.equal(args.cloudId, id);
    assert.equal(args.limit || args.maxResults, 1);
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({ results: [{ name: "Privat", id: 2 }] }),
        },
      ],
    };
  };
  for (const product of ["jira", "confluence"])
    assert.equal(await probe(product, tools, call), "Datensatz gelesen");
  assert.match(
    await probe("jira", tools, async (name) => {
      assert.equal(name, tools[0]);
      return {
        structuredContent: [{ id }, { id: id.replace("1111", "9999") }],
      };
    }),
    /Mehrere Sites/,
  );
});

test("Portal: getrennte Konten sehen weder Verlauf noch Katalog der anderen Person", async (t) => {
  const { url } = await fixture(t);
  async function login(code) {
    let r = await fetch(new URL("/connect", url), { redirect: "manual" });
    for (const path of ["/identity/callback", "/oauth/callback"]) {
      const state = new URL(r.headers.get("location")).searchParams.get(
        "state",
      );
      r = await fetch(
        new URL(path + "?code=" + code + "&state=" + state, url),
        {
          redirect: "manual",
          headers: { cookie: r.headers.get("set-cookie").split(";")[0] },
        },
      );
    }
    return r.headers
      .getSetCookie()
      .find((x) => x.startsWith("__Host-portal="))
      .split(";")[0];
  }
  const [a, b] = await Promise.all([login("a"), login("b")]);
  const check = (cookie) =>
    fetch(new URL("/portal/check", url), {
      method: "POST",
      headers: { cookie, origin: "https://example.com" },
    });
  const info = async (cookie) =>
    (
      await fetch(new URL("/portal/status", url), { headers: { cookie } })
    ).json();
  await check(a);
  assert.equal((await info(b)).events.length, 1);
  assert.equal((await info(b)).tools, null);
  await check(b);
  assert.deepEqual((await info(b)).tools, ["getConfluencePage"]);
  assert.deepEqual((await info(a)).tools, ["getJiraIssue"]);
  assert.equal((await info(a)).events.length, 2);
});

for (const admin of [false, true])
  test("Erscheinungsbild mit Adminrolle " + admin, async (t) => {
    const { url } = await fixture(t, undefined, admin);
    const r = await fetch(new URL("/login", url), { redirect: "manual" });
    const state = new URL(r.headers.get("location")).searchParams.get("state");
    const callback = await fetch(
      new URL("/identity/callback?code=a&state=" + state, url),
      {
        redirect: "manual",
        headers: { cookie: r.headers.get("set-cookie").split(";")[0] },
      },
    );
    const cookie = callback.headers
      .getSetCookie()
      .find((c) => c.startsWith("__Host-portal="))
      .split(";")[0];
    const setup = await fetch(new URL("/portal/setup", url), {
      headers: {
        cookie,
        "X-Forwarded-Host": "other.example.com",
        "X-Forwarded-Proto": "http",
      },
    });
    assert.equal(setup.status, admin ? 200 : 403);
    if (admin) {
      const guide = await setup.json();
      assert.equal(
        guide.services[0].endpoint,
        "https://example.com/mcp/atlassian",
      );
      assert.equal(
        guide.services[0].callback,
        "https://example.com/oauth/callback",
      );
      assert.equal(guide.origin, "https://example.com");
      assert.equal(guide.identity, "https://example.com/identity/callback");
      assert.equal(guide.scope, "api://demo/Mcp.Read");
      assert.ok(!JSON.stringify(guide).includes("secret"));
    }
    const theme = { accent: "#163c55", font: "Test Sans" };
    const post = (path, body, origin = "https://example.com") =>
      fetch(new URL("/portal/design/" + path, url), {
        method: "POST",
        headers: { cookie, origin, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    assert.equal(
      (await post("save", theme, "https://other.example.com")).status,
      403,
    );
    assert.equal(
      (await post("scan", { url: "http://localhost" })).status,
      admin ? 422 : 403,
    );
    assert.equal(
      (await post("save", { ...theme, font: "url(x)" })).status,
      admin ? 400 : 403,
    );
    assert.equal((await post("save", theme)).status, admin ? 200 : 403);
    const result = await (await fetch(new URL("/theme", url))).json();
    assert.equal(result.accent === theme.accent, admin);
    if (admin)
      assert.equal(
        (await (await post("save", { reset: true })).json()).accent,
        "#bec323",
      );
  });
