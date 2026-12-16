import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPair, SignJWT } from "jose";
import { verifier } from "./identity.js";
test("Signatur, Zielgruppe, Mandant, Rolle, Lebensdauer und Zweck sind bindend", async () => {
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const verify = verifier({
    keys: publicKey,
    tenant: "t",
    id: "app",
    issuer: "issuer",
  });
  const sign = (claims) =>
    new SignJWT({
      tid: "t",
      oid: "a",
      roles: ["Jira.Read"],
      scp: "Mcp.Read",
      iss: "issuer",
      aud: "app",
      exp: Math.floor(Date.now() / 1000) + 60,
      ...claims,
    })
      .setIssuedAt()
      .setProtectedHeader({ alg: "RS256" })
      .sign(privateKey);
  assert.equal((await verify(await sign({}))).id, "t:a");
  for (const claims of [
    { tid: "x" },
    { aud: "x" },
    { iss: "x" },
    { roles: [] },
    { exp: 1 },
    { scp: "other" },
  ])
    await assert.rejects(verify(await sign(claims)));
  await assert.rejects(verify(await sign({ nonce: "x" }), "y"));
  await assert.rejects(verify("ungültig"));
});
