"use strict";
(() => {
  const panel = document.getElementById("metrics");
  let state;
  function element(type, text, cls) {
    const node = document.createElement(type);
    if (text != null) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  }
  const fmt = new Intl.NumberFormat("de-DE");
  const format = (v) => fmt.format(v);
  const filters = element("div", null, "usageFilters");
  function filter(label) {
    const el = element("select");
    el.setAttribute("aria-label", label);
    el.onchange = paint;
    filters.append(el);
    return el;
  }
  const period = filter("Zeitraum"),
    service = filter("Dienst"),
    tool = filter("Werkzeug");
  period.add(new Option("Heute", "1"));
  period.add(new Option("7 Tage", "7"));
  period.add(new Option("30 Tage", "30"));
  period.value = "7";
  function choices(el, options, title) {
    const current = el.value;
    const values = [["", title], ...options];
    if (
      el.length !== values.length ||
      values.some(
        ([id, name], i) =>
          el.options[i].value !== id || el.options[i].text !== name,
      )
    ) {
      el.replaceChildren(...values.map(([id, name]) => new Option(name, id)));
      el.value = options.has(current) ? current : "";
    }
  }
  const heading = element("div", null, "usageTitle");
  heading.append(element("h2", "Nutzungsstatistik"), filters);
  const content = element("div");
  function card(title, value) {
    const box = element("div");
    box.append(element("strong", value), element("span", title));
    return box;
  }
  function paint() {
    if (!state) return;
    const { today, rows, failed, persistent } = state.statistics;
    const labels = new Map(state.directory.map((d) => [d.id, d.label]));
    for (const r of rows)
      if (r.kind !== "session" && !labels.has(r.service))
        labels.set(r.service, r.service);
    choices(service, labels, "Alle Dienste");
    const selected = (r) => !service.value || service.value === r.service;
    const names = [
      ...new Set(rows.filter((r) => selected(r) && r.tool).map((r) => r.tool)),
    ].sort();
    choices(tool, new Map(names.map((name) => [name, name])), "Alle Werkzeuge");
    const days = Number(period.value);
    const start = Date.parse(today) - (days - 1) * 86400000;
    const timeline = Array.from({ length: days }, (_, i) => ({
      date: new Date(start + i * 86400000).toISOString().slice(0, 10),
      calls: 0,
    }));
    const groups = new Map();
    let lists = 0,
      calls = 0,
      errors = 0,
      denied = 0,
      ms = 0,
      sessions = 0,
      pin = 0;
    for (const r of rows) {
      const index = (Date.parse(r.date) - start) / 86400000;
      if (!timeline[index]) continue;
      if (r.kind === "session" && r.service === "Admin-PIN") {
        pin += r.count;
        continue;
      }
      if (!selected(r)) continue;
      if (r.kind === "session") {
        sessions += r.count;
        continue;
      }
      if (tool.value && r.tool !== tool.value) continue;
      const label =
        r.kind === "list" ? "Werkzeugkatalog" : r.tool || "Unbekannt";
      const key = JSON.stringify([r.service, r.kind, r.tool]);
      const group = groups.get(key) || {
        label,
        service: r.service,
        count: 0,
        errors: 0,
        denied: 0,
        ms: 0,
      };
      for (const n of ["count", "errors", "denied", "ms"]) group[n] += r[n];
      groups.set(key, group);
      if (r.kind === "list") lists += r.count;
      else {
        calls += r.count;
        timeline[index].calls += r.count;
      }
      errors += r.errors;
      denied += r.denied;
      ms += r.ms;
    }
    const body = document.createDocumentFragment();
    if (failed)
      body.append(
        element(
          "p",
          "Speichern fehlgeschlagen. Datenverzeichnis prüfen.",
          "usageFailed",
        ),
      );
    const totals = element("div", null, "usageTotals");
    totals.append(
      card("Werkzeugaufrufe", format(calls)),
      card("Katalogabrufe", format(lists)),
      card("Fehler", format(errors)),
      card("Abgelehnt", format(denied)),
      card(
        "Ø Dauer",
        calls + lists ? format(Math.round(ms / (calls + lists))) + " ms" : "–",
      ),
    );
    body.append(totals);
    if (days > 1 && calls) {
      const chart = element("div", null, "usageChart");
      const max = Math.max(...timeline.map((x) => x.calls));
      for (const day of timeline) {
        const stamp = day.date.slice(8) + "." + day.date.slice(5, 7) + ".";
        const label = stamp + " · " + format(day.calls) + " Aufrufe";
        const col = element("div");
        col.title = label;
        col.setAttribute("aria-label", label);
        col.setAttribute("role", "img");
        const bar = element("div");
        bar.style.height =
          (day.calls ? Math.max(3, (day.calls * 66) / max) : 1) + "px";
        col.append(
          bar,
          element(
            "span",
            days < 10 || day.date === timeline[0].date || day.date === today
              ? stamp
              : "",
          ),
        );
        chart.append(col);
      }
      body.append(
        element("div", "Werkzeugaufrufe pro Tag · UTC", "note"),
        chart,
      );
    }
    if (groups.size) {
      const scroller = element("div", null, "usageScroll");
      scroller.tabIndex = 0;
      const table = element("table");
      table.setAttribute("aria-label", "Aufrufe je Dienst und Werkzeug");
      const header = table.createTHead().insertRow();
      for (const key of [
        "Dienst",
        "Werkzeug",
        "Anfragen",
        "Fehler",
        "Abgelehnt",
        "Ø Dauer",
      ])
        header.append(element("th", key));
      const tbody = table.createTBody();
      for (const row of [...groups.values()].sort(
        (a, b) => b.count - a.count,
      )) {
        const tr = tbody.insertRow();
        for (const text of [
          labels.get(row.service),
          row.label,
          format(row.count),
          format(row.errors),
          format(row.denied),
          format(Math.round(row.ms / row.count)) + " ms",
        ])
          tr.append(element("td", text));
      }
      scroller.append(table);
      body.append(scroller);
    } else
      body.append(element("p", "Keine MCP-Aufrufe für diese Auswahl.", "note"));
    body.append(
      element(
        "p",
        "Fehlgeschlagene Anmeldungen im Zeitraum · Dienst " +
          format(sessions) +
          " · Admin-PIN (gesamt) " +
          format(pin),
        "note",
      ),
    );
    body.append(
      element(
        "p",
        "UTC-Kalendertage · " +
          (persistent ? "30 Tage Aufbewahrung" : "Seit dem letzten Start") +
          " · Aktualisierung alle 15 Sekunden. Fehler und Ablehnungen sind in den Anfragen enthalten.",
        "note",
      ),
    );
    content.replaceChildren(body);
  }
  window.relayStats = (data) => {
    state = { directory: data.directory, statistics: data.statistics };
    if (heading.parentElement !== panel)
      panel.replaceChildren(heading, content);
    paint();
  };
  new MutationObserver(() => {
    if (panel.hidden) {
      state = null;
      content.replaceChildren();
      service.replaceChildren();
      tool.replaceChildren();
    }
  }).observe(panel, { attributes: true, attributeFilter: ["hidden"] });
})();
