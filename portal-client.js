"use strict";
const $ = (id) => document.getElementById(id);
lucide.createIcons();
let selected = "atlassian",
  theme,
  data = null,
  tools = false,
  seq = 0,
  pilot = false;
function message(s = "") {
  $("alert").hidden = !s;
  $("alert").textContent = s;
}
function item(tag, value, cls = "") {
  const e = document.createElement(tag);
  e.className = cls;
  e.textContent = value;
  return e;
}
function entries() {
  const list = $("items");
  list.replaceChildren();
  $("history").setAttribute("aria-pressed", String(!tools));
  $("catalog").setAttribute("aria-pressed", String(tools));
  $("filter").hidden = tools;
  if (!data) return;
  if (tools) {
    for (const name of data.tools || []) list.append(item("div", name, "tool"));
    if (!list.children.length)
      list.append(
        item(
          "p",
          data.tools
            ? "Keine freigegebenen Werkzeuge gefunden."
            : "Prüfe die Verbindung, um den aktuellen Katalog abzurufen.",
          "empty",
        ),
      );
    return;
  }
  for (const e of data.events) {
    if ($("filter").value && $("filter").value !== e.result) continue;
    const row = item("div", "", "entry");
    row.append(
      item("span", new Date(e.time).toLocaleTimeString("de-DE"), "time"),
      item("b", e.tool === "list" ? "Werkzeugliste abgerufen" : e.tool),
      item(
        "span",
        (data.services.find((s) => s.id === e.service)?.label || e.service) +
          " · " +
          e.source,
        "note",
      ),
      item(
        "span",
        e.result === "ok" ? "Erfolgreich" : e.result,
        "tag" + (e.result === "ok" ? "" : " bad"),
      ),
      item("span", e.ms ? e.ms + " ms" : "–", "note"),
    );
    list.append(row);
  }
  if (!list.children.length)
    list.append(
      item("p", "Keine passenden Vorgänge in den letzten 24 Stunden.", "empty"),
    );
}
function paint() {
  $("login").hidden = !!data;
  $("desk").hidden = $("logout").hidden = !data;
  $("setup").hidden = $("design").hidden = !data?.admin;
  $("metrics").hidden = $("operationsButton").hidden = !data?.admin;
  if (!data?.admin) {
    $("opsConfirm").close();
    $("operations").close();
    $("opsContent").replaceChildren();
  }
  if (!data?.admin) {
    document.querySelector(".pill").textContent = "Relay · MCP";
    $("newServer").close();
    $("deleteServer").close();
    $("rights").close();
    $("skillEditor").close();
    $("serverList").replaceChildren();
    $("m365Form").reset();
    $("serverForm").reset();
    $("guide").close();
    $("instructions").replaceChildren();
    $("target").replaceChildren();
    $("target").onchange = null;
  }
  if (!data?.admin) $("editor").close();
  if (!data) {
    $("items").replaceChildren();
    $("chart").replaceChildren();
    return;
  }
  $("adminPanel").hidden = !data.admin;
  $("personal").hidden = !!data.pinAdmin;
  $("accountLabel").textContent = data.pinAdmin ? "RELAY" : "MEIN KONTO";
  $("deskTitle").textContent = data.pinAdmin ? "Administration" : "Übersicht";
  if (data.admin) paintAdmin();
  if (data.pinAdmin) return;
  $("services").replaceChildren(
    ...data.services.map((s) => {
      const button = item("button", s.label);
      button.setAttribute("aria-pressed", String(s.id === selected));
      button.onclick = () => {
        selected = s.id;
        tools = false;
        message();
        $("token").value = "";
        $("copy").textContent = "MCP-Adresse kopieren";
        data = { ...data, ...s };
        paint();
      };
      return button;
    }),
  );
  $("service").textContent = data.label || "Kein Dienst zugewiesen";
  $("tokenForm").hidden = data.auth !== "bearer";
  $("link").href = "/connect/" + selected;
  $("stamp").textContent = "Stand " + new Date().toLocaleTimeString("de-DE");
  $("badge").textContent = data.connected
    ? data.auth === "none"
      ? "Öffentlich"
      : "Konto verknüpft"
    : "Nicht verbunden";
  $("detail").textContent =
    (data.pilot ? "Einzeltest · " : "") +
    (data.connected
      ? data.tools
        ? data.tools.length + " Werkzeuge beim letzten Test"
        : "Werkzeugliste noch nicht geprüft."
      : selected
        ? "Verbinde dein persönliches Konto."
        : "Bitte prüfe deine Rollen.");
  $("tests").hidden = !data.tools || selected !== "atlassian";
  $("jira").hidden = !data.roles.includes("Jira.Read");
  $("confluence").hidden = !data.roles.includes("Confluence.Read");
  $("check").hidden = !data.connected;
  $("link").hidden = data.connected || data.auth !== "oauth";
  $("copy").hidden = !data.endpoint;
  $("retention").textContent =
    "Bis zu 100 eigene Vorgänge · Sitzung bis " +
    new Date(data.until).toLocaleTimeString("de-DE", {
      hour: "2-digit",
      minute: "2-digit",
    }) +
    " Uhr";
  $("total").textContent = data.events.length;
  $("success").textContent = data.events.filter(
    (e) => e.result === "ok",
  ).length;
  $("failed").textContent = data.events.filter((e) => e.result !== "ok").length;
  const buckets = Array.from({ length: 24 }, () => [0, 0]);
  for (const e of data.events) {
    const i = Math.min(
      23,
      Math.max(0, 23 - Math.floor((Date.now() - e.time) / 3600000)),
    );
    buckets[i][e.result === "ok" ? 0 : 1]++;
  }
  const max = Math.max(1, ...buckets.map(([a, b]) => a + b));
  $("chart").replaceChildren();
  for (const [a, b] of buckets) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 16 58");
    svg.setAttribute("preserveAspectRatio", "none");
    const title = document.createElementNS(svg.namespaceURI, "title");
    title.textContent = a + " erfolgreich, " + b + " Fehler oder Ablehnungen";
    svg.append(title);
    let y = 58;
    for (const [v, color] of [
      [a, "var(--mint)"],
      [b, "#dc7844"],
      [a + b ? 0 : max / 16, "#c9dcd5"],
    ]) {
      if (!v) continue;
      const r = document.createElementNS(svg.namespaceURI, "rect");
      const h = (v * 56) / max;
      y -= h;
      for (const [k, val] of Object.entries({
        y,
        width: 16,
        height: h,
        rx: 2,
        fill: color,
      }))
        r.setAttribute(k, val);
      svg.append(r);
    }
    $("chart").append(svg);
  }
  entries();
}
async function refresh() {
  const ticket = ++seq;
  try {
    const r = await fetch("/portal/status", { cache: "no-store" });
    if (!r.ok && r.status !== 401) throw Error();
    const obj = r.ok ? await r.json() : null;
    if (seq !== ticket) return;
    if (obj) {
      const service =
        obj.services.find((s) => s.id === selected) || obj.services[0];
      selected = service?.id;
      data = { ...obj, ...service };
    } else data = null;
    paint();
  } catch {
    if (ticket === seq) {
      data = null;
      paint();
      message("Status nicht erreichbar. Bitte Seite neu laden.");
    }
  }
}
$("history").onclick = () => {
  tools = false;
  entries();
};
$("catalog").onclick = () => {
  tools = true;
  entries();
};
$("filter").onchange = entries;
$("refresh").onclick = () => {
  message();
  refresh();
};
$("copy").onclick = async () => {
  try {
    await navigator.clipboard.writeText(data.endpoint);
    $("copy").textContent = "Adresse kopiert";
  } catch {
    message(data.endpoint);
  }
};
for (const id of ["check", "logout"])
  $(id).onclick = async () => {
    $(id).disabled = true;
    message();
    try {
      const r = await fetch(
        "/portal/" + id + (id === "check" ? "/" + selected : ""),
        { method: "POST" },
      );
      if (!r.ok)
        message(
          r.status === 429
            ? "Bitte warte vor der nächsten Prüfung fünf Sekunden."
            : id === "logout"
              ? "Abmeldung fehlgeschlagen."
              : "Prüfung fehlgeschlagen. Bitte melde dich erneut an.",
        );
      else if (id === "check") tools = true;
      else location.replace("/");
    } catch {
      message("Keine Verbindung zum Portal.");
    } finally {
      await refresh();
      $(id).disabled = false;
    }
  };
