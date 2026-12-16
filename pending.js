import { oidcConfig } from "./admin-oidc.js";
import { startBackups } from "./backup-scheduler.js";
import { bridge } from "./bridge.js";
import { application } from "./app.js";
import { publicOrigin } from "./origin.js";
import { readFile, rename, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { openDirectory } from "./directory.js";
import { validate, defaults } from "./appearance.js";
const path = "/data/appearance.json";
const settings = {
  async read() {
    try {
      return validate(JSON.parse(await readFile(path, "utf8")));
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
      return defaults;
    }
  },
  async save(value) {
    const tmp = path + "." + randomUUID();
    await writeFile(tmp, JSON.stringify(validate(value)), {
      flag: "wx",
      mode: 0o600,
    });
    await rename(tmp, path);
  },
};
const origin = publicOrigin();
const managed = await openDirectory(
  process.env.RELAY_SERVICES_FILE || "/data/services.json",
  process.env.RELAY_CONFIG
    ? JSON.parse(await readFile(process.env.RELAY_CONFIG, "utf8"))
    : [],
  origin,
);
const broker =
  process.env.WEBUI_REDIRECT_URI || process.env.RELAY_DIRECT === "true"
    ? bridge(origin, process.env, fetch, {
        dbPath: "/data/oauth.sqlite",
        onRenewal: (provider) =>
          console.info(
            provider ? "OAuth erneuert mit Anbieter" : "OAuth erneuert lokal",
          ),
      })
    : null;
const oidc = oidcConfig(process.env);
if (!oidc && !process.env.ADMIN_PIN)
  throw Error("Admin-Anmeldung konfigurieren");
const backups = startBackups(process.env, "/data");
const app = application({
  oidc,
  backups,
  auditPath: "/data/admin-audit.json",
  registrationOpen: !!broker && process.env.RELAY_DCR_DISABLED !== "true",
  skillsPath: "/data/skills.json",
  statsPath: "/data/usage.json",
  bridge: broker,
  ...(broker || {}),
  audit: () => {},
  origin,
  settings,
  setupOnly: true,
  adminPin: process.env.ADMIN_PIN,
  rovo: { path: "/oauth/callback" },
  managed,
});
const server = app.listen(3000, "0.0.0.0");
process.once("SIGTERM", async () => {
  const stopped = new Promise((resolve) => server.close(resolve));
  await Promise.all([stopped, backups.stop()]);
  broker?.close();
});
