import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { randomBytes, createCipheriv, createDecipheriv } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";

const groups = {
  "Jira.Read": [
    "getJiraIssue",
    "searchJiraIssuesUsingJql",
    "listJiraProjects",
    "getVisibleJiraProjects",
    "getJiraProjectIssueTypesMetadata",
  ],
  "Confluence.Read": [
    "getConfluenceContent",
    "listConfluenceContent",
    "searchConfluence",
    "getConfluencePage",
    "listConfluenceSpaces",
    "getConfluenceSpaces",
    "getPagesInConfluenceSpace",
    "searchConfluenceUsingCql",
    "getConfluencePageDescendants",
  ],
};
export function permissions(roles) {
  const allowed = new Set();
  for (const [role, names] of Object.entries(groups))
    if (roles.includes(role)) {
      allowed.add("getAccessibleAtlassianResources");
      for (const name of names) allowed.add(name);
    }
  return allowed;
}

// Rovo MCP „Supported tools“, v2: read + search sowie write je Produkt.
// Der Altbestand bleibt für frühere Serverversionen und als Standard erhalten.
export const atlassianCatalog = {
  "Jira.Read": [
    ...new Set([
      ...permissions(["Jira.Read"]),
      ...[
        "getJiraIssue",
        "listJiraProjects",
        "listJiraProjectIssueTypesMetadata",
        "getJiraIssueTypeMetaWithFields",
        "listJiraIssueTransitions",
        "listJiraIssueLinkTypes",
        "listJiraIssueRemoteIssueLinks",
        "listJiraIssueWorklogs",
        "lookupJiraAccountId",
        "listJiraIssueAssignableUsers",
        "listJiraIssueComments",
        "listJiraIssueChangelogs",
        "getJiraCurrentUser",
        "getJiraUser",
        "listJiraStatuses",
        "listJiraProjectComponents",
        "getJiraProjectVersions",
        "getJiraProjectVersionRelatedWork",
        "listJiraBoards",
        "getJiraBoardConfig",
        "getJiraBoardIssueData",
        "getJiraBoardSprintData",
        "listJiraBoardSprints",
        "listJiraFilters",
        "listJiraDashboards",
        "getJiraEntityProperty",
        "downloadJiraIssueAttachment",
      ],
    ]),
  ],
  "Confluence.Read": [
    ...new Set([
      ...permissions(["Confluence.Read"]),
      ...[
        "getConfluenceContent",
        "listConfluenceContent",
        "listConfluenceSpaces",
        "getConfluenceSpace",
        "getConfluenceSpaceInstructions",
        "getConfluencePersonalSpace",
        "listConfluenceComments",
        "getConfluenceComment",
        "listConfluenceContentVersions",
        "getConfluenceContentVersion",
        "diffConfluenceContentVersions",
        "listConfluenceAttachments",
        "getConfluenceAttachment",
        "downloadConfluenceAttachment",
        "exportConfluenceContent",
        "getConfluenceContentPermissions",
        "getConfluenceContentRestrictionState",
        "getConfluencePublicLinkStatus",
        "getConfluenceReactions",
        "getConfluenceTask",
        "listConfluenceTasks",
        "listConfluenceTemplates",
        "getConfluenceTemplate",
        "resolveConfluenceContentMacros",
        "getConfluenceMauiApp",
        "getConfluenceContentSuggestions",
        "getConfluenceContentLabels",
        "listConfluenceAvailableContentStatuses",
        "getConfluenceApproval",
        "getConfluenceContentAnalytics",
      ],
    ]),
  ],
  "Jira.Write": [
    "createJiraIssue",
    "editJiraIssue",
    "transitionJiraIssue",
    "addOrEditJiraIssueComment",
    "addOrEditJiraIssueWorklog",
    "createJiraIssueLink",
    "manageJiraProjectVersion",
    "manageJiraProjectVersionRelatedWork",
    "manageJiraSprint",
    "createJiraBoard",
    "watchJiraIssue",
    "uploadAttachmentToJiraIssue",
    "editJiraEntityProperty",
    "createJiraIssueRemoteIssueLink",
    "convertJiraIssueHierarchy",
  ],
  "Confluence.Write": [
    "createConfluenceContent",
    "updateConfluenceContent",
    "createConfluenceSpace",
    "setConfluenceSpaceInstructions",
    "copyConfluenceContent",
    "moveConfluenceContent",
    "archiveConfluenceContent",
    "unarchiveConfluenceContent",
    "restoreConfluenceContentVersion",
    "convertConfluenceContentMode",
    "setConfluenceContentStatus",
    "createConfluenceComment",
    "updateConfluenceComment",
    "updateConfluenceCommentResolution",
    "createConfluenceAttachment",
    "addLabelsToConfluenceContent",
    "addConfluenceReaction",
    "removeConfluenceReaction",
    "addConfluenceContentPermissions",
    "removeConfluenceContentPermissions",
    "replaceConfluenceContentPermissions",
    "setConfluenceContentRestrictionState",
    "enableConfluencePublicLink",
    "disableConfluencePublicLink",
    "completeConfluenceTask",
    "reopenConfluenceTask",
    "starConfluenceContent",
    "unstarConfluenceContent",
    "starConfluenceSpace",
    "unstarConfluenceSpace",
    "watchConfluenceContent",
    "unwatchConfluenceContent",
    "watchConfluenceSpace",
    "unwatchConfluenceSpace",
    "watchConfluenceLabel",
    "unwatchConfluenceLabel",
    "addConfluenceContentSuggestions",
    "manageConfluenceApproval",
    "createConfluenceInfographicForPage",
    "editConfluenceInfographicForPage",
    "createConfluenceMauiApp",
    "editConfluenceMauiApp",
  ],
};