async function init() {
  try {
    theme = await (await fetch("/theme")).json();
    apply(document.documentElement, theme);
    const mode = await (await fetch("/mode")).json();
    pilot = mode.pilot;
    $("oidcLogin").hidden = !mode.oidcLogin;
    $("pinToggle").hidden = !(mode.oidcLogin && mode.pinLogin);
    $("pinForm").hidden = !mode.pinLogin || !!mode.oidcLogin;
    $("pinToggle").onclick = () => {
      $("pinForm").hidden = !$("pinForm").hidden;
      $("pinToggle").setAttribute(
        "aria-expanded",
        String(!$("pinForm").hidden),
      );
      $("adminPin").value = "";
      if (!$("pinForm").hidden) $("adminPin").focus();
    };
    $("signin").hidden = !!mode.setupOnly;
    if (mode.setupOnly) {
      $("welcome").textContent = "Administration";
      $("introText").textContent =
        mode.pinLogin || mode.oidcLogin
          ? "Verwalte MCP-Server und passe das Erscheinungsbild von Relay an."
          : "Die Anmeldung wird eingerichtet.";
      $("accessHint").textContent = mode.bridgeEnabled
        ? "Persönliche Anmeldung über Atlassian"
        : "Persönliche Zugänge noch gesperrt";
    }
    $("signin").textContent = pilot
      ? "Mit Atlassian anmelden"
      : "Mit Microsoft anmelden";
    $("hint").textContent = pilot
      ? "Einzeltest · Die Verbindung endet mit deiner Sitzung."
      : "Die Sitzung endet nach 30 Minuten.";
    if (mode.setupOnly)
      $("hint").textContent = mode.bridgeEnabled
        ? "Persönliche Dienste direkt im Chat verbinden. Dieser Zugang dient der Administration."
        : "MCP-Aufrufe bleiben bis zur Einrichtung der Benutzeranmeldung gesperrt.";
    await refresh();
    setInterval(() => {
      if (data && !document.hidden) refresh();
    }, 15000);
  } catch {
    message("Das Portal ist gerade nicht erreichbar.");
  }
}
window.addEventListener("pageshow", (e) => {
  if (e.persisted) refresh();
});
init();
for (const id of ["jira", "confluence"])
  $(id).onclick = async () => {
    $("jira").disabled = $("confluence").disabled = true;
    const status = $(id + "Status");
    status.textContent = "Prüfe …";
    try {
      const r = await fetch("/portal/test/" + id, { method: "POST" });
      status.textContent = r.ok
        ? (await r.json()).answer
        : r.status === 429
          ? "Kurz warten und erneut prüfen"
          : "Prüfung nicht verfügbar";
    } catch {
      status.textContent = "Verbindung unterbrochen";
    } finally {
      $("jira").disabled = $("confluence").disabled = false;
      await refresh();
    }
  };

function apply(el, { accent, font }) {
  const luminance = accent
    .slice(1)
    .match(/../g)
    .reduce((sum, c, i) => {
      const v = parseInt(c, 16) / 255;
      return (
        sum +
        [0.2126, 0.7152, 0.0722][i] *
          (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
      );
    }, 0);
  el.style.setProperty("--mint", accent);
  el.style.setProperty("--on", luminance > 0.179 ? "black" : "white");
  el.style.setProperty("--family", JSON.stringify(font));
}
function preview() {
  $("hex").textContent = $("accent").value.toUpperCase();
  apply($("sample"), { accent: $("accent").value, font: $("family").value });
}
function showDesign(d) {
  $("accent").value = d.accent;
  $("family").value = d.font;
  $("palette").replaceChildren(
    ...(d.choices || []).map((color) => {
      const b = item("button", "");
      b.style.backgroundColor = color;
      b.title = color;
      b.setAttribute("aria-label", color);
      b.onclick = () => {
        $("accent").value = color;
        preview();
      };
      return b;
    }),
  );
  $("fonts").replaceChildren(
    ...(d.families || []).map((f) => item("option", f)),
  );
  preview();
}
$("accent").oninput = $("family").oninput = preview;
$("design").onclick = () => {
  $("info").textContent = "";
  showDesign(theme);
  $("editor").showModal();
};
$("close").onclick = () => $("editor").close();
$("reset").onclick = () => {
  showDesign({ accent: "#bec323", font: "Torus-Regular" });
  $("info").textContent = "Standard in der Vorschau.";
};
async function post(path, values) {
  const r = await fetch("/portal/" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(values),
  });
  if (!r.ok)
    throw Error(
      {
        401: "Bitte erneut anmelden.",
        403: "Keine Berechtigung.",
        400: "Bitte überprüfe deine Eingaben.",
        409: "Kennung vergeben oder Dienst geändert. Bitte aktualisieren.",
        422: "Keine Gestaltung erkannt. Öffentliche HTTPS-Website prüfen oder Werte selbst setzen.",
        429: "Zu viele Versuche. Bitte warte eine Minute.",
      }[r.status] || "Anfrage fehlgeschlagen.",
    );
  return r.status === 204 ? null : r.json();
}
$("scan").onsubmit = async (e) => {
  e.preventDefault();
  $("info").textContent = "Website wird geprüft …";
  const button = $("scan").querySelector("button");
  button.disabled = $("save").disabled = true;
  try {
    const d = await post("design/scan", { url: $("website").value.trim() });
    showDesign({
      ...d,
      accent: d.choices.length ? d.accent : theme.accent,
      font: d.families.length ? d.font : theme.font,
    });
    $("info").textContent =
      d.choices.length +
      " Farben und " +
      d.families.length +
      " Schriften erkannt. Fehlende Werte bleiben unverändert.";
  } catch (err) {
    $("info").textContent = err.message;
  } finally {
    button.disabled = $("save").disabled = false;
  }
};
$("save").onclick = async () => {
  $("save").disabled = true;
  try {
    theme = await post("design/save", {
      accent: $("accent").value,
      font: $("family").value.trim(),
    });
    apply(document.documentElement, theme);
    $("editor").close();
    message("Erscheinungsbild gespeichert.");
  } catch (err) {
    $("info").textContent = err.message;
  } finally {
    $("save").disabled = false;
  }
};
$("tokenForm").onsubmit = async (e) => {
  e.preventDefault();
  const token = $("token").value;
  $("token").value = "";
  try {
    await post("token/" + selected, { token });
    message("Token gespeichert.");
    await refresh();
  } catch (err) {
    message(err.message);
  }
};

