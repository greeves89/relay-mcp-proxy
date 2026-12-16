import test from "node:test";
import assert from "node:assert/strict";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { application } from "./app.js";
import { once } from "node:events";
async function fixture(t, read = true) {
  const calls = [];
  const app = application({
    origin: "https://relay.example.com",
    issuer: "https://auth.example.com",
    entra: { id: "example", path: "/auth" },
    verify: async () => ({
      id: "test",
      roles: [read ? "Jira.Read" : "Confluence.Read"],
    }),
    links: { access: async () => "test" },
    rovo: { path: "/oauth/callback" },
    audit: () => {},
    relay: async (_, allowed, params) => {
      if (!params)
        return {
          tools: [
            { name: "getJiraIssue", inputSchema: { type: "object" } },
          ].filter((t) => allowed.has(t.name)),
        };
      calls.push(params.name);
      return { content: [{ type: "text", text: "Beispiel" }] };
    },
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const client = new Client(
    { name: "test", version: "1" },
    { versionNegotiation: { mode: "auto" } },
  );
  t.after(async () => {
    await client.close();
    server.close();
  });
  const transport = new StreamableHTTPClientTransport(
    new URL("http://127.0.0.1:" + server.address().port + "/mcp/atlassian"),
    { requestInit: { headers: { Authorization: "Bearer demo" } } },
  );
  await client.connect(transport);
  return {
    client,
    calls,
    skills: new SkillsClient(client),
    url: new URL(
      "http://127.0.0.1:" + server.address().port + "/mcp/atlassian",
    ),
  };
}
test("Neuer Client liest verifizierten Jira-Skill und ruft nur erlaubte Werkzeuge auf", async (t) => {
  const { client, calls, skills } = await fixture(t);
  assert.ok(skills.supported);
  const {
    skills: [item],
  } = await skills.list();
  const { skill } = await skills.get(item.uri);
  const file = await skills.read(skill);
  assert.match(file.body, /getJiraIssue/);
  assert.equal((await client.listTools()).tools[0].name, "getJiraIssue");
  await assert.rejects(
    client.callTool({ name: "createJiraIssue", arguments: {} }),
  );
  await client.callTool({ name: "getJiraIssue", arguments: {} });
  assert.deepEqual(calls, ["getJiraIssue"]);
});
test("Kein Jira-Skill ohne Jira-Leserecht", async (t) => {
  const { skills } = await fixture(t, false);
  assert.equal(skills.supported, false);
});

test("Ein moderner Anbieter liefert seinen Skill durch eine zweite Relay-Instanz", async (t) => {
  const { modernUpstream } = await import("./modern-upstream.js");
  const upstream = await fixture(t);
  const service = {
    id: "wissen",
    auth: "none",
    allow: () => new Set(["getJiraIssue"]),
    modern: true,
    skills: true,
    modernCall: (_, method, p) =>
      modernUpstream(upstream.url, "demo", undefined, method, p),
  };
  const app = application({
    origin: "https://relay.example.com",
    issuer: "https://auth.example.com",
    entra: { id: "example", path: "/auth" },
    verify: async () => ({ id: "test", roles: [] }),
    audit: () => {},
    services: new Map([["wissen", service]]),
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const client = new Client(
    { name: "test", version: "1" },
    { versionNegotiation: { mode: "auto" } },
  );
  t.after(async () => {
    await client.close();
    server.close();
  });
  await client.connect(
    new StreamableHTTPClientTransport(
      new URL("http://127.0.0.1:" + server.address().port + "/mcp/wissen"),
      { requestInit: { headers: { Authorization: "Bearer demo" } } },
    ),
  );
  const skills = new SkillsClient(client);
  const {
    skills: [entry],
  } = await skills.list();
  assert.equal(entry.frontmatter.name, "jira-lesen");
  assert.match((await skills.read(entry)).body, /getJiraIssue/);
  service.skills = false;
  await assert.rejects(skills.get(entry.uri));
});
