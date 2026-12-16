# Relay

**Neuinstallation unter Linux** · Im Projektverzeichnis `sh install.sh` starten. [Installationsassistent und Voraussetzungen](INSTALLATION.md)

Relay verbindet Open WebUI mit MCP-Servern. Jeder Dienst erhält eine eigene Adresse wie `/mcp/atlassian` oder `/mcp/wissen`. Die Administration legt die erlaubten Werkzeuge fest. Wer im Chat einen OAuth-Dienst nutzt, meldet sich mit dem eigenen Konto beim Anbieter an.

[Installation und erster Chat](SCHNELLSTART.md) · [Betrieb und Sicherheit](BETRIEB.md) · [Backup und Wiederherstellung](BACKUP.md) · [Abnahme](#abnahme)

![Relay-Administration mit Dienstadressen und der Nutzungsstatistik](docs/images/uebersicht.png)

*Die Screenshots stammen aus einer lokalen Relay-Instanz mit Beispieldaten. Sie enthalten keine produktiven Verbindungen.*

## Microsoft 365 ab 0.7.0

Im Direktbetrieb unter **Server anlegen → Microsoft 365 über AI Employee einrichten** die öffentliche HTTPS-Basisadresse eingeben. Relay prüft die OAuth-Metadaten und registriert einen eigenen öffentlichen Client mit PKCE. Die Vorlage schaltet fünf Lesewerkzeuge für Mail, Kalender und persönliche Teams-Chats frei. Bereits angelegte Dienste bleiben unverändert.

[Einrichtung, Berechtigungen und Chat-Test](M365.md)

## Betrieb ab 0.6.0

Unter **Administration → Betrieb** stehen der Sicherungsstatus, die Clientregistrierung, aktive MCP-Sitzungen im Direktbetrieb und die letzten Änderungen an der Konfiguration. Zum Widerruf anhand von Dienst, Kurzkennung und Startzeit die Sitzung prüfen und die Aktion bestätigen. Eine Person kann mehrere Sitzungen besitzen.

![Betriebsansicht mit Beispielsitzungen und Adminprotokoll](docs/images/betrieb.png)

- [Persönliche Admin-Anmeldung über OIDC](OIDC.md) nutzt eine explizite Liste erlaubter Konten. Die optionale Notfall-PIN erteilt volle Verwaltungsrechte.
- [Automatische Sicherungen](BACKUP.md) erfordern ein getrenntes Zielverzeichnis und einen eigenen Schlüssel. Sie sind standardmäßig aus.
- [Überwachung und Widerruf](BETRIEB.md#betriebsansicht-und-widerruf) beschreibt die Prüfungen beim Start und die Grenzen der Protokollierung.

## Was ist nachgewiesen?

Im privaten Pilot mit Relay 0.3.0 hat eine Person über Open WebUI ein Testticket erstellt und vor sowie nach einem Neustart zurückgelesen. In einer getrennten Testinstanz mit 0.4.0 wurden beide Clientgenerationen gegen beide Protokollwege eines öffentlichen Dokumentationsdienstes geprüft. Alle vier Kombinationen lieferten Suchergebnisse. Der Skill-Test nutzte einen SDK-Client und einen lokalen Anbieter.

Die nachfolgend beschriebene Version erweitert diesen Pilot. Vor einer Freigabe müssen die Betreiber die neuen Funktionen in ihrer Zielumgebung prüfen. Das gilt besonders für zwei getrennte Konten, Confluence, Schreibzugriff und die Erneuerung nach Ablauf oder Neustart.

## Zwei Protokollversionen an einer Adresse

Ab Version 0.4.0 bedienen dieselben MCP-Adressen ältere Clients über `initialize` und moderne Clients über `server/discover` nach Revision `2026-07-28`. Eine bestehende Verbindung behält ihre Einstellungen. Ein neuer Client braucht einen für ihn zugelassenen Anmeldeweg. Ab 0.7.1 lassen sich [lokale Programme und Web-Clients](BETRIEB.md#weitere-clients) separat freigeben. Der OAuth-Rückruf von Open WebUI bleibt unverändert.

| Gegenstelle | Älterer Client | Moderner Client |
| --- | --- | --- |
| Bestehender Anbieter | Werkzeuge wie bisher | Werkzeuge über Relay |
| Neuer HTTP-Anbieter | Übersetzte Werkzeugliste und Aufrufe | Werkzeuge und optional statische Skills |
| Atlassian-Adapter | Bisherige Freigaben | Dieselben Rechte, zusätzlich Relay-Leseskill bei freigegebenem `getJiraIssue` |

Bei eigenen HTTP-Diensten unter **Server anlegen** oder **Bearbeiten** zuerst **MCP 2026-07-28 beim Anbieter** einschalten, wenn der Anbieter die Revision unterstützt. **Agent Skills weiterreichen** nur für geprüfte Anbieter aktivieren. Beide Optionen sind standardmäßig aus. Änderungen am Dienst erfordern eine neue persönliche Anmeldung. Eine Versionsumstellung wiederholt keine Schreibanfrage.

Der enthaltene [Jira-Leseskill](jira-skill.md) stammt aus Relay. Er beschreibt die schreibgeschützte Ticketabfrage. Er gewährt keine Rechte. Ob ein Client Skills aktiviert, entscheidet der Client. Siehe [Betriebsgrenzen](BETRIEB.md#skills-und-protokollwechsel).

## Welche Anmeldung brauche ich?

| Aufgabe | Zugang |
| --- | --- |
| Server und Werkzeugrechte verwalten, Statistik ansehen | Persönliches Admin-Konto oder aktivierte Admin-PIN |
| Im Chat ein eigenes Projekt lesen | Persönliche Freigabe des verbundenen Dienstes |
| Einen öffentlichen Dienst nutzen | Bestätigung für den gewählten Dienst |
| Eine bestehende Unternehmensanmeldung einbinden | Optionaler [Entra-Betrieb](#alternativer-betrieb-mit-entra) |

Die Admin-PIN gehört ausschließlich ins Relay-Portal. Für die direkte OAuth-Verbindung zwischen Open WebUI, Relay und Atlassian ist keine Entra-App erforderlich.

## Von der Serveradresse zum Chat

1. **Einrichten** beim gewünschten Dienst öffnen. Die Server-URL in die MCP-Verbindung von Open WebUI kopieren.
2. Beim OAuth-Anbieter den angezeigten Rückruf registrieren. Die Organisation muss den Rückruf auch in ihrer Freigabeliste zulassen.
3. In Open WebUI unter **Integrationen → Werkzeuge → Konnektoren** eine Verbindung mit **MCP (Streamable HTTP)** und **OAuth 2.1** anlegen. Die Verbindungs-ID muss zum in Relay hinterlegten Rückruf passen. Für den ersten Test den Zugriff privat lassen.
4. **Client registrieren** und **Speichern** wählen. Relay akzeptiert zugelassene Rückrufe automatisch. Dafür ist kein Terminal nötig. Einzelheiten stehen im [Schnellstart](SCHNELLSTART.md).
5. Im neuen Chat über **+ → Werkzeuge** den Dienst aktivieren. Site und Rechte überprüfen und die persönliche Anmeldung im selben Browser abschließen.

| Adresse | Beispiel für den Atlassian-Adapter |
| --- | --- |
| Server-URL für Open WebUI | `https://relay.example.com/mcp/atlassian` |
| Rückruf von Atlassian zu Relay | `https://relay.example.com/oauth/callback` |
| Rückruf von Relay zu Open WebUI | `https://chat.example.com/oauth/clients/mcp:relay-atlassian/callback` |

![Einrichtung mit getrennten Adressen für MCP-Client und OAuth-Anbieter](docs/images/anbindung.png)

## Server und Werkzeuge verwalten

Unter **Server anlegen** einen Anzeigenamen, eine eindeutige Kennung und die Zieladresse des Anbieters eintragen. Im Beispiel wird aus der Kennung `wissen` die Server-URL `https://relay.example.com/mcp/wissen`. Der zugehörige Eintrag in Open WebUI heißt `relay-wissen`. Bei einem eigenen OAuth-Anbieter lautet der Rückruf `https://relay.example.com/oauth/wissen/callback`.

![Formular zum Anlegen eines MCP-Servers mit der Kennung wissen](docs/images/dienst.png)

- **Transport** · Open WebUI verbindet sich über Streamable HTTP. Für die Gegenstelle unterstützt Relay Streamable HTTP und SSE. Relay übermittelt Werkzeuglisten und Werkzeugaufrufe. Moderne Clients können zusätzlich geprüfte Skill-Dateien abrufen. Lokale stdio-Prozesse, allgemeine Ressourcen und MCP-Prompts werden nicht vermittelt.
- **Anmeldung** · Für frei zugängliche Quellen die öffentliche Variante wählen. Für geschützte Dienste persönliche Tokens oder OAuth mit PKCE verwenden. Keine Zugangsdaten in URLs eintragen.
- **Werkzeuge** · Nur die benötigten Namen freischalten. Bei eigenen Diensten die tatsächlichen Auswirkungen jedes Werkzeugs prüfen. Ein frei gewählter Name oder die Zuordnung zu einer Leseliste garantiert keinen schreibgeschützten Betrieb.
- **Schreiben** · Beim Atlassian-Adapter bleibt Schreiben standardmäßig aus. Für eine Änderung müssen Werkzeugfreigabe, persönliche Zustimmung und Berechtigung im Zielsystem zusammenpassen. Nach einer erweiterten Freigabe erneut anmelden und zunächst ausschließlich an einem freigegebenen Testobjekt prüfen.

### Werkzeuge erkennen

1. **Server anlegen** oder **Bearbeiten** öffnen, den HTTPS-Endpunkt und Streamable HTTP auswählen. Die Protokollversion des Anbieters prüfen.
2. **Werkzeuge erkennen** ruft den Katalog ab. Relay zeigt bisher nicht zugeordnete Namen. Die Erkennung führt keine Werkzeuge aus.
3. Die Wirkung jedes Werkzeugs beim Anbieter prüfen. Jeden gewünschten Namen gezielt dem Lese- oder Schreibzugriff zuordnen. Erst das Speichern ändert die Freigabe.

Mit der Admin-PIN ist die Suche bei öffentlichen Diensten möglich. Bei OAuth und Bearer benötigt die Administration eine passende persönliche Portalverbindung mit Dienstrolle. Der Direktbetrieb per PIN verwendet keine fremden Sitzungen. Dort die Namen für geschützte Anbieter manuell eintragen. Der integrierte Atlassian-Adapter hat einen eigenen Katalog.

### Eigene Skills pro Dienst

In der Serverzeile **Skills → Skill hinzufügen** wählen. Name, Beschreibung und Anweisungen in Markdown eintragen. Vor der Bestätigung den gesamten Stand einschließlich entfernter Skills prüfen. Bis zu zehn eigene Skills pro Dienst sind möglich.

![Anleitung für einen Dienst im Skill-Editor](docs/images/skills.png)

Relay stellt die Anleitung allen für den Dienst berechtigten Personen über die Skills-Erweiterung bereit. Die Einstellungen zur Weiterleitung beim Anbieter bleiben davon unabhängig. Die Anleitung gewährt keine zusätzlichen Rechte. Sie darf keine vertraulichen Angaben enthalten. Ein Client ohne Skills-Unterstützung verwendet weiter die erlaubten Werkzeuge. Für die Abnahme den Katalog im Client neu abrufen und die Datei prüfen.

### Welche Werkzeuge stehen zur Auswahl?

Oben rechts zählt Relay die aktivierten Dienste. Jede Zeile zeigt die freigegebenen Werkzeuge des Dienstes. Ob sich ein Werkzeug tatsächlich nutzen lässt, hängt zusätzlich vom Katalog des Anbieters und den persönlichen Berechtigungen ab.

Unter **Atlassian Cloud → Berechtigungen** lässt sich jede Gruppe durchscrollen, komplett auswählen oder gezielt auf einzelne Aktionen beschränken. Die Zähler umfassen auch Namen aus früheren Serverversionen.

| Gruppe | Standard / verfügbar | Beispiele |
| --- | ---: | --- |
| Jira · Lesen | 6 / 31 | Projekte, Vorgänge, Kommentare, Boards |
| Confluence · Lesen | 9 / 36 | Bereiche, Seiten, Versionsvergleich, Anhänge |
| Jira · Schreiben | 0 / 15 | Vorgänge erstellen, bearbeiten, kommentieren, Status ändern |
| Confluence · Schreiben | 0 / 42 | Inhalte bearbeiten, Seiten verschieben, Anhänge erstellen, Freigaben ändern |

Die gemeinsame Site-Abfrage `getAccessibleAtlassianResources` erscheint einmal unter **Jira · Lesen**. Sie ist auch für die Site-Auswahl bei Confluence nützlich. Der [Werkzeugkatalog im Code](proxy.js) enthält die vollständigen Namen. Sammelwerkzeuge wie `executeWrite` sind beim Atlassian-Adapter ausgeschlossen.

### Wann darf Relay schreiben?

Unter **Atlassian Cloud → Berechtigungen** die benötigten Aktionen einzeln auswählen. Wer nur Jira lesen soll, braucht keine Werkzeuge aus den Confluence-Gruppen. Für den ersten Pilot die beiden Schreibgruppen leer lassen. Wenn die Fachseite etwa das Erstellen von Jira-Vorgängen freigibt, nur `createJiraIssue` aktivieren, die zusätzliche Bestätigung setzen und die Rechte speichern. Für Schreibzugriff muss der Client neben `mcp:read` auch `mcp:write` anfordern. Die aktiven Scopes der Verbindung prüfen, erneut persönlich anmelden und den erweiterten Umfang beim Anbieter kontrollieren. Für den reinen Lesetest genügt `mcp:read`.

![Getrennte Leserechte und ausgeschaltete Schreibwerkzeuge für Jira und Confluence](docs/images/rechte.png)

Bei eigenen Diensten lassen sich unter **Bearbeiten** die Listen für Lese- und Schreibwerkzeuge getrennt pflegen. Die Felder für die Rollen gelten im Entra-Betrieb. Der Entra-Adapter für Atlassian bleibt auf das Lesen beschränkt.

Für einen vorübergehenden Stopp den Dienst deaktivieren. Vor dauerhaften Änderungen Konfiguration und Verbindungen sichern. Eine lokale Löschung ersetzt den Widerruf beim Anbieter nicht.

## Statistik richtig lesen

Unter **Nutzungsstatistik** wählen Administratoren **Heute**, **7 Tage** oder **30 Tage** und filtern nach Dienst und Werkzeug. Relay gruppiert die Zahlen nach UTC-Kalendertagen. Die Tabelle zeigt die Anzahl der Anfragen, Fehler, Ablehnungen und die durchschnittliche Dauer. Die Statistik enthält weder Benutzernamen noch Werkzeugargumente oder Antworten.

Ein **Katalogabruf** fragt nach verfügbaren Werkzeugen. Ein **Werkzeugaufruf** führt eines davon aus. Eine einzige Chatfrage kann mehrere Aufrufe verursachen. Fehler sind in den Versuchen enthalten. Wer einen echten Datenzugriff nachweisen will, vergleicht das Werkzeugergebnis im Chat mit der Quelle.

### Verlauf für ein Werkzeug prüfen

Unter **7 Tage → Atlassian Cloud → listJiraProjects** zeigt jeder Balken die Aufrufe eines Tages. Der Mauszeiger über dem Balken zeigt Datum und Anzahl. Im Beispiel enthalten 119 Aufrufe drei Fehler. Abgelehnte Aufrufe speichert Relay ohne Werkzeugnamen. Für deren Prüfung **Alle Werkzeuge** wählen. Fehlgeschlagene PIN-Anmeldungen gelten für die gesamte Instanz.

![Sieben Tage für listJiraProjects mit drei Fehlern und einer mittleren Dauer von 261 Millisekunden](docs/images/verlauf.png)

Die Anzeige aktualisiert sich alle 15 Sekunden. Bei dauerhafter Speicherung hält Relay die letzten 30 UTC-Kalendertage einschließlich heute vor. Steht unten **Seit dem letzten Start**, laufen die Zähler im Arbeitsspeicher. Bei einer Speicherwarnung das Datenverzeichnis und die Schreibrechte prüfen.

## Backup und Wiederherstellung

Die [Anleitung zur Sicherung](BACKUP.md) beschreibt die Befehle für Sicherung, Prüfung und Wiederherstellung. Dazu die lokale Instanz geordnet stoppen. Das verschlüsselte Archiv enthält die vorhandenen Dateien für Dienste, Erscheinungsbild, Statistik und lokalen OAuth-Zustand. Schlüssel, externe Konfiguration und eine gegebenenfalls verwendete PostgreSQL-Datenbank getrennt sichern.

Für einen Wiederherstellungstest ein neues Verzeichnis verwenden. Den ursprünglichen Datenbestand behalten. Vor der Freigabe den Stand von Berechtigungen und Widerrufen abgleichen und einen persönlichen Lesezugriff prüfen.

## Erscheinungsbild

**Erscheinungsbild → Firmenwebsite → Scannen** liest öffentlich erreichbares HTML und bis zu fünf Stylesheets desselben Ursprungs über HTTPS mit IPv4. Relay führt keine fremden Skripte aus und installiert keine Schriften. Dynamisch geladene Gestaltung kann fehlen. Bei Bedarf Farbe und Schrift manuell wählen. Erst **Übernehmen** speichert die Auswahl für alle. Andere Sitzungen sehen sie beim Neuladen.

![Vorschau einer manuell gewählten Akzentfarbe und Schrift vor dem Speichern](docs/images/design.png)

## Abnahme

| Prüfung | Erwartung |
| --- | --- |
| Jira | Im Chat „Lies ein sichtbares Jira-Projekt und zeige Schlüssel und Namen.“ fragen. Werkzeugergebnis aufklappen und gegen Jira prüfen. |
| Zwei Konten | In zwei getrennten Browserprofilen zuerst ein gemeinsames Projekt lesen. Danach denselben eingeschränkten Schlüssel abfragen. Nur das berechtigte Konto darf Details erhalten. |
| Confluence | Eine bekannte Seite lesen und eine gesperrte Seite prüfen. Bei einem Fehler auch Produktverfügbarkeit, Site und persönliche Berechtigungen prüfen. |
| Schreiben | Ohne Freigabe darf das Werkzeug nicht verfügbar sein. Nach expliziter Zustimmung an einem Testobjekt genau eine Änderung vornehmen und das Ergebnis direkt im Ziel prüfen. |
| Neustart und Ablauf | Erneut aufrufen, Clientregistrierung und Statistik prüfen. Token-Erneuerung bei einem Anbieter mit Refresh-Token kontrollieren. |
| Widerruf | Eine Verbindung widerrufen und erneut testen. Die zweite Person muss unabhängig weiterarbeiten können. |

## Alternativer Betrieb mit Entra

Für eine bestehende Entra-Installation lässt sich `server.js` als separater Einstiegspunkt wählen. Dieser Modus verwendet eine eigene Entra-App, delegierte Zugriffstoken und PostgreSQL. Die direkte Anleitung für OAuth 2.1 mit dynamischer Registrierung gilt ausschließlich für den Direktbetrieb.

1. `RELAY_ENTRYPOINT=server.js` setzen. Einen HTTPS-Ursprung ohne Unterpfad für `PUBLIC_ORIGIN` festlegen. Bei lokalem Start außerhalb von Compose `BIND_ADDRESS` und `RELAY_SERVICES_FILE` festlegen. Node ab 22.22 verwenden, `npm ci --ignore-scripts` und `npm start` ausführen.
2. App für einen Mandanten registrieren. Den Web-Rückruf `/identity/callback`, Zugriffstoken Version 2 und den delegierten Scope `api://<App-ID>/Mcp.Read` einrichten. App-Rollen wie `Jira.Read` und `Confluence.Read` den berechtigten Gruppen zuweisen. `Relay.Admin` separat vergeben. `TENANT_ID`, `APP_ID`, `APP_SECRET` und `IDENTITY_ORIGIN` als geschützte Konfiguration bereitstellen.
3. Eine separate Datenbank mit verschlüsselter Verbindung für `DATABASE_URL` und einen dauerhaft verwahrten `VAULT_KEY` mit 32 zufälligen Bytes in Base64 einrichten. Der Prozess legt `links` und `relay_settings` an. Vor Änderungen sichern.
4. Bei Nutzung des Atlassian-Adapters die Rovo-Konfiguration aus dem [Schnellstart](SCHNELLSTART.md) ergänzen. Im persönlichen Portal das eigene Konto verbinden. Bei mehreren Diensten die passende Server-URL auswählen.
5. In Open WebUI **OAuth 2.1 (Statisch)** mit einer eigenen Client-App, deren Rückruf und dem delegierten Scope konfigurieren. Alternativ die bestehende OAuth-Anmeldung verwenden, falls das persönliche Zugriffstoken an Relay adressiert ist und die erforderlichen Rollen und den Scope enthält.
6. Über **Verbindung prüfen** den Katalog und im Chat einen Datensatz prüfen. Der persönliche Verlauf im Portal umfasst bis zu 100 eigene Vorgänge aus 24 Stunden. Er liegt im Arbeitsspeicher. Die Betriebsprotokolle des Entra-Modus enthalten Identifikatoren, Werkzeug und Ergebnis. Zugriff und Aufbewahrung begrenzen.
7. Zum Trennen mit persönlichem Zugriff `DELETE /mcp/<id>/link` senden. Danach die Zustimmung beim Anbieter widerrufen. Beim Offboarding auch bereits ausgestellte Zugriffstoken berücksichtigen.

### Dienste per Datei bereitstellen

`RELAY_CONFIG` verweist auf eine schreibgeschützt eingehängte JSON-Datei. Diese Dienste in der Datei pflegen und nach Änderungen den Prozess neu starten. Für im Portal angelegte Dienste verwendet Relay die gesonderte Datei `RELAY_SERVICES_FILE`.

```json
[
  {
    "id": "wissen",
    "label": "Wissen",
    "url": "https://docs.example.com/mcp",
    "transport": "http",
    "auth": "none",
    "grants": { "Knowledge.Read": ["search"] }
  }
]
```

Für `oauth` das Objekt `oauth` mit `authorize`, `token`, `clientId`, `scope` und optional `resource` und `secretEnv` ergänzen. `secretEnv` benennt eine geschützte Umgebungsvariable. Keine Geheimnisse in JSON speichern.

### Isolierter Browserpilot

`pilot.js` dient einem separaten, temporären Anmeldetest ohne externe MCP-Freigabe. Der Container bleibt am lokalen Port 17441 gebunden. Die Anmeldung und die Portalverbindungen liegen nur im Prozessspeicher. Der Pilot registriert seinen Client bei jedem Start neu und ist nicht für den regulären Open-WebUI-Betrieb vorgesehen.
