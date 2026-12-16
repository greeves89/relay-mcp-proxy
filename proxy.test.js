import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { store, dispatch, permissions } from "./proxy.js";

test("Kein Schreiben, auch bei direktem Aufruf. Getrennte Gruppen.", async () => {
  const api = {
    listTools: async () => ({
      tools: ["getJiraIssue", "createJiraIssue", "getConfluencePage"].map(
        (name) => ({ name }),
      ),
    }),
    callTool: async (p) => p,
  };
  const allowed = permissions(["Jira.Read"]);
  assert.deepEqual(
    (await dispatch(api, allowed)).tools.map((t) => t.name),
    ["getJiraIssue"],
  );
  for (const name of ["createJiraIssue", "getConfluencePage", "toString"])
    await assert.rejects(dispatch(api, allowed, { name }));
  assert.deepEqual(
    await dispatch(api, allowed, { name: "getJiraIssue", _meta: { x: 1 } }),
    { name: "getJiraIssue", arguments: {} },
  );
  assert.equal(permissions([]).size, 0);
});
test("Persönliche verschlüsselte Speicherung, Aktualisierung und Sperre", async () => {
  const db = new PGlite();
  try {
    const s = await store(db, randomBytes(32));
    await s.save("a", {
      access_token: "alpha",
      refresh_token: "r",
      expires_in: 1,
    });
    await s.save("b", { access_token: "beta", expires_in: 600 });
    assert.equal(await s.access("b"), "beta");
    await assert.rejects(s.access("c"));
    let n = 0;
    const refresh = async (r) => {
      assert.equal(r, "r");
      n++;
      return { access_token: "neu", expires_in: 300 };
    };
    assert.deepEqual(
      await Promise.all([s.access("a", refresh), s.access("a", refresh)]),
      ["neu", "neu"],
    );
    assert.equal(n, 1);
    const data = await db.query("SELECT * FROM links");
    assert.doesNotMatch(JSON.stringify(data.rows), /alpha|beta/);
    await db.query(
      "UPDATE links SET payload=(SELECT payload FROM links WHERE person='b') WHERE person='a'",
    );
    await assert.rejects(s.access("a"));
    await s.remove("b");
    await assert.rejects(s.access("b"));
  } finally {
    await db.close();
  }
});

test("Rovo v2: Projekt- und Bereichslisten bleiben nach Rollen getrennt", async () => {
  const api = {
    listTools: async ({ cursor }) =>
      cursor
        ? {
            tools: [
              { name: "listConfluenceSpaces" },
              { name: "createJiraIssue" },
            ],
          }
        : { tools: [{ name: "listJiraProjects" }], nextCursor: "weiter" },
  };
  for (const [role, name] of [
    ["Jira.Read", "listJiraProjects"],
    ["Confluence.Read", "listConfluenceSpaces"],
  ]) {
    const { tools } = await dispatch(api, permissions([role]));
    assert.deepEqual(tools, [{ name }]);
  }
});

test("Confluence v2: gezielte Leseauswahl und verständlicher Fehler bei fehlender Site", async () => {
  const names = [
    "getConfluenceContent",
    "listConfluenceContent",
    "listConfluenceSpaces",
    "searchConfluence",
  ];
  const api = {
    listTools: async () => ({
      tools: [...names, "createConfluencePage", "updateConfluenceContent"].map(
        (name) => ({ name }),
      ),
    }),
    callTool: async () => ({
      isError: true,
      content: [{ type: "text", text: "HTTP 404: private details" }],
    }),
  };
  const allowed = permissions(["Confluence.Read"]);
  assert.deepEqual(
    (await dispatch(api, allowed)).tools.map((t) => t.name),
    names,
  );
  for (const name of names) {
    await assert.rejects(dispatch(api, permissions(["Jira.Read"]), { name }));
  }
  const result = await dispatch(api, allowed, { name: "listConfluenceSpaces" });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /404.*Confluence.*Site/);
  assert.doesNotMatch(result.content[0].text, /private details/);
});
