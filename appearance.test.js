import test from "node:test";
import assert from "node:assert/strict";
import { extract, validate, scan, publicAddress } from "./appearance.js";
test("Markenfarbe, Schrift und Farbsicherheit", () => {
  const a = extract('<meta content="#bed123" name="theme-color">', [
    "body{font-family:'Test Sans',sans-serif;color:#333}",
  ]);
  assert.equal(a.accent, "#bed123");
  assert.equal(a.font, "Test Sans");
  assert.throws(() => validate({ accent: "#000000", font: "url(x)" }));
  assert.throws(() => validate({ accent: "red;}", font: "Sans" }));
  assert.equal(extract("", ["body{color:rgb(21, 64, 170)}"]).accent, "#1540aa");
});
test("Keine lokalen, internen oder umgeleiteten Dienstadressen", async () => {
  for (const a of [
    "127.0.0.1",
    "10.0.0.1",
    "169.254.169.254",
    "192.168.9.4",
    "::1",
    "::ffff:127.0.0.1",
  ])
    assert.equal(publicAddress(a), false);
  for (const a of [
    "https://localhost",
    "https://127.0.0.1",
    "http://example.com",
    "https://example.com:1234",
    "https://user@example.com",
  ])
    await assert.rejects(scan(a));
});
test("Nur Farbe und Schrift überleben den Neustart des Speichers", async (t) => {
  const { PGlite } = await import("@electric-sql/pglite");
  const { themeStore } = await import("./appearance.js");
  const db = new PGlite();
  t.after(() => db.close());
  const settings = await themeStore(db);
  const theme = { accent: "#1361ba", font: "Test Sans" };
  await settings.save(theme);
  assert.deepEqual(await (await themeStore(db)).read(), theme);
});
