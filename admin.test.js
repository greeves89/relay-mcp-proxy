import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomInt } from "node:crypto";
import { application } from "./app.js";
import { registry } from "./services.js";

const origin = "https://relay.example.com";
const pin = () => randomInt(1e11, 1e12).toString();
async function start(t, adminPin) {
  const services = registry([
    {
      id: "docs",
      label: "Docs",
      url: "https://docs.example.com/mcp",
      auth: "none",
      grants: { "Relay.Admin": ["list"] },
    },
  ]);
  const server = application({
    origin,
    adminPin,
    services,
    rovo: { path: "/oauth/callback" },
    setupOnly: true,
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const base = "http://127.0.0.1:" + server.address().port;
  const call = (path, body, cookie = "", source = origin) =>
    fetch(base + path, {
      method: body ? "POST" : "GET",
      headers: { origin: source, cookie, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      redirect: "manual",
    });
  return call;
}
test("PIN öffnet nur Administration, Abmeldung beendet Zugriff", async (t) => {
  const secret = pin(),
    request = await start(t, secret);
  assert.equal(
    (
      await request(
        "/admin/login",
        { pin: secret },
        "",
        "https://other.example.com",
      )
    ).status,
    403,
  );
  assert.equal((await request("/admin/login", { pin: "0" })).status, 401);
  const login = await request("/admin/login", { pin: secret });
  assert.equal(login.status, 204);
  const header = login.headers.get("set-cookie");
  for (const flag of ["Secure", "HttpOnly", "SameSite=Lax"])
    assert.ok(header.includes(flag));
  const cookie = header.split(";")[0];
  const get = (path) => request(path, undefined, cookie);
  const status = await (await get("/portal/status")).json();
  assert.equal(status.admin, true);
  assert.deepEqual(status.services, []);
  assert.deepEqual(status.events, []);
  assert.deepEqual(status.usage, []);
  const setup = await (await get("/portal/setup")).json();
  assert.equal(setup.services.length, 2);
  assert.equal(setup.identity, null);
  assert.equal(
    (
      await request(
        "/portal/design/save",
        { font: "Arial", accent: "#123456" },
        cookie,
      )
    ).status,
    200,
  );
  assert.equal((await request("/portal/check/docs", {}, cookie)).status, 403);
  assert.equal((await request("/mcp/atlassian", {}, cookie)).status, 503);
  assert.equal((await request("/portal/logout", {}, cookie)).status, 204);
  assert.equal((await get("/portal/setup")).status, 401);
});
test("Kein Standardzugang und Begrenzung der Fehlversuche", async (t) => {
  assert.throws(
    () => application({ origin, adminPin: "1234", setupOnly: true }),
    /ADMIN_PIN/,
  );
  const disabled = await start(t, undefined);
  assert.equal((await disabled("/admin/login", { pin: "" })).status, 503);
  const request = await start(t, pin());
  for (let i = 0; i < 5; i++)
    assert.equal((await request("/admin/login", { pin: "1" })).status, 401);
  assert.equal((await request("/admin/login", { pin: "1" })).status, 429);
});
test("PIN verwaltet Dienste, Konfiguration überlebt Neustart, keine internen Ziele", async (t) => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { openDirectory } = await import("./directory.js");
  const path = await mkdtemp(tmpdir() + "/relay-");
  t.after(() => rm(path, { recursive: true, force: true }));
  const file = path + "/services.json";
  const state = await openDirectory(file, []);
  const secret = pin();
  const server = application({
    origin,
    adminPin: secret,
    managed: state,
    setupOnly: true,
    rovo: { path: "/oauth/callback" },
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const base = "http://127.0.0.1:" + server.address().port;
  let cookie = "";
  const post = (path, b) =>
    fetch(base + path, {
      method: "POST",
      headers: { origin, cookie, "Content-Type": "application/json" },
      body: JSON.stringify(b),
    });
  const save = (d) => post("/portal/services", d);
  const input = {
    id: "docs",
    label: "Docs",
    url: "https://docs.example.com/mcp",
    role: "Docs.Read",
    tools: ["lookup"],
    auth: "none",
    transport: "http",
  };
  assert.equal((await save(input)).status, 401);
  const login = await post("/admin/login", { pin: secret });
  cookie = login.headers.get("set-cookie").split(";")[0];
  for (const invalid of [
    { url: "https://127.0.0.1/" },
    { id: "atlassian" },
    { url: "https://localhost/" },
    { url: "https://relay.example.com/" },
    { role: "Relay.Admin" },
    { tools: ["*"] },
    { auth: "oauth", oauth: { secretEnv: "OTHER" } },
  ])
    assert.equal((await save({ ...input, ...invalid })).status, 400);
  assert.equal((await save(input)).status, 201);
  assert.equal((await save(input)).status, 409);
  const { services } = await (
    await fetch(base + "/portal/setup", { headers: { cookie } })
  ).json();
  assert.equal(
    services.find((x) => x.id === "docs").endpoint,
    origin + "/mcp/docs",
  );
  const loaded = await openDirectory(file, []);
  assert.equal(
    loaded.directory.get("docs").allow(["Docs.Read"]).has("lookup"),
    true,
  );
  assert.equal(
    (await post("/portal/services/docs/state", { enabled: false })).status,
    200,
  );
  assert.equal((await openDirectory(file, [])).directory.has("docs"), false);
  assert.equal(
    (await post("/portal/services/docs/state", { enabled: true })).status,
    200,
  );
  assert.equal(state.directory.has("docs"), true);
});