export async function dispatch(client, allowed, params) {
  if (params) {
    if (!allowed.has(params.name))
      throw new McpError(ErrorCode.InvalidParams, "Werkzeug nicht verfügbar");
    const result = await client.callTool({
      name: params.name,
      arguments: params.arguments ?? {},
    });
    // Bei Bereichslisten kann eine falsche Site wie ein fehlendes Produkt aussehen.
    if (
      result.isError &&
      ["listConfluenceSpaces", "getConfluenceSpaces"].includes(params.name) &&
      result.content?.some(
        (item) => item.type === "text" && /\b404\b/.test(item.text),
      )
    ) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: "HTTP 404 beim Abruf der Confluence-Bereiche. Prüfe, ob die ausgewählte Site Confluence enthält und dein Konto Zugriff hat.",
          },
        ],
      };
    }
    return result;
  }
  const tools = [];
  let cursor;
  for (let page = 0; page < 20; page++) {
    const result = await client.listTools({ cursor });
    tools.push(...result.tools.filter((t) => allowed.has(t.name)));
    cursor = result.nextCursor;
    if (!cursor) return { tools };
  }
  throw Error("Zu viele Ergebnisse");
}

export async function forward(
  url,
  token,
  allowed,
  params,
  kind = "http",
  dispatcher,
) {
  const client = new Client({ name: "relay", version: "0.7.1" });
  const request = (target, init = {}) => {
    if (new URL(target).origin !== url.origin)
      throw Error("Dienstursprung abweichend");
    const headers = new Headers(init.headers);
    if (token) headers.set("Authorization", "Bearer " + token);
    return fetch(target, {
      ...init,
      dispatcher,
      headers,
      redirect: "error",
      signal: AbortSignal.any([
        AbortSignal.timeout(30000),
        ...(init.signal ? [init.signal] : []),
      ]),
    });
  };
  const transport =
    kind === "sse"
      ? new SSEClientTransport(url, {
          fetch: request,
          eventSourceInit: { fetch: request },
        })
      : new StreamableHTTPClientTransport(url, { fetch: request });
  try {
    await client.connect(transport);
    return await dispatch(client, allowed, params);
  } finally {
    await client.close();
  }
}

export async function store(db, key) {
  if (key.length !== 32) throw Error("Schlüssellänge");
  await db.query(
    "CREATE TABLE IF NOT EXISTS links (person text PRIMARY KEY, payload text NOT NULL)",
  );
  // Pro Person nur ein gleichzeitiger Tokenwechsel. Betrieb mit einer Instanz.
  const pending = new Map();
  async function serial(id, fn) {
    const next = (pending.get(id) ?? Promise.resolve())
      .catch(() => {})
      .then(fn);
    pending.set(id, next);
    try {
      return await next;
    } finally {
      if (pending.get(id) === next) pending.delete(id);
    }
  }
  async function write(id, t) {
    if (
      typeof t.access_token !== "string" ||
      !t.access_token ||
      !(Number(t.expires_in) > 0)
    )
      throw Error("Ungültige Antwort");
    const iv = randomBytes(12),
      c = createCipheriv("aes-256-gcm", key, iv);
    c.setAAD(Buffer.from(id));
    const data = c.update(
      JSON.stringify({
        access: t.access_token,
        refresh: t.refresh_token,
        until: Date.now() + 1000 * t.expires_in,
      }),
    );
    const payload = Buffer.concat([
      iv,
      data,
      c.final(),
      c.getAuthTag(),
    ]).toString("base64");
    await db.query(
      "INSERT INTO links VALUES ($1,$2) ON CONFLICT(person) DO UPDATE SET payload=EXCLUDED.payload",
      [id, payload],
    );
  }
  return {
    has: async (id) =>
      (await db.query("SELECT 1 FROM links WHERE person=$1", [id])).rows
        .length > 0,
    save: (id, t) => serial(id, () => write(id, t)),
    remove: (id) =>
      serial(id, () => db.query("DELETE FROM links WHERE person=$1", [id])),
    access: (id, refresh) =>
      serial(id, async () => {
        const row = (
          await db.query("SELECT payload FROM links WHERE person=$1", [id])
        ).rows[0];
        if (!row) throw Error("Nicht verbunden");
        const data = Buffer.from(row.payload, "base64");
        const c = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
        c.setAAD(Buffer.from(id));
        c.setAuthTag(data.subarray(-16));
        const t = JSON.parse(
          Buffer.concat([c.update(data.subarray(12, -16)), c.final()]),
        );
        if (t.until > Date.now() + 60000) return t.access;
        if (!t.refresh) throw Error("Anmeldung abgelaufen");
        const fresh = await refresh(t.refresh);
        await write(id, {
          ...fresh,
          refresh_token: fresh.refresh_token ?? t.refresh,
        });
        return fresh.access_token;
      }),
  };
}
