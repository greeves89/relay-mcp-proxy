import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { dispatch } from "./proxy.js";

const methods = new Set([
  "server/discover",
  "skills/list",
  "skills/get",
  "resources/read",
  "tools/list",
  "tools/call",
]);
export async function modernUpstream(
  url,
  token,
  dispatcher,
  method,
  params = {},
) {
  if (!methods.has(method)) throw Error("Methode nicht verfügbar");
  const endpoint = new URL(url);
  const deadline = AbortSignal.timeout(30000);
  let called = false;
  const request = async (target, init = {}) => {
    if (new URL(target).origin !== endpoint.origin)
      throw Error("Dienstursprung abweichend");
    // Auch nach einer unklaren Antwort keine zweite Ausführung zulassen.
    if (
      method === "tools/call" &&
      init.method === "POST" &&
      JSON.parse(init.body).method === "tools/call"
    ) {
      if (called) throw Error("Wiederholung gesperrt");
      called = true;
    }
    const headers = new Headers(init.headers);
    if (token) headers.set("Authorization", "Bearer " + token);
    return fetch(target, {
      ...init,
      dispatcher,
      headers,
      redirect: "error",
      signal: init.signal ? AbortSignal.any([deadline, init.signal]) : deadline,
    });
  };
  const transport = new StreamableHTTPClientTransport(endpoint, {
    fetch: request,
  });
  const client = new Client(
    { name: "relay", version: "0.7.0" },
    {
      versionNegotiation: { mode: { pin: "2026-07-28" } },
      enforceStrictCapabilities: true,
      listMaxPages: 20,
    },
  );
  const options = { signal: deadline, timeout: 30000 };
  try {
    await client.connect(transport, options);
    switch (method) {
      case "server/discover":
        return client.getDiscoverResult();
      case "skills/list": {
        const { invalid, ...page } = await new SkillsClient(client).list(
          { cursor: params.cursor },
          options,
        );
        return page;
      }
      case "skills/get":
        return await new SkillsClient(client).get(params.uri, options);
      case "resources/read":
        return await client.readResource({ uri: params.uri }, options);
      case "tools/list":
        return await client.listTools({ cursor: params.cursor }, options);
      case "tools/call":
        return await client.callTool(
          { name: params.name, arguments: params.arguments ?? {} },
          options,
        );
    }
  } finally {
    await client.close();
  }
}

// Das SDK entfernt resultType nach Prüfung. Auch rohe vollständige Antworten akzeptieren.
function complete(result) {
  if (
    !result ||
    typeof result !== "object" ||
    ("resultType" in result && result.resultType !== "complete")
  )
    throw Error("Unvollständige Antwort");
  const { resultType, ttlMs, cacheScope, ...legacy } = result;
  return legacy;
}
export async function modernForward(call, allowed, params) {
  const seen = new Set();
  return dispatch(
    {
      async listTools(query) {
        const page = complete(await call("tools/list", query));
        if (!Array.isArray(page.tools) || page.isError)
          throw Error("Ungültige Werkzeugliste");
        if (page.nextCursor !== undefined) {
          if (
            typeof page.nextCursor !== "string" ||
            !page.nextCursor ||
            seen.has(page.nextCursor)
          )
            throw Error("Ungültiger Cursor");
          seen.add(page.nextCursor);
        }
        return page;
      },
      async callTool(input) {
        const result = complete(await call("tools/call", input));
        if (
          !Array.isArray(result.content) ||
          (result.isError !== undefined && typeof result.isError !== "boolean")
        )
          throw Error("Ungültiges Werkzeugergebnis");
        return result;
      },
    },
    allowed,
    params,
  );
}
