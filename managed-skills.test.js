import test from "node:test";
import assert from "node:assert/strict";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { randomInt } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { application } from "./app.js";
import { openDirectory } from "./directory.js";
test("Admin veröffentlicht einen Dienst-Skill, der nach Neustart verifizierbar bleibt und bei Neuanlage verschwindet", async (t) => {
  const origin = "https://relay.example.com",
    dir = mkdtempSync(tmpdir() + "/relay-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const def = {
    id: "test",
    label: "Test",
    auth: "none",
    role: "Test.Read",
    tools: ["lookup"],
    writeTools: [],
    transport: "http",
    enabled: true,
    url: "https://docs.example.com/mcp",
  };
  const pin = randomInt(1e11, 1e12).toString();
  async function start() {
    const managed = await openDirectory(dir + "/services.json", [], origin);
    if (!managed.records.has(def.id)) await managed.save(def.id, def);
    const server = application({
      origin,
      adminPin: pin,
      managed,
      skillsPath: dir + "/skills.json",
      issuer: origin,
      entra: { id: "test", path: "/auth" },
      verify: async () => ({ id: "test", roles: ["Test.Read"] }),
      audit: () => {},
    }).listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = "http://127.0.0.1:" + server.address().port;
    const client = new Client(
      { name: "test", version: "1" },
      { versionNegotiation: { mode: "auto" } },
    );
    t.after(async () => {
      await client.close();
      server.close();
    });
    const connect = async () => {
      await client.connect(
        new StreamableHTTPClientTransport(new URL(base + "/mcp/test"), {
          requestInit: { headers: { Authorization: "Bearer demo" } },
        }),
      );
      return new SkillsClient(client);
    };
    return { base, managed, server, connect };
  }
  const a = await start();
  const headers = { origin, "Content-Type": "application/json" };
  const login = await fetch(a.base + "/admin/login", {
    headers,
    method: "POST",
    body: JSON.stringify({ pin }),
    redirect: "manual",
  });
  headers.cookie = login.headers.get("set-cookie").split(";")[0];
  const endpoint = a.base + "/portal/services/test/skills";
  const { revision } = await (await fetch(endpoint, { headers })).json();
  const item = {
    name: "doku-test",
    description: 'Prüfen: "Text" und Umlaute',
    body: "Nutze lookup für die Frage.",
  };
  assert.equal(
    (
      await fetch(endpoint, {
        headers,
        method: "PUT",
        body: JSON.stringify({ revision, skills: [item], confirm: true }),
      })
    ).status,
    200,
  );
  await a.managed.save("test", { ...def, label: "Test 2" });
  a.server.close();
  const b = await start();
  const skills = await b.connect();
  assert.ok(skills.supported);
  const {
    skills: [s],
  } = await skills.list();
  assert.equal(s.frontmatter.description, item.description);
  assert.equal((await skills.read(s)).body.trim(), item.body);
  await b.managed.save("test", null);
  await b.managed.save("test", def);
  await assert.rejects(skills.get(s.uri));
});
