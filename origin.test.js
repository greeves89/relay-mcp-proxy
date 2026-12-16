import { test } from "node:test";
import assert from "node:assert/strict";
import { publicOrigin } from "./origin.js";
test("Externer Ursprung ist fest konfiguriert und enthält keinen Dienstpfad", () => {
  assert.equal(
    publicOrigin({ PUBLIC_ORIGIN: "https://relay.example.com/" }),
    "https://relay.example.com",
  );
  assert.equal(
    publicOrigin({ PUBLIC_ORIGIN: "https://relay.example.com:8443" }),
    "https://relay.example.com:8443",
  );
  for (const value of [
    undefined,
    "",
    "http://example.com",
    "https://example.com/mcp",
    "https://example.com?url=x",
    "https://user@example.com",
    "https://example.com#fragment",
    "https://localhost:17441",
    "https://127.0.0.1",
    "https://[::1]",
  ])
    assert.throws(
      () => publicOrigin({ PUBLIC_ORIGIN: value }),
      /PUBLIC_ORIGIN/,
    );
});
