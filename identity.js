import { permissions } from "./proxy.js";
import { jwtVerify } from "jose";
export function verifier({ tenant, issuer, id, keys }) {
  return async function verify(token, nonce) {
    const { payload: p } = await jwtVerify(token, keys, {
      issuer,
      audience: id,
      algorithms: ["RS256"],
      requiredClaims: ["exp", "oid", "tid", "iat"],
    });
    if (
      p.tid !== tenant ||
      typeof p.oid !== "string" ||
      !p.oid ||
      !Array.isArray(p.roles) ||
      !permissions(p.roles).size
    )
      throw Error();
    if (nonce ? p.nonce !== nonce : !p.scp?.split(" ").includes("Mcp.Read"))
      throw Error();
    return { id: tenant + ":" + p.oid, roles: p.roles };
  };
}