$("dismiss").onclick = () => $("guide").close();
$("setup").onclick = async () => {
  try {
    const r = await fetch("/portal/setup");
    if (!r.ok) throw Error();
    const guide = await r.json();
    if (!data?.admin) return;
    $("target").replaceChildren(
      ...guide.services.map((s) => {
        const o = item("option", s.label);
        o.value = s.id;
        return o;
      }),
    );
    $("target").value = guide.services.some((s) => s.id === selected)
      ? selected
      : guide.services[0].id;
    $("target").onchange = () =>
      renderGuide(
        guide,
        guide.services.find((d) => d.id === $("target").value),
      );
    $("target").onchange();
    $("guide").showModal();
    $("guide").scrollTop = 0;
  } catch {
    message("Einrichtung nicht verfügbar. Bitte prüfe deine Adminrolle.");
  }
};
function renderGuide(g, d) {
  const out = $("instructions");
  out.replaceChildren();
  $("copied").textContent = "";
  function address(label, value) {
    const line = item("div", "", "address"),
      copy = item("button", "Kopieren");
    const field = item("input", "");
    field.value = value;
    field.readOnly = true;
    field.setAttribute("aria-label", label);
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(value);
        copy.textContent = "Kopiert";
      } catch {
        field.select();
        copy.textContent = "Markiert";
      }
    };
    line.append(field, copy);
    out.append(item("b", label), line);
  }
  function section(title, open = false) {
    const el = item("details", "");
    el.open = open;
    el.append(item("summary", title));
    out.append(el);
    return el;
  }
  const text = (box, s) => box.append(item("p", s));
  text(
    out,
    "Die Adressen stammen aus PUBLIC_ORIGIN. Bei einem Domainwechsel den Server neu konfigurieren und die Rückrufe bei den Anbietern aktualisieren.",
  );
  address("Server-URL für den MCP-Client", d.endpoint);
  if (d.callback) {
    address("OAuth-Rückruf beim Dienst", d.callback);
    if (d.id === "atlassian") {
      address("Relay-Ursprung für die Domainfreigabe", g.origin);
      text(
        out,
        "In der Atlassian-Administration die Organisation und unter Connectors den MCP-Server wählen. In den Domain-Einstellungen die Relay-Domain für den angegebenen Rückruf freigeben. Bei der OAuth-Registrierung exakt die Rückrufadresse verwenden. Relay kann die Freigabe nicht selbst erteilen oder prüfen.",
      );
    } else
      text(
        out,
        "Den exakten Rückruf beim OAuth-Anbieter registrieren. Die App muss den Authorization-Code-Flow mit PKCE unterstützen.",
      );
  }
  if (g.bridgeEnabled) {
    if (d.clients) {
      for (const [profile, title] of [
        ["local", "Lokale Clients · Cline, Claude Code und Codex"],
        ["web", "Web-Clients · Claude und weitere Anbieter"],
      ]) {
        const setting = d.clients[profile],
          local = profile === "local";
        const box = section(title);
        const active = setting.until > Date.now();
        text(
          box,
          local
            ? "Für Programme mit lokalem OAuth-Rückruf. Die Server-URL oben bleibt eine HTTPS-Adresse. Jedes Konto meldet sich persönlich an."
            : "Nur die exakte HTTPS-Rückrufadresse eines vertrauenswürdigen Anbieters eintragen. Im Client automatische Registrierung (DCR) wählen. Daten können an den Anbieter übertragen werden.",
        );
        let input;
        if (local) {
          const command = item(
            "code",
            "claude mcp add --transport http relay-" + d.id + " " + d.endpoint,
          );
          box.append(command);
          text(
            box,
            "In Cline die Server-URL als Streamable HTTP hinzufügen und OAuth starten. In Claude Code /mcp öffnen und anmelden. Bei Codex die Server-URL als HTTP-Dienst hinzufügen und die Anmeldung starten.",
          );
        } else {
          input = item("input", "");
          input.type = "url";
          input.placeholder = "https://client.example.com/oauth/callback";
          input.setAttribute("aria-label", "HTTPS-Rückruf des Clients");
          input.value = setting.uri || "";
          input.readOnly = setting.enabled;
          box.append(input);
        }
        text(
          box,
          active
            ? "Registrierung offen bis " +
                new Date(setting.until).toLocaleTimeString("de-DE")
            : setting.enabled
              ? "Registrierung geschlossen. Bestehende Clients bleiben zugelassen."
              : "Keine Freigabe.",
        );
        text(
          box,
          "Pro Client-Typ kann jeweils ein Dienst neue Registrierungen annehmen. Im Zeitfenster können sich passende Clients registrieren. Die persönliche Anmeldung bleibt erforderlich.",
        );
        const status = item("p", "");
        status.setAttribute("role", "status");
        const actionButton = (action, label) => {
          const btn = item("button", label);
          btn.type = "button";
          btn.onclick = async () => {
            if (
              action === "revoke" &&
              !confirm(
                "Alle Zugänge dieses Client-Typs für diesen Dienst sperren?",
              )
            )
              return;
            if (
              action === "open" &&
              input &&
              (!input.value || !input.checkValidity())
            ) {
              status.textContent = "Bitte HTTPS-Rückruf eingeben.";
              return;
            }
            btn.disabled = true;
            try {
              d.clients = await post("services/" + d.id + "/clients", {
                profile,
                action,
                uri: input?.value.trim(),
              });
              if ($("target").value === d.id) {
                renderGuide(g, d);
                const next = $("instructions").querySelector(
                  '[data-profile="' + profile + '"]',
                );
                if (next) next.open = true;
              }
            } catch {
              status.textContent =
                "Freigabe fehlgeschlagen. Rückruf und offene Zeitfenster anderer Dienste prüfen.";
            } finally {
              btn.disabled = false;
            }
          };
          box.append(btn);
        };
        box.dataset.profile = profile;
        actionButton(
          active ? "close" : "open",
          active
            ? "Registrierung schließen"
            : "Registrierung 10 Minuten öffnen",
        );
        if (setting.enabled) actionButton("revoke", "Zugänge widerrufen");
        box.append(status);
      }
    }
    if (g.webuiEnabled === false) return;
    address("Verbindungs-ID in Open WebUI", "relay-" + d.id);
    const config = data.directory.find((x) => x.id === d.id);
    address(
      "OAuth-Scopes in Open WebUI",
      config?.write?.length ? "mcp:read mcp:write" : "mcp:read",
    );
    if (config?.write?.length)
      text(
        out,
        "Für Schreibzugriff beide Scopes unter Erweitert eintragen und erneut anmelden. Die persönlichen Rechte beim Dienst bleiben maßgeblich.",
      );
    if (config?.read) {
      const tools = section("Freigegebene Werkzeuge", true);
      text(tools, "Lesen · " + config.read.join(", "));
      text(tools, "Schreiben · " + (config.write.join(", ") || "Deaktiviert"));
    }
    text(
      out,
      "Open WebUI → Integrationen → Werkzeuge → MCP (Streamable HTTP). Server-URL und Verbindungs-ID eintragen, OAuth 2.1 wählen, Client registrieren und speichern. Die Verbindung nur den berechtigten Personen freigeben.",
    );
    text(
      out,
      d.auth === "oauth"
        ? "Im Chat unter + das Werkzeug aktivieren und beim Anbieter anmelden."
        : d.auth === "bearer"
          ? "Im Chat das Werkzeug aktivieren und in Relay das eigene Token hinterlegen."
          : "Im Chat das Werkzeug aktivieren und den Zugang in Relay bestätigen.",
    );
    return;
  }
  if (g.setupOnly) {
    text(
      out,
      "Die Route ist vorbereitet. Die persönliche Anmeldung und die Weiterleitung sind noch gesperrt.",
    );
    const web = section("Open WebUI einrichten", true);
    text(
      web,
      "Einstellungen → Integrationen → Werkzeuge → Konnektoren → Verbindung hinzufügen → MCP (Streamable HTTP). Die Server-URL oben eintragen. Die Admin-PIN bleibt ausschließlich in Relay. Die Verbindung erst nach Einrichtung der Benutzeranmeldung aktivieren.",
    );
    for (const [role, names] of Object.entries(d.grants)) {
      web.append(item("b", role));
      text(web, names.join(", "));
    }
    return;
  }
  const auth = section("1 · Zugriff und Rollen", true);
  text(
    auth,
    d.auth === "oauth"
      ? "Jede Person meldet sich in Relay an und verbindet unter diesem Dienst ihr eigenes Konto."
      : d.auth === "bearer"
        ? "Jede Person hinterlegt in Relay ihr eigenes Dienst-Token. Die Nutzung ist auf maximal 24 Stunden begrenzt."
        : "Der Zieldienst verlangt keine Anmeldung. Relay prüft die Identität und Rollen trotzdem.",
  );
  text(
    auth,
    "Diese Rollen in Entra anlegen und zuweisen. Relay.Admin verwaltet das Erscheinungsbild und sieht die Einrichtung. Dienstzugriff erfordert eine passende Rolle.",
  );
  for (const [role, names] of Object.entries(d.grants)) {
    auth.append(item("b", role));
    text(auth, names.join(" · "));
  }
  const web = section("2 · Open WebUI");
  text(
    web,
    "Als Admin unter Einstellungen → Integrationen → Tools eine Verbindung hinzufügen. In älteren Versionen heißt der Bereich Externe Tools. Je Dienst einen eigenen Eintrag anlegen.",
  );
  text(
    web,
    "Typ MCP (Streamable HTTP) wählen, die Server-URL oben einfügen und den Zugriff auf die berechtigten Gruppen beschränken.",
  );
  text(
    web,
    "Für OAuth 2.1 (Static) eine eigene Client-App in Entra registrieren. Der App den unten angegebenen delegierten Scope geben. Die von Open WebUI angezeigte Redirect-URI bei dieser Client-App hinterlegen. Client-ID und Secret nur in Open WebUI eintragen. Discovery prüfen, Client registrieren und speichern.",
  );
  text(
    web,
    "Bei vorhandener Entra-Anmeldung ist auch OAuth möglich, sofern das persönliche Zugriffstoken für die Relay-API ausgestellt ist und Scope und Rollen enthält. Keinen gemeinsamen Bearer verwenden.",
  );
  const other = section("Andere MCP-Clients");
  text(
    other,
    "Streamable HTTP und die Server-URL verwenden. Mit einem registrierten OAuth-Client ein delegiertes Entra-Zugriffstoken für den Scope unten beziehen und als persönlichen Bearer senden. Den Client-Rückruf in dessen eigener App registrieren. Relay stellt keine Tokens aus.",
  );
  const ids = section("Entra-Adressen und Scope");
  for (const [key, value] of [
    ["Aussteller", g.issuer],
    ["Delegierter Scope", g.scope],
    ["Relay-Webanmeldung", g.identity],
  ]) {
    address(key, value);
    ids.append(out.lastChild.previousSibling, out.lastChild);
  }
  text(
    web,
    "Empfohlene Connection ID für diesen Eintrag ist relay-" +
      d.id +
      ". Bei OAuth 2.1 (Static) lautet der Rückruf für diese ID <WebUI URL>/oauth/clients/mcp:relay-" +
      d.id +
      "/callback. Bei abweichender ID den tatsächlich angezeigten Wert verwenden.",
  );
  if (d.auth === "oauth") {
    const onboarding = section("3 · Persönliches Konto verbinden");
    text(
      onboarding,
      "Im selben Browser vor dem ersten Werkzeugaufruf den folgenden Link öffnen. Mit dem eigenen Organisationskonto anmelden, anschließend beim Dienst anmelden und Zugriff bestätigen. Zurück in Relay die Verbindung prüfen.",
    );
    const link = item("a", d.label + " verbinden", "primary");
    link.href = g.origin + "/connect/" + d.id;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    onboarding.append(link);
    text(
      onboarding,
      "Open WebUI startet bei OAuth 2.1 die Anmeldung bei Entra. Die Freigabe beim Dienst erfolgt separat in Relay. Bei einem fehlenden Konto kann bereits die Werkzeugliste scheitern.",
    );
  }
  const test = section((d.auth === "oauth" ? "4" : "3") + " · Chat testen");
  text(
    test,
    "In Open WebUI einen neuen Chat öffnen und unter + → Tools den Eintrag aktivieren. Bei OAuth 2.1 die persönliche Entra-Anmeldung im selben Browser abschließen. Nach der Rückkehr prüfen, ob das Werkzeug eingeschaltet ist.",
  );
  if (d.id === "atlassian") {
    text(test, "Jira-Test mit Jira.Read");
    text(
      test,
      "Lies mit dem Werkzeug ein für mich sichtbares Jira-Projekt. Zeige Schlüssel und Namen. Frage bei mehreren Sites nach. Erfinde keine Werte.",
    );
    text(test, "Confluence-Test mit Confluence.Read");
    text(
      test,
      "Lies mit dem Werkzeug einen für mich sichtbaren Confluence-Bereich. Zeige Schlüssel und Titel. Melde fehlenden Zugriff ausdrücklich.",
    );
  }
  text(
    test,
    "In Relay die Verbindung prüfen. Danach in einem neuen Chat den Dienst aktivieren, ein freigegebenes Lesewerkzeug aufrufen und den zurückgegebenen Datensatz mit der Quelle vergleichen. Im Verlauf muss ein MCP-Aufruf unter dem eigenen Konto erscheinen. Mit einem zweiten Konto die Trennung prüfen.",
  );
  text(
    test,
    "Bei 401 Anmeldung, Aussteller, Zielgruppe und Scope prüfen. Bei 403 Dienstrolle und erlaubten Ursprung prüfen. Fehlen Werkzeuge, die Freigabeliste mit dem Katalog des Anbieters vergleichen.",
  );
  const more = section("Betrieb und Grenzen");
  text(
    more,
    "Weitere Dienste unter Server anlegen hinzufügen. Server aus RELAY_CONFIG werden in der Konfigurationsdatei gepflegt. Der gewählte Dienst nutzt " +
      (d.transport === "sse" ? "SSE" : "Streamable HTTP") +
      ". Relay vermittelt Werkzeuglisten und Aufrufe. Moderne Clients können freigegebene Skill-Dateien lesen. Allgemeine Ressourcen, Prompts und lokale stdio-Prozesse werden nicht vermittelt.",
  );
  text(
    more,
    "Das Erscheinungsbild gilt für alle. Der persönliche Verlauf zeigt bis zu 100 eigene Vorgänge der letzten 24 Stunden und wird beim Neustart geleert.",
  );
}
$("pinForm").onsubmit = async (e) => {
  e.preventDefault();
  const pin = $("adminPin").value;
  $("adminPin").value = "";
  const btn = e.target.querySelector("button");
  btn.disabled = true;
  try {
    const r = await fetch("/admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin }),
    });
    if (!r.ok)
      throw Error(
        r.status === 429
          ? "Bitte warte eine Minute."
          : "Anmeldung fehlgeschlagen.",
      );
    $("pinError").textContent = "";
    await refresh();
  } catch (err) {
    $("pinError").textContent = err.message;
  } finally {
    btn.disabled = false;
  }
};
function paintAdmin() {
  window.relayStats?.(data);
  const enabled = data.directory.filter((s) => s.enabled).length,
    disabled = data.directory.length - enabled;
  document.querySelector(".pill").textContent =
    enabled +
    (enabled === 1 ? " Dienst" : " Dienste") +
    " aktiviert" +
    (disabled ? " · " + disabled + " deaktiviert" : "");
  $("serverHint").textContent = data.bridgeEnabled
    ? "Persönliche Anmeldung · Änderungen an Diensten oder Rechten erfordern eine erneute Anmeldung."
    : data.setupOnly
      ? "Einrichtungsmodus · Die persönliche Anmeldung und MCP-Aufrufe sind noch gesperrt."
      : "Wähle einen Dienst für die Einrichtung im Client.";
  $("addServer").hidden = !data.canManage;
  $("setup").disabled = !data.directory.some((s) => s.enabled);
  $("serverList").replaceChildren(
    ...data.directory.map((s) => {
      const row = item("div", "", "serverRow"),
        info = item("div", "");
      info.append(
        item("b", s.label),
        item(
          "div",
          s.id === "atlassian"
            ? "Atlassian OAuth"
            : ({
                none: "Ohne Anmeldung",
                oauth: "OAuth",
                bearer: "Bearer-Token",
              }[s.auth] ?? "Anmeldung laut Konfiguration"),
          "note",
        ),
        item("div", data.origin + "/mcp/" + s.id, "note"),
      );
      if (s.read)
        info.append(
          item(
            "div",
            s.read.length +
              " Lesewerkzeuge · " +
              (s.write.length
                ? s.write.length + " Schreibwerkzeuge"
                : "Schreiben aus"),
            "note",
          ),
        );
      row.append(info);
      if (data.canManage) {
        const skills = item("button", "Skills");
        skills.onclick = () => openSkills(s);
        row.append(skills);
      }
      if (s.catalog && data.canManage) {
        const b = item("button", "Berechtigungen");
        b.onclick = () => openRights(s);
        row.append(b);
      }
      if (s.enabled) {
        const b = item("button", "Einrichten");
        b.onclick = () => {
          selected = s.id;
          $("setup").click();
        };
        row.append(b);
      } else row.append(item("span", "Inaktiv", "note"));
      if (s.managed) {
        const edit = item("button", "Bearbeiten");
        edit.onclick = () => openServer(s);
        row.append(edit);
        const toggle = item(
          "button",
          s.enabled ? "Deaktivieren" : "Aktivieren",
        );
        toggle.onclick = async () => {
          toggle.disabled = true;
          try {
            await post("services/" + s.id + "/state", {
              enabled: !s.enabled,
              revision: s.revision,
            });
            message();
            await refresh();
          } catch (e) {
            message(e.message);
          } finally {
            toggle.disabled = false;
          }
        };
        const remove = item("button", "Löschen", "danger");
        remove.onclick = () => {
          deleting = s;
          $("deleteHint").textContent =
            "„" + s.label + "“ mit der Adresse /mcp/" + s.id + " löschen?";
          $("deleteError").textContent = "";
          $("deleteServer").showModal();
        };
        row.append(toggle, remove);
      }
      return row;
    }),
  );
}
function protocolOptions() {
  const http = $("transport").value === "http";
  $("protocolOptions").hidden = !http;
  $("modern").disabled = !http;
  if (!http) $("modern").checked = false;
  $("skills").disabled = !$("modern").checked;
  if ($("skills").disabled) $("skills").checked = false;
  resetDiscovery();
}
$("transport").onchange = $("modern").onchange = protocolOptions;
function previewServer() {
  resetDiscovery();
  const id = $("serverId").value || "…",
    oauth = $("auth").value === "oauth";
  $("routePreview").textContent = data.origin + "/mcp/" + id;
  $("cbPreview").textContent =
    "Rückruf beim Anbieter · " + data.origin + "/oauth/" + id + "/callback";
  $("oauthFields").hidden = !oauth;
  for (const el of $("oauthFields").querySelectorAll("input")) {
    el.disabled = !oauth;
    el.required = oauth && el.id !== "resource";
  }
}
$("serverId").oninput = $("auth").onchange = previewServer;
let editing, deleting, rights;
$("addServer").onclick = () => openServer();
function openServer(s) {
  editing = s;
  $("m365Preset").hidden =
    !!s || !data.bridgeEnabled || data.directory.some((d) => d.id === "m365");
  $("m365Preset").open = false;
  $("m365Form").reset();
  $("m365Error").textContent = "";
  $("m365Callback").textContent =
    "Rückruf · " + data.origin + "/oauth/m365/callback";
  $("serverForm").hidden = false;
  $("serverForm").reset();
  $("serverId").readOnly = !!s;
  $("createTitle").textContent = s ? "Server bearbeiten" : "MCP-Server anlegen";
  $("editHint").hidden = !s;
  if (s)
    for (const [field, value] of Object.entries({
      serverLabel: s.label,
      serverId: s.id,
      upstream: s.url,
      role: s.role,
      toolNames: s.tools.join(", "),
      writeNames: s.writeTools.join(", "),
      writeRole: s.writeRole,
      auth: s.auth,
      transport: s.transport,
      authUrl: s.oauth?.authorize,
      tokenUrl: s.oauth?.token,
      resource: s.oauth?.resource,
      clientId: s.oauth?.clientId,
      scope: s.oauth?.scope,
    }))
      $(field).value = value || "";
  $("modern").checked = !!s?.modern;
  $("skills").checked = !!s?.skills;
  protocolOptions();
  checkWrite();
  $("serverError").textContent = "";
  previewServer();
  $("newServer").showModal();
}
$("m365Preset").ontoggle = () => {
  $("serverForm").hidden = $("m365Preset").open;
};
$("m365Form").onsubmit = async (e) => {
  e.preventDefault();
  $("m365Save").disabled = true;
  $("m365Error").textContent = "Anbieter wird geprüft …";
  try {
    const result = await post("services/m365/register", {
      base: $("m365Origin").value.trim(),
    });
    $("newServer").close();
    selected = "m365";
    message("Registriert · " + result.endpoint);
    await refresh();
  } catch (error) {
    $("m365Error").textContent =
      error.message +
      " Prüfe die öffentliche Basisadresse und die externe MCP-Freigabe in AI Employee.";
  } finally {
    $("m365Save").disabled = false;
  }
};
$("cancelServer").onclick = () => $("newServer").close();
$("deleteServer").close();
$("rights").close();
$("serverForm").onsubmit = async (e) => {
  e.preventDefault();
  const v = (id) => $(id).value.trim();
  const d = {
    id: v("serverId"),
    label: v("serverLabel"),
    transport: v("transport"),
    modern: $("modern").checked,
    skills: $("skills").checked,
    auth: v("auth"),
    url: v("upstream"),
    role: v("role"),
    revision: editing?.revision,
    writeTools: v("writeNames")
      .split(/[,\s]+/)
      .filter(Boolean),
    writeRole: v("writeRole"),
    confirmWrite: $("confirmWrite").checked,
    tools: v("toolNames")
      .split(/[,\s]+/)
      .filter(Boolean),
  };
  if (d.auth === "oauth")
    d.oauth = {
      authorize: v("authUrl"),
      token: v("tokenUrl"),
      scope: v("scope"),
      clientId: v("clientId"),
      resource: v("resource"),
    };
  $("saveServer").disabled = true;
  try {
    const r = await post(
      editing ? "services/" + editing.id + "/update" : "services",
      d,
    );
    $("newServer").close();
    $("deleteServer").close();
    $("rights").close();
    message("Server gespeichert · " + r.endpoint);
    selected = d.id;
    await refresh();
  } catch (err) {
    $("serverError").textContent = err.message;
  } finally {
    $("saveServer").disabled = false;
  }
};
function checkWrite() {
  const enabled = !!$("writeNames").value.trim();
  $("writeDetails").hidden = !enabled;
  $("writeRole").required = $("confirmWrite").required = enabled;
  $("confirmWrite").checked = false;
}
$("writeNames").oninput = checkWrite;
$("cancelDelete").onclick = () => $("deleteServer").close();
$("deleteNow").onclick = async () => {
  $("deleteNow").disabled = true;
  try {
    await post("services/" + deleting.id + "/delete", {
      revision: deleting.revision,
      confirm: deleting.id,
    });
    $("deleteServer").close();
    message("Server gelöscht.");
    await refresh();
  } catch (err) {
    $("deleteError").textContent = err.message;
  } finally {
    $("deleteNow").disabled = false;
  }
};
function openRights(s) {
  rights = s;
  const group = $("rightsGroups");
  group.replaceChildren();
  const seen = new Set(),
    counters = [];
  for (const [role, names] of Object.entries(s.catalog)) {
    const write = role.endsWith(".Write");
    const box = item("fieldset", "", "toolGroup");
    box.append(
      item(
        "legend",
        role.split(".")[0] + (write ? " · Schreiben" : " · Lesen"),
      ),
    );
    const all = item("input", ""),
      title = item("label", "", "grantCheck"),
      count = item("span", ""),
      list = item("div", "", "toolList");
    all.type = "checkbox";
    title.append(all, count);
    box.append(title, list);
    const inputs = [];
    all.onchange = () => {
      for (const input of inputs) input.checked = all.checked;
    };
    counters.push(() => {
      const selected = inputs.filter((i) => i.checked).length;
      all.checked = selected === inputs.length;
      all.indeterminate = selected > 0 && !all.checked;
      count.textContent =
        (all.checked ? "Alle abwählen" : "Alle auswählen") +
        " · " +
        selected +
        " von " +
        inputs.length;
    });
    for (const name of names) {
      if (seen.has(name)) continue;
      seen.add(name);
      const label = item("label", "", "grantCheck"),
        check = item("input", "");
      check.type = "checkbox";
      check.name = write ? "write" : "read";
      check.value = name;
      check.checked = s[check.name].includes(name);
      label.append(check, item("span", name));
      inputs.push(check);
      list.append(label);
    }
    group.append(box);
  }
  group.onchange = () => {
    for (const update of counters) update();
    const selected = [...group.querySelectorAll("input[name=write]:checked")];
    const writes = selected.length > 0;
    $("rightsConsent").textContent =
      selected.length +
      (selected.length === 1 ? " Schreibwerkzeug" : " Schreibwerkzeuge") +
      " für den Direktbetrieb freigeben." +
      (selected.some((input) =>
        /PublicLink|Permissions|RestrictionState/.test(input.value),
      )
        ? " Die Auswahl erlaubt Änderungen an Freigaben oder öffentlichen Links."
        : "");
    $("rightsConfirm").hidden = !writes;
    $("confirmRights").checked = false;
    $("confirmRights").required = writes;
  };
  group.onchange();
  $("rightsError").textContent = "";
  $("rights").showModal();
  $("rights").scrollTop = 0;
}
$("closeRights").onclick = () => $("rights").close();
$("rightsForm").onsubmit = async (e) => {
  e.preventDefault();
  const form = new FormData(e.target);
  if (!form.has("read")) {
    $("rightsError").textContent = "Mindestens ein Lesewerkzeug auswählen.";
    return;
  }
  $("saveRights").disabled = true;
  try {
    await post("services/atlassian/permissions", {
      revision: rights.revision,
      read: form.getAll("read"),
      write: form.getAll("write"),
      confirmWrite: $("confirmRights").checked,
    });
    $("rights").close();
    message("Berechtigungen gespeichert. Bitte erneut anmelden.");
    await refresh();
  } catch (err) {
    $("rightsError").textContent = err.message;
  } finally {
    $("saveRights").disabled = false;
  }
};

