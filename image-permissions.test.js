import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("Auch bei restriktiver umask werden alle kopierten Laufzeitdateien vor USER node lesbar", () => {
  const lines = readFileSync(new URL("./Dockerfile", import.meta.url), "utf8").split("\n");
  const permissions = lines.findIndex(line => line.startsWith("RUN chmod 0644 "));
  const user = lines.indexOf("USER node");
  assert.ok(permissions > 0 && permissions < user);
  const files = lines.filter(line => line.startsWith("COPY "));
  assert.ok(files.length >= 2);
  for (const line of files) {
    assert.ok(lines.indexOf(line) < permissions);
    for (const name of line.split(" ").slice(1,-1)) {
      assert.match(name, /^[a-z0-9-]+\.(js|json|html|css|md)$/);
      assert.ok(lines[permissions].split(" ").includes("/app/*." + name.split(".").pop()));
    }
  }
  assert.ok(lines.slice(user+1).some(l=>l.startsWith("RUN node ") && l.includes("accessSync")));
});
