# Relay im Direktbetrieb

Der [Schnellstart](SCHNELLSTART.md) führt bis zum ersten Jira-Abruf. Dieses Handbuch beschreibt den Betrieb mit `pending.js` und einer einzelnen Instanz. Für den [alternativen Entra-Betrieb](README.md#alternativer-betrieb-mit-entra) gelten andere Anmelde- und Speicherverfahren.

## Start und Wechsel vom Pilot

1. Vor dem Update den bisherigen Stand einschließlich Konfiguration und Schlüsseln [offline sichern](BACKUP.md). Bestehende Dateien erhalten. Eine frühere Registrierung, die nur im Arbeitsspeicher lag, muss Open WebUI nach dem Wechsel einmal neu anlegen.
2. Die eigene `.env` mit [relay.env.example](relay.env.example) abgleichen. Nur der Betrieb erhält Zugriff. Keine Geheimnisse in URLs, Screenshots, Protokolle oder Git übernehmen. Für den Direktbetrieb [OIDC](OIDC.md) oder eine PIN einrichten. Für eine optionale `ADMIN_PIN` 12 bis 32 zufällige Ziffern verwenden. Die PIN berechtigt zur Verwaltung aller Dienste.
3. `PUBLIC_ORIGIN` auf die externe HTTPS-Adresse ohne Unterpfad setzen. Der Reverse-Proxy muss den externen Host und alle Pfade erhalten. Anfragen an den lokalen Port 17321 weiterleiten. Den Adminzugang einschließlich `/portal/` auf berechtigte Netze beschränken. Abfrageparameter, Anmeldeformulare, Cookies und Authorization-Header von der Protokollierung ausschließen.
4. `./relay-data` für die Container-UID 1000 mit Modus 0700 bereitstellen. Für `RELAY_STATE_KEY` einmalig 32 zufällige Bytes als Base64 in einem Passwortmanager erzeugen und separat sichern. Derselbe Schlüssel und derselbe Ursprung müssen nach jedem Neustart verfügbar sein.
5. Ohne `WEBUI_REDIRECT_URI` startet die Administration im Einrichtungsmodus. Für den Direktbetrieb den vollständigen Rückruf der eigenen Open-WebUI-Instanz setzen. Dienste im Portal anlegen. Über `RELAY_CONFIG` geladene Entra-Rollen berechtigen im Direktbetrieb zu keinem Zugriff.

Nach einem Codeupdate das Abbild neu erstellen. Bei reinen Änderungen an der Umgebung genügt das erneute Anlegen des Containers.

```sh
docker compose config --quiet
docker compose up -d --build relay
docker compose ps relay
```

## Verbindungen und Registrierungsfenster

Jeder Dienst hat eine eigene Clientadresse. Unter **Einrichten** die Werte für den jeweiligen Dienst abgleichen.

| Einstellung | Atlassian | Eigener Dienst mit Kennung `wissen` |
| --- | --- | --- |
| MCP-Pfad bei Relay | `/mcp/atlassian` | `/mcp/wissen` |
| Rückruf des OAuth-Anbieters bei Relay | `/oauth/callback` | `/oauth/wissen/callback` |
| Rückruf von Relay bei Open WebUI | Exakter Wert aus `WEBUI_REDIRECT_URI` | Gleicher WebUI-Ursprung mit `/oauth/clients/mcp:relay-wissen/callback` |

Für Atlassian die Domainfreigabe und den OAuth-Client gemäß [Schnellstart](SCHNELLSTART.md#3-relay-bei-atlassian-registrieren) einrichten. Die sechs `ROVO_*`-Werte gehören zusammen. Die Autorisierungs- und Tokenadresse müssen auf dem geprüften `ROVO_AUTH_ORIGIN` liegen. Ohne Atlassian diese Felder leer lassen. Die folgenden drei Schritte betreffen nur Open WebUI.

1. `RELAY_REGISTRATION_OPEN=true` kurzzeitig setzen und `docker compose up -d --force-recreate relay` ausführen. Den Zugriff auf `POST /register` möglichst am Reverse-Proxy auf das WebUI-Backend begrenzen. Während des Fensters kann jeder erreichbare Client mit passendem Rückruf eine Registrierung anfordern.
2. In Open WebUI die Verbindung mit **MCP (Streamable HTTP)** und **OAuth 2.1** registrieren und speichern. Relay akzeptiert pro Registrierung genau einen zum Dienst passenden Rückruf. Pro Minute sind insgesamt höchstens 20 Registrierungsversuche möglich. Unbenutzte Registrierungen verfallen nach 24 Stunden. Nach dem ersten erfolgreichen Codeaustausch bleibt die Registrierung dauerhaft bestehen. Die Obergrenze liegt bei 500 gespeicherten Clients.
3. Sofort wieder `RELAY_REGISTRATION_OPEN=false` setzen und den Container wie in Schritt 1 neu anlegen. Die gespeicherten Clients bleiben erhalten. Erst danach die persönliche Anmeldung im Chat starten. Angefangene Anmeldungen im Browser überstehen einen Neustart nicht.

## Weitere Clients

Im Direktbetrieb ab 0.7.1 unter **Einrichtung** den Dienst wählen. Für lokale Programme die lokale Registrierung öffnen. Für Web-Clients zuerst die exakte HTTPS-Rückrufadresse des Anbieters prüfen und hinterlegen. Je Profil lässt sich ein Dienst gleichzeitig zur Registrierung öffnen. Während der zehn Minuten kann sich jeder erreichbare Client mit passender Adresse registrieren. Den Zugang auf berechtigte Netze beschränken.

- In Cline einen Remote-MCP-Server mit Streamable HTTP anlegen, etwa `https://relay.example.com/mcp/atlassian`. OAuth starten. Der lokale Rückruf hat den Pfad `/mcp/oauth/callback`. Die installierte Version muss einen einzelnen erlaubten Rückruf und PKCE S256 verwenden.
- In Claude Code mit `claude mcp add --transport http relay-atlassian https://relay.example.com/mcp/atlassian` einrichten und über `/mcp` anmelden.
- In Codex mit `codex mcp add relay-atlassian --url https://relay.example.com/mcp/atlassian` hinzufügen und `codex mcp login relay-atlassian` ausführen.

Im Browser Dienst und Rückruf prüfen und persönlich anmelden. Registrierung schließen und einen bekannten Vorgang lesen. Schließen erhält bestehende Verbindungen. Widerrufen sperrt alle Registrierungen des Profils für diesen Dienst. Die PIN bleibt im Portal. Bei lokalen Programmen darf sich der Port zur erneuten Anmeldung ändern. Der Dienst bleibt über HTTPS erreichbar.

## Persönliche Freigabe und Schreiben

Open WebUI verwendet den registrierten Client. Jede Person autorisiert ihre eigene Verbindung. Der Client muss den Autorisierungscode mit PKCE S256 einlösen. Das Browserfenster für die Anmeldung gilt fünf Minuten, der einmalige Code eine Minute.

- **OAuth** · Relay stellt eigene Zugriffstoken für höchstens 30 Minuten aus. Der Client muss bei jeder Erneuerung das neue Tokenpaar speichern. Das alte Paar verliert seine Gültigkeit. Bei einer Erneuerung fordert Relay bei Bedarf auch das Token des Anbieters neu an, damit es die folgende Relay-Laufzeit mit zwei Minuten Puffer abdeckt. Im Direktbetrieb unterscheidet der Container die Meldungen „OAuth erneuert lokal“ und „OAuth erneuert mit Anbieter“. Relay fordert bei Atlassian `offline_access` an. Ohne Refresh-Token des Anbieters endet der Zugriff spätestens mit dessen Zugriffstoken. Auch mit Erneuerung ist spätestens nach 30 Tagen eine neue Anmeldung nötig.
- **Persönliches Bearer-Token** · Die Person gibt ihr Token im Relay-Formular ein. Nur mit einem geprüften Ziel verwenden. Die Freigabe gilt höchstens 24 Stunden, ein früherer Ablauf beim Anbieter bleibt wirksam.
- **Öffentlicher Dienst** · Nach Bestätigung vermittelt Relay den Zugriff ohne persönliche Anmeldung beim Ziel. Nur für frei zugängliche Daten verwenden. Die Freigabe gilt höchstens 24 Stunden.

Für den Lesetest genügt `mcp:read`. Für Änderungen unter **Berechtigungen** oder **Bearbeiten** die einzelnen Schreibwerkzeuge freigeben und bestätigen. In Open WebUI `mcp:read mcp:write` anfordern und die persönliche Verbindung neu autorisieren. Bei Bedarf die im Client gespeicherten Scopes aktualisieren. Nur direkt angebotene und persönlich erlaubte Werkzeuge können funktionieren. Eigene OAuth-Dienste verwenden die hinterlegte Scope-Liste beim Anbieter. Diese auf das notwendige Minimum begrenzen.

Eine Freigabe gilt für die Verbindung. Relay verlangt keine erneute Bestätigung vor jedem einzelnen Schreibaufruf. Für sensible Änderungen eine zusätzliche Freigabe im Client oder Zieldienst vorsehen. Nach einem unklaren Ergebnis vor einer Wiederholung das Ziel prüfen.

Zum Trennen kann der OAuth-Client das aktuelle Zugriffs- oder Refresh-Token über `POST /revoke` widerrufen. Relay entfernt das zugehörige Paar. Beim Offboarding zusätzlich die Freigabe beim Anbieter widerrufen und die Verbindung in Open WebUI entfernen.

## Daten und Wiederanlauf

| Datei im Container | Inhalt |
| --- | --- |
| `/data/services.json` | Im Portal gepflegte Dienste und Werkzeugrechte |
| `/data/appearance.json` | Gespeichertes Erscheinungsbild |
| `/data/usage.json` | Nutzungszahlen der letzten 30 UTC-Kalendertage |
| `/data/skills.json` | Eigene Markdown-Anleitungen je Dienst, ab der ersten Speicherung |
| `/data/oauth.sqlite` | Clientregistrierungen und Verbindungen mit AES-256-GCM-verschlüsselten Datensätzen |

Den Datenordner nur einer laufenden Instanz zuordnen. Bei einem Fehler zum Ursprung oder Schlüssel den Start abbrechen und die ursprünglichen Einstellungen prüfen. Die Datenbank erhalten. Ein Domainwechsel erfordert eine geplante Umstellung von Datenbestand, Rückrufen und Registrierungen. Für Sicherung und Wiederanlauf die [Anleitung mit Prüfschritten](BACKUP.md) verwenden. Die manuelle Sicherung benötigt den separaten `RELAY_BACKUP_KEY` nur im Sicherungsprozess. Mit aktivierter Automatik benötigt auch der Relay-Prozess diesen Schlüssel.

## Funktionsprüfung

Die Beispieladresse ersetzen. Die folgenden Abfragen benötigen keine persönlichen Daten. Die letzte Abfrage prüft bei geschlossenem Registrierungsfenster die Ablehnung einer leeren Anfrage.

```sh
base=https://relay.example.com
curl -fsS "$base/health"
curl -fsS "$base/.well-known/oauth-protected-resource/mcp/atlassian"
curl -sS -o /dev/null -w '%{http_code}\n' -H 'Content-Type: application/json' -d '{}' "$base/register"
```

- **Betriebsmodus** · Direktbetrieb meldet `ready=true` und `mode=bridge`. Im Einrichtungsmodus steht `ready=false` mit `mode=setup`. Die Metadaten müssen die korrekte Dienstadresse und die erwarteten Scopes nennen. Für eigene Dienste die Kennung im Pfad anpassen. Die Registrierung muss geschlossen HTTP 403 liefern.
- **Anmeldung fehlgeschlagen** · Bei `invalid_redirect_uri` die Verbindungs-ID und externe WebUI-Adresse kontrollieren. Bei `invalid_grant` prüfen, ob der Anmeldevorgang abgelaufen ist, sich die Dienstrechte geändert haben oder der Client ein bereits rotiertes Token verwendet.
- **Berechtigungen prüfen** · Die [Abnahme](README.md#abnahme) mit zwei getrennten Browserprofilen durchführen. Ein Ergebnis im Chat mit der Quelle vergleichen. Nur in einem ausdrücklich freigegebenen Testbereich schreiben.
- **Neustart prüfen** · Nach einem Lesetest die [Nutzungsstatistik](README.md#statistik-richtig-lesen) prüfen. Im Wartungsfenster den Container neu starten, den Lesetest ohne erneute Registrierung wiederholen und die Zähler vergleichen. Nach Ablauf des ersten Zugriffstokens erneut lesen. Erneuerung und Widerruf je Verbindung prüfen.

## Skills und Protokollwechsel

Eine Aktualisierung von 0.3.0 auf 0.4.0 erfordert keine Umstellung bestehender Anbieter. Vor dem Austausch die Instanz sichern. Dieselben Dienstdateien, Ursprünge, Schlüssel und Rückrufe beibehalten. Die Protokollauswahl beim Anbieter ist unabhängig von der Clientversion. Im neuen Modus muss der Anbieter die Revision 2026-07-28 über Streamable HTTP unterstützen. Ein inkompatibler Anbieter führt zum Fehler. Ein automatischer Zweitversuch über ein anderes Protokoll könnte eine Änderung doppelt ausführen.

1. Mit einem bisherigen Client die Liste und einen bekannten Lesezugriff nach dem Neustart prüfen. Mit einem aktuellen Testclient die automatische Versionsverhandlung aktivieren. Für den Test einen zulässigen Zugang verwenden. Keine fremden Rückrufe in die WebUI-Registrierung eintragen.
2. Unter derselben Adresse die Antwort auf `server/discover` prüfen. Bei aktivierter Skills-Weiterleitung müssen beim Anbieter `resources` und `io.modelcontextprotocol/skills` ausgewiesen sein. Für den eingebauten Jira-Leseskill genügt die Relay-Freigabe für `getJiraIssue`.
3. Mit `skills/list` den Katalog abfragen. Über `skills/get` das Manifest und über `resources/read` die Datei lesen. Der Client muss die Datei gegen sein Manifest prüfen und über die Freigabe zur Verwendung entscheiden. Den Test mit entzogener Berechtigung wiederholen.
4. Nur statische Manifeste mit kanonischen ASCII-Pfaden unter `skill://` werden weitergereicht. Die Grenze liegt bei 512 Dateien und insgesamt 16 MiB je Manifest. Für Hilfsdateien werden höchstens 16 Katalogseiten durchsucht. Relay prüft Länge und SHA-256 und führt keine Dateien aus. Eine gültige Prüfsumme sagt nichts über die Vertrauenswürdigkeit einer Anweisung aus.
5. Die Option gilt für den gesamten freigegebenen Skill-Katalog des jeweiligen Anbieters. Inhalte eines Skills sind keine Werkzeugfreigabe. Relay unterstützt keine dynamischen Skill-Verzeichnisse, Tasks oder mehrstufigen Rückfragen per `input_required`. Ein vorhandener MCP-Client ohne Skill-Unterstützung erhält weiterhin die erlaubten Werkzeuge.

Grundlagen sind die [MCP-Revision 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28) und die [Skills-Erweiterung in der Beta-Fassung](https://skills.extensions.modelcontextprotocol.io/specification/beta/skills).

## Eigene Skills ab Version 0.5.0

Die lokale Administration speichert die Anleitungen im Datenordner neben der Dienstliste. Nur die Administration darf sie ändern. Jede Änderung erfordert eine Bestätigung und die aktuelle Revision. Bei einem Konflikt den Editor neu öffnen und die Änderungen vergleichen. Wird ein eigener Dienst gelöscht und unter derselben Kennung neu angelegt, übernimmt er keine alten Anleitungen. Beim Bearbeiten des Dienstziels die zugeordneten Anleitungen erneut prüfen. Eine Änderung am Skill selbst erfordert keine neue OAuth-Verbindung.

Der Name besteht aus höchstens 64 Kleinbuchstaben, Ziffern und einzelnen Bindestrichen. Der Name `jira-lesen` ist reserviert. Die einzeilige Beschreibung umfasst höchstens 500 Zeichen, der Markdown-Text höchstens 32.000. Relay erzeugt den YAML-Kopf und das Manifest. Keine Schlüssel oder internen Beispiele in das Formular kopieren. Die Markdown-Texte liegen im Datenverzeichnis im Klartext. Das Verzeichnis und seine Sicherungen müssen entsprechend geschützt sein.

Die Dienstadresse bleibt unverändert. Ein Client mit Skills-Unterstützung sieht eigene Skills auch dann, wenn die Weiterleitung beim Anbieter ausgeschaltet ist. Bei aktivierter Weiterleitung können lokale Anleitungen und freigegebene Anbietereinträge zusammen erscheinen. Lokale Einträge sind dem jeweiligen Dienst zugeordnet. Relay startet weder Skripte noch externe Programme aus Skills.

## Betriebsansicht und Widerruf

1. Vor dem Wechsel von 0.5.0 den Dienst anhalten und [offline sichern](BACKUP.md). Die Sicherung prüfen. Die Daten und den bisherigen Zustandsschlüssel beibehalten. Beim Start versieht Relay bestehende OAuth-Verbindungen mit stabilen zufälligen Sitzungskennungen. Die Aktualisierung erfolgt in einer Transaktion. Bei einer Rückkehr auf die Vorversion einen getrennten Datenordner und eine geprüfte Sicherung verwenden. Seit der Sicherung erteilte oder widerrufene Zugriffe erneut prüfen.
2. Unter **Betrieb** die Sicherung, die Registrierung und das Adminprotokoll prüfen. Die PIN ist ein gemeinsames Konto. Eine Zuordnung zur handelnden Person erfordert die [persönliche Anmeldung](OIDC.md). Das Protokoll hält höchstens 1.000 lokale Einträge vor und zeigt die letzten 100. Gespeichert werden Zeitpunkt, pseudonyme Kennung oder PIN-Zugang, Aktion, Dienst und HTTP-Status. Bei Widerruf kommt eine abgeleitete Vorgangskennung hinzu. Ein offener Eintrag erfordert einen Abgleich mit der Konfiguration. Das lokale Protokoll ist kein manipulationssicheres Archiv.
3. Im Direktbetrieb bezeichnet eine Sitzung eine OAuth-Verbindung zwischen Client und Relay. Die angezeigte Endzeit berücksichtigt die Möglichkeit zur Erneuerung. Den richtigen Eintrag anhand von Dienst, Kurzkennung und Beginn bestimmen. Wenn sich zwei Einträge nicht eindeutig unterscheiden lassen, zunächst mit der betroffenen Person abgleichen. **Widerrufen** sperrt den Zugriff und die Erneuerung für diese Verbindung. Bereits laufende Aufrufe können noch enden. Eine neue Anmeldung bleibt möglich, solange Anbieter und Client sie zulassen. Bei Austritt zusätzlich Konto und Freigabe am Anbieter sperren. Der Widerruf einer MCP-Sitzung beendet keine Portalanmeldung.
4. Überwachung auf HTTP-Status und Antwort von `/health` und `/health/ready` einrichten. Der erste Pfad meldet den Betriebsmodus. Der zweite überwacht lokale Schreibfehler der Statistik und des Adminprotokolls sowie fehlgeschlagene oder überfällige automatische Sicherungen. HTTP 503 erfordert Prüfung. Bei deaktivierter Sicherung oder im Einrichtungsmodus kann die Speicherprüfung dennoch HTTP 200 liefern. Zusätzlich Registrierung, erste erfolgreiche Sicherung und einen echten Leseabruf prüfen. Externe Alarmierung und das Monitoring des freien Speicherplatzes beim Betreiber einrichten.
5. Die Betriebsansicht lädt Daten beim Öffnen und bei manueller Aktualisierung. Änderungen an Servern, Werkzeugrechten, Skills, Erscheinungsbild und Sitzungswiderrufe werden erfasst. Inhalte einzelner Werkzeugaufrufe gehören nicht ins Adminprotokoll.