let skillSession;
function skillChanges() {
  const count = $("skillList").childElementCount;
  $("skillCount").textContent = count + " von 10 Skills";
  $("addSkill").disabled = count >= 10;
  $("confirmSkills").checked = false;
  $("saveSkills").disabled = true;
  $("skillError").textContent = "";
}
function appendSkill(skill = {}) {
  if ($("skillList").childElementCount >= 10) return;
  const row = $("skillRow").content.firstElementChild.cloneNode(true);
  for (const field of row.querySelectorAll("[name]"))
    field.value = skill[field.name] ?? "";
  row.querySelector("button").onclick = () => {
    row.remove();
    skillChanges();
  };
  $("skillList").append(row);
  skillChanges();
  return row;
}
$("addSkill").onclick = () => appendSkill()?.querySelector("input").focus();
$("skillList").oninput = skillChanges;
$("confirmSkills").onchange = () => {
  $("saveSkills").disabled = !$("confirmSkills").checked;
};
$("closeSkills").onclick = () => $("skillEditor").close();
$("skillEditor").onclose = () => {
  skillSession = null;
  $("skillList").replaceChildren();
  $("skillForm").hidden = true;
  skillChanges();
};
function skillFailure(status) {
  return (
    {
      400: "Namen, Beschreibungen und Anweisungen prüfen.",
      401: "Bitte erneut anmelden.",
      403: "Für diese Aktion fehlen die Rechte.",
      404: "Dieser Dienst ist nicht verfügbar.",
      409: "Der Stand hat sich geändert. Sichere deinen Entwurf und öffne die Skills erneut.",
      413: "Die Anweisungen sind zu lang.",
    }[status] ||
    "Skills konnten nicht verarbeitet werden. Bitte erneut versuchen."
  );
}
async function openSkills(service) {
  $("skillForm").inert = false;
  const session = { path: "/portal/services/" + service.id + "/skills" };
  skillSession = session;
  $("skillTitle").textContent = "Skills · " + service.label;
  $("skillForm").hidden = true;
  $("skillStatus").className = "";
  $("skillStatus").textContent = "Skills werden geladen …";
  $("skillEditor").showModal();
  try {
    const response = await fetch(session.path, { cache: "no-store" });
    if (!response.ok) throw Error(skillFailure(response.status));
    const { skills, revision } = await response.json();
    if (skillSession !== session) return;
    if (!Array.isArray(skills) || skills.length > 10 || revision == null)
      throw Error(skillFailure());
    session.revision = revision;
    $("skillList").replaceChildren();
    for (const skill of skills) appendSkill(skill);
    skillChanges();
    $("skillStatus").textContent = "";
    $("skillForm").hidden = false;
  } catch (e) {
    if (skillSession !== session) return;
    $("skillStatus").className = "bad";
    $("skillStatus").textContent = e.message;
  }
}
$("skillForm").onsubmit = async (e) => {
  e.preventDefault();
  const session = skillSession;
  if (!session || session.saving || !$("confirmSkills").checked) return;
  const skills = [];
  for (const row of $("skillList").children) {
    const skill = {};
    for (const el of row.querySelectorAll("[name]")) {
      if (!el.value.trim()) {
        $("skillError").textContent = "Leere Angaben bitte ergänzen.";
        el.focus();
        return;
      }
      skill[el.name] = el.name === "body" ? el.value : el.value.trim();
    }
    if (skill.name === "jira-lesen") {
      $("skillError").textContent = "Der Name jira-lesen ist reserviert.";
      row.querySelector("input").focus();
      return;
    }
    if (skills.some((s) => s.name === skill.name)) {
      $("skillError").textContent =
        "Jeder Skill benötigt einen eindeutigen Namen.";
      row.querySelector("input").focus();
      return;
    }
    skills.push(skill);
  }
  session.saving = true;
  $("skillForm").inert = true;
  $("skillStatus").textContent = "Skills werden gespeichert …";
  try {
    const result = await fetch(session.path, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        skills,
        revision: session.revision,
        confirm: true,
      }),
    });
    if (!result.ok) throw Error(skillFailure(result.status));
    if (session !== skillSession) return;
    $("skillEditor").close();
    message("Skills gespeichert.");
    await refresh();
  } catch (err) {
    if (session === skillSession) $("skillError").textContent = err.message;
  } finally {
    session.saving = false;
    if (session === skillSession) {
      $("skillStatus").textContent = "";
      $("skillForm").inert = false;
    }
  }
};

