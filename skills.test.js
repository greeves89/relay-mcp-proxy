import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { skillRequest } from "./skills.js";
const uri = "skill://demo/SKILL.md",
  file = "skill://demo/docs/a.txt",
  text = "Grüße";
const digest = "sha256:" + createHash("sha256").update(text).digest("hex");
const skill = {
  uri,
  frontmatter: { name: "demo", description: "Demo" },
  resources: [uri, file].map((uri) => ({
    uri,
    digest,
    size: Buffer.byteLength(text),
  })),
};
const call = async (method, p) => ({
  resultType: "complete",
  ttlMs: 0,
  cacheScope: "public",
  ...{
    "skills/get": { skill },
    "skills/list": { skills: [skill] },
    "resources/read": { contents: [{ uri: p.uri, text }] },
  }[method],
});
test("Manifest, Hauptdatei und Hilfsdatei", async () => {
  for (const method of ["skills/list", "skills/get", "resources/read"])
    assert.ok(
      await skillRequest(call, method, method === "skills/list" ? {} : { uri }),
    );
  assert.equal(
    (await skillRequest(call, "resources/read", { uri: file })).contents[0]
      .text,
    text,
  );
});
test("Verzeichnisgrenze und fremde Ressourcen", async () => {
  for (const path of [
    "https://example.com",
    "skill://demo/../a",
    "skill://demo/%2e/a",
    "skill://demo/fremd",
  ])
    await assert.rejects(
      skillRequest(
        async (m, p) => {
          assert.notEqual(m, "resources/read");
          return call(m, p);
        },
        "resources/read",
        { uri: path },
      ),
    );
});
test("Falsche Größe, Hash und zusätzliche Dateien", async () => {
  for (const contents of [
    [{ uri, text: "zu kurz!" }],
    [{ uri, text: "1234567" }],
    [
      { uri, text },
      { uri: file, text },
    ],
  ])
    await assert.rejects(
      skillRequest(
        async (m, p) => (m === "resources/read" ? { contents } : call(m, p)),
        "resources/read",
        { uri },
      ),
    );
});