let discovery;
function resetDiscovery() {
  discovery?.abort();
  discovery = null;
  $("discovery").hidden = $("transport").value !== "http";
  $("discoveredTools").replaceChildren();
  const personal = $("auth").value !== "none";
  $("discover").disabled = personal && (!editing || data?.pinAdmin);
  $("discoverStatus").className = "";
  $("discoverStatus").textContent = $("discover").disabled
    ? "Geschützte Dienste erfordern eine gespeicherte Verbindung und ein persönlich angemeldetes Entra-Administratorkonto mit Dienstrolle."
    : "";
}
$("upstream").oninput = resetDiscovery;
$("newServer").onclose = resetDiscovery;
function toolNames(field) {
  return $(field)
    .value.split(/[,\s]+/)
    .filter(Boolean);
}
function suggestTool(name) {
  const row = item("div", "", "row");
  row.append(item("span", name));
  for (const [field, label] of [
    ["toolNames", "Lesen"],
    ["writeNames", "Schreiben"],
  ]) {
    const button = item("button", label);
    button.type = "button";
    button.setAttribute("aria-label", name + " zu " + label + " hinzufügen");
    button.onclick = () => {
      if (
        ["toolNames", "writeNames"].some((key) => toolNames(key).includes(name))
      ) {
        $("discoverStatus").textContent =
          "Schon zugeordnet. Zum Umstellen zuerst den bisherigen Eintrag entfernen.";
        return;
      }
      $(field).value = [...toolNames(field), name].join(", ");
      checkWrite();
      $("discoverStatus").textContent = name + " für " + label + " vorgemerkt.";
      row.remove();
    };
    row.append(button);
  }
  return row;
}
$("discover").onclick = async () => {
  if (!$("upstream").reportValidity()) return;
  resetDiscovery();
  const controller = new AbortController();
  discovery = controller;
  $("discover").disabled = true;
  $("discoverStatus").textContent = "Katalog wird abgerufen …";
  try {
    const response = await fetch("/portal/services/discover", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        url: $("upstream").value.trim(),
        transport: $("transport").value,
        auth: $("auth").value,
        modern: $("modern").checked,
        id: editing?.id,
        revision: editing?.revision,
      }),
    });
    if (!response.ok)
      throw Error(
        {
          400: "Zieladresse und Transport prüfen.",
          401: "Bitte erneut anmelden.",
          403: "Keine Berechtigung für diesen Dienst.",
          409: "Dienst wurde geändert. Bitte erneut öffnen.",
          422: "Persönliche Verbindung, Dienstrolle und gespeicherte Zieladresse prüfen.",
          429: "Bitte eine Minute warten.",
        }[response.status] ||
          "Katalog nicht erreichbar. Werkzeugnamen können manuell eingetragen werden.",
      );
    const { tools } = await response.json();
    if (discovery !== controller) return;
    const known = new Set([
      ...toolNames("toolNames"),
      ...toolNames("writeNames"),
    ]);
    const added = tools.filter((name) => !known.has(name));
    $("discoverStatus").textContent =
      tools.length + " erkannt · " + added.length + " noch nicht zugeordnet";
    $("discoveredTools").replaceChildren(...added.map(suggestTool));
  } catch (e) {
    if (discovery !== controller) return;
    $("discoverStatus").className = "bad";
    $("discoverStatus").textContent = e.message;
  } finally {
    if (discovery === controller) $("discover").disabled = false;
  }
};

// Betriebsdaten nur im geöffneten Admin-Dialog halten.
(() => {
  const panel = $("operations"),
    confirm = $("opsConfirm"),
    content = $("opsContent");
  const stamp = (ms) =>
    ms
      ? new Date(ms).toLocaleString("de-DE", {
          dateStyle: "short",
          timeStyle: "short",
        })
      : "ausstehend";
  let ticket = 0;
  panel.onclose = () => {
    ticket++;
    content.replaceChildren();
    $("opsStatus").textContent = "";
  };
  $("opsClose").onclick = () => panel.close();
  $("opsCancel").onclick = () => confirm.close();
  confirm.onclose = () => {
    $("opsTarget").textContent = "";
    $("opsRevoke").onclick = null;
  };
  function ask(s, label) {
    $("opsTarget").textContent = label;
    $("opsRevoke").onclick = async () => {
      confirm.close();
      const seq = ++ticket;
      $("opsStatus").textContent = "Widerruf läuft …";
      content.replaceChildren();
      $("opsReload").disabled = true;
      let message;
      try {
        const response = await fetch("/portal/operations/revoke", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: s.id, confirm: true }),
        });
        message = response.ok
          ? "Sitzung widerrufen."
          : "Widerruf nicht bestätigt. Bitte Sitzungen prüfen.";
      } catch {
        message = "Verbindung unterbrochen. Bitte Sitzungen prüfen.";
      }
      if (ticket === seq) await load(message);
    };
    confirm.showModal();
  }
  async function load(message = "") {
    const seq = ++ticket;
    content.replaceChildren();
    $("opsStatus").textContent = "Lade Betriebsdaten …";
    $("opsReload").disabled = true;
    try {
      const r = await fetch("/portal/operations", { cache: "no-store" });
      if (!r.ok) throw Error();
      const { health: h, sessions, events, actor, direct } = await r.json();
      if (ticket !== seq || !panel.open || !data?.admin) return;
      $("opsStatus").textContent = [
        message,
        h.setup ? "Einrichtung" : direct ? "Direktbetrieb" : "Entra",
        actor,
      ]
        .filter(Boolean)
        .join(" · ");
      const cards = item("div", "", "opsCards");
      function card(label, value, note, warn = false) {
        const box = item("div", "", warn ? "opsWarn" : "");
        box.append(
          item("small", label),
          item("strong", value),
          item("span", note, "note"),
        );
        cards.append(box);
      }
      card(
        "Status",
        h.ready ? "Bereit" : "Prüfung nötig",
        "Start " + stamp(h.started),
        !h.ready,
      );
      card(
        "Sicherung",
        h.backup.enabled ? stamp(h.backup.lastSuccess) : "Inaktiv",
        !h.backup.enabled
          ? "Keine Automatik"
          : h.backup.lastFailure > (h.backup.lastSuccess || 0)
            ? "Letzter Versuch fehlgeschlagen"
            : "Letzter Erfolg",
        h.backup.lastFailure > (h.backup.lastSuccess || 0),
      );
      card(
        "Registrierung",
        h.registrationOpen ? "Offen" : "Geschlossen",
        "Neue OAuth-Clients",
      );
      card(
        "Protokoll",
        h.storage.failed
          ? "Schreibfehler"
          : h.storage.persistent
            ? "Dauerhaft"
            : "Im Speicher",
        h.statsFailed ? "Statistik gestört" : "Statistik verfügbar",
        h.storage.failed || h.statsFailed,
      );
      content.append(
        cards,
        item("h3", direct ? "Sitzungen · " + sessions.length : "Sitzungen"),
      );
      if (!sessions.length)
        content.append(
          item(
            "p",
            h.setup
              ? "Persönliche Zugänge sind noch gesperrt."
              : direct
                ? "Keine aktiven Sitzungen."
                : "Die Sitzungsverwaltung erfolgt über Entra.",
            "note",
          ),
        );
      for (const s of sessions) {
        const label = s.service + " · " + s.id.slice(0, 8);
        const row = item("div", "", "opsRow"),
          meta = item("div", "");
        meta.append(
          item("strong", label),
          item("div", stamp(s.created) + " bis " + stamp(s.expires), "note"),
        );
        const revoke = item("button", "Widerrufen", "danger");
        revoke.setAttribute("aria-label", label + " widerrufen");
        revoke.onclick = () => ask(s, label);
        row.append(
          meta,
          item("span", s.write ? "Lesen und Schreiben" : "Lesen"),
          revoke,
        );
        content.append(row);
      }
      content.append(item("h3", "Adminprotokoll"));
      if (!events.length)
        content.append(item("p", "Noch keine Änderungen.", "note"));
      for (const e of events) {
        const row = item("div", "", "opsRow"),
          meta = item("div", "");
        meta.append(
          item("strong", [e.action, e.service].filter(Boolean).join(" · ")),
          item(
            "div",
            e.actor + (e.target ? " · Vorgang " + e.target : ""),
            "note",
          ),
        );
        const ok = e.status >= 200 && e.status < 300;
        row.append(
          meta,
          item("span", stamp(e.time), "note"),
          item(
            "span",
            ok ? "Erfolgreich" : e.status ? "Fehler " + e.status : "Offen",
            ok ? "" : "opsWarn",
          ),
        );
        content.append(row);
      }
    } catch {
      if (seq === ticket) {
        content.replaceChildren();
        $("opsStatus").textContent =
          "Betriebsdaten nicht verfügbar. Bitte erneut laden.";
      }
    } finally {
      if (seq === ticket) $("opsReload").disabled = false;
    }
  }
  $("operationsButton").onclick = () => {
    panel.showModal();
    load();
  };
  $("opsReload").onclick = () => load();
})();
