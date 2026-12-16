# Relay

**Einstieg** · [Installation, PIN und erster Dienst](SCHNELLSTART.md)

Die beigefügte Compose-Datei startet im Einrichtungsmodus. Für persönliche MCP-Aufrufe gelten die Voraussetzungen im folgenden Abschnitt.

Persönliches Gateway für MCP-Werkzeuge mit einem eigenen Pfad je Dienst. Der optionale Adapter für Jira und Confluence verwendet Rovo MCP v2. Node 22, PostgreSQL, Streamable HTTP. Kein LiteLLM erforderlich. Der Proxy akzeptiert delegierte Entra-Zugriffstoken und verbindet eine Person über den Browser mit ihrem eigenen Atlassian-Konto. Er ist selbst kein OAuth-Aussteller.

## Einrichtung für den Betrieb mit dem optionalen Rovo-Adapter

1. Einen internen HTTPS-Ursprung wie `https://gateway.example.com` als PUBLIC_ORIGIN reservieren. Genau einen Prozess hinter dem Reverse-Proxy betreiben, nur intern erreichbar. Port 3000 intern über BIND_ADDRESS binden. Keine Anfrageinhalte, Abfrageparameter, Cookies, Tokens oder Callback-URLs protokollieren. Der Proxy begrenzt Anfragen nach direkter Gegenstelle, hinter einem Reverse-Proxy daher auch dort pro Person begrenzen.
2. Entra-App für genau einen Mandanten registrieren. Web-Rückruf `/identity/callback` am öffentlichen Ursprung eintragen. API mit Kennung api:// gefolgt von der App-ID, delegiertem Scope `Mcp.Read` und Zugriffstoken Version 2 konfigurieren. App-Rollen `Jira.Read` und `Confluence.Read` für Benutzer anlegen und den jeweiligen Gruppen zuordnen. MFA und Zugriffsrichtlinien beim Identitätsanbieter konfigurieren. TENANT_ID, APP_ID, APP_SECRET und IDENTITY_ORIGIN (HTTPS-Ursprung des Identitätsanbieters ohne Mandant) über die geschützte Laufzeitumgebung setzen.
3. Nur bei Nutzung von Rovo erforderlich. ROVO_MCP auf die offizielle HTTPS-Adresse mit Pfad /v2/mcp setzen. ROVO_AUTH_ORIGIN unabhängig mit dem freigegebenen Aussteller abgleichen. Nur den Gateway-Ursprung für den Rückruf `/oauth/callback` zulassen. Nach Freigabe einmalig lokal `npm run register` ausführen. Das Skript registriert einen vertraulichen Client mit PKCE über die offiziellen Metadaten und schreibt eine neue Datei .env.rovo mit Modus 0600. ROVO_ID, ROVO_SECRET, ROVO_AUTHORIZE und ROVO_TOKEN in die Laufzeitkonfiguration übernehmen. Alternativ einen bestehenden Client mit diesen Angaben und gegebenenfalls ROVO_SECRET für client_secret_post verwenden. Endpunkte sind ausschließlich durch die Administration konfigurierbar.
4. Eine separate leere Datenbank mit eingeschränktem Dienstkonto bereitstellen. DATABASE_URL mit geschützter Verbindung und VAULT_KEY (zufällige 32 Byte in Base64, dauerhaft im Secret Store) setzen. Beim Start entsteht die Tabellen links und relay_settings. Ohne den passenden Schlüssel sind gespeicherte Verbindungen unlesbar. Vor Änderungen sichern.
5. `npm ci --ignore-scripts` und `npm start`. Der Endpunkt GET /health prüft nur den laufenden Prozess. Alternativ liegt ein Dockerfile ohne veröffentlichte Ports bei.

## Benutzung und Abnahme des Rovo-Adapters

- Im Browser /connect öffnen. Zuerst mit dem eigenen Organisationskonto anmelden, danach nur das eigene Atlassian-Konto verbinden. Die Zuordnung beruht auf der Zustimmung im selben Browser. Ein Abgleich der beiden Verzeichnisidentitäten findet nicht statt.
- Im MCP-Client die Streamable-HTTP-Adresse mit Pfad /mcp konfigurieren. Für den Pilot einen vorab registrierten Client verwenden, der delegierte Entra-Token für diese API besorgt und als Bearer-Header übergibt. Niemals Token in Projektdateien speichern. Die Metadaten unter /.well-known/oauth-protected-resource/mcp verweisen auf den Aussteller. Automatische Clientregistrierung bei Entra und Ein-Klick-Anmeldung aus Editoren sind nicht implementiert.
- Mit zwei Testpersonen und unterschiedlichen Projektberechtigungen prüfen. Ohne Anmeldung HTTP 401 erwarten. Nur Jira.Read darf Jira-Werkzeuge verwenden, nur Confluence.Read die Confluence-Werkzeuge. Gemeinsame Ressourcenabfrage beachten. Pro Person ein freigegebenes Objekt lesen und fehlenden Zugriff auf das jeweils andere prüfen. Einen Schreibaufruf lokal abweisen. Nach Tokenablauf die Erneuerung prüfen. Antworten können vertrauliche Daten enthalten.
- DELETE /mcp/link mit demselben persönlichen Zugriff trennt die lokale Verbindung. Zusätzlich die Zustimmung beim Anbieter widerrufen. Vor dem Austritt die Verbindung trennen, dann Benutzer sperren. Bereits ausgestellte Zugriffstoken können bis zum Ablauf gültig bleiben. Automatisches Offboarding und sofortiger Widerruf fehlen. Vor breiter Nutzung verbindlich klären.
- Das Audit enthält Zeit, Mandanten- und Objekt-ID, Werkzeug und Ergebnisstatus. Zugriff und Aufbewahrung begrenzen. Es enthält keine Werkzeugargumente oder Antworten.

## Entwicklungsstand

Die Positivliste in proxy.js beschränkt direkt aufrufbare Werkzeuge. Für jede Anfrage entsteht eine eigene MCP-Verbindung. AES-256-GCM bindet verschlüsselte Zugangsdaten an die Person. Anmeldevorgänge und Aktualisierungssperren sind pro Prozess gespeichert. Ein Neustart unterbricht laufende Anmeldungen.

Gezielte lokale Prüfungen mit `node --test admin.test.js origin.test.js identity.test.js app.test.js proxy.test.js services.test.js appearance.test.js`. Die Tests nutzen lokal signierte JWTs, eine simulierte Browseranmeldung, eine lokale MCP-Gegenstelle und eine eingebettete PostgreSQL-Variante. Echte Registrierung, Anbieter, externe Datenbank, Container und Editor-Clients sind noch nicht abgenommen.

## Persönliches Portal

Die Startseite unter `/` führt im regulären Betrieb zur Entra-Anmeldung. Nach der Anmeldung verbindet „Konto verbinden“ das persönliche Atlassian-Konto. Die Seite verwendet ein eigenes, serverseitig geprüftes Sitzungscookie. Das Cookie ersetzt keinen MCP-Bearer. Die Sitzung läuft nach 30 Minuten ab. Abmelden beendet die Browsersitzung. Eine dauerhaft gespeicherte Zuordnung bleibt im regulären Betrieb bestehen, bis sie über die API getrennt wird.

- **Verbindung prüfen** fragt den Werkzeugkatalog beim Anbieter ab. Die Liste enthält nur für die Person erlaubte und beim Anbieter verfügbare Werkzeuge.
- **Jira prüfen** und **Confluence prüfen** fordern je einen Eintrag an. Die Oberfläche zeigt den Ausgang, keine Projekt- oder Seiteninhalte. Bei mehreren Sites erfolgt keine automatische Auswahl. Ein 404 kann auf eine fehlende App, einen falschen Standort oder fehlende Rechte hinweisen.
- **Verlauf** zeigt höchstens 100 eigene Vorgänge aus den letzten 24 Stunden, gruppiert nach Stunde. Die Anzeige wird im sichtbaren Tab alle 15 Sekunden aktualisiert. Der Verlauf liegt im Arbeitsspeicher einer Instanz und beginnt nach einem Neustart neu. Auch Verbindungsprüfungen zählen. Die Ereignisse enthalten Zeitpunkt, Werkzeug, Herkunft, Ergebnis und Dauer. Der separate Betriebslog bleibt bestehen.
- **MCP-Adresse kopieren** ist für den regulären Betrieb vorgesehen. Für die Anmeldung des Clients wird weiter ein delegiertes Token benötigt.

### Lokaler Browserpilot

Für einen isolierten Test `node pilot.js` im Container mit ROVO_MCP und ROVO_AUTH_ORIGIN starten. Nur an die lokale Loopback-Adresse des Servers veröffentlichen. Über einen SSH-Tunnel den lokalen Port 17441 auf den gleichnamigen Port des Servers leiten und `http://localhost:17441/` in einem Browser öffnen, der sichere Cookies für localhost unterstützt. Der OAuth-Rückruf ist an diesen Ursprung gebunden. Die Anbieterregistrierung erfolgt einmal pro Prozessstart mit client_secret_post und PKCE. Vor Start die Registrierung freigeben lassen.

Der Pilot nutzt nur temporäre Anmeldungen im Arbeitsspeicher und stellt keine externe MCP-Anmeldung bereit. Abmelden beendet die lokale Zuordnung. Wer die erteilte Zustimmung vollständig widerrufen will, entfernt die App zusätzlich beim Anbieter. Jede Sitzung zeigt nur die eigenen Portalaufrufe. Der Pilot braucht weder die produktive Datenbank noch Entra-Zugangsdaten.

## Administration

Die Admin-PIN öffnet die Serververwaltung, die Einrichtungshilfe und das Erscheinungsbild. Im persönlichen Betrieb ist zusätzlich die Entra-App-Rolle `Relay.Admin` möglich. Die PIN gibt keine persönlichen Anmeldungen frei. Eine Dienstrolle ist für die Nutzung separat erforderlich. Ohne Entra-Anmeldung zeigt der isolierte Browserpilot keine Administration. Er akzeptiert ausschließlich öffentliche Zusatzdienste mit der Rolle `Pilot.<id>`.

### Routing und Freigabe

Die externe Adresse einmal in der lokalen `.env` im Projektordner setzen.

```dotenv
PUBLIC_ORIGIN=https://gateway.example.com
```

Ab Node 22.9 laden `npm start` und `npm run register` die optionale Datei. Bereits gesetzte Prozessvariablen haben Vorrang. Bei Docker die Variablen zur Laufzeit über `env_file` oder `--env-file` übergeben. Die Datei bleibt außerhalb des Images. Die Adresse muss für Browser und Clients erreichbar sein. HTTPS-Port bei Bedarf ergänzen. Relay verwendet diese Adresse für alle angezeigten URLs, Metadaten und Rückrufe. Es ignoriert Host- und Forwarded-Header für die Adressbildung. Nach einem Wechsel die Freigabe und Rückrufe bei den Anbietern sowie die Client-URLs anpassen und den Prozess neu starten. Der isolierte Browserpilot behält seine lokale Testadresse.
 Der Reverse-Proxy muss alle Pfade unverändert weiterreichen. Den Ursprung ohne Unterpfad konfigurieren.

| Zweck | Pfad | Eintrag |
| --- | --- | --- |
| MCP-Verbindung | `/mcp/atlassian` oder `/mcp/<id>` | Eigene Server-URL pro Dienst im Client |
| Rovo-OAuth | `/oauth/callback` | Rückruf des registrierten Relay-Clients |
| Weitere OAuth-Dienste | `/oauth/<id>/callback` | Rückruf beim jeweiligen Dienst |
| Relay-Webanmeldung | `/identity/callback` | Web-Rückruf der Relay-App in Entra |
| Client-Anmeldung | Vom Client angezeigte URI | In dessen eigener Entra-App registrieren |

Für Rovo in der Organisationsverwaltung die Relay-Domain unter Connectors beim MCP-Server zulassen. Bei der Clientregistrierung den exakten Rückruf verwenden. Die Domainfreigabe erfolgt separat durch die Organisation. Ein grüner Katalogtest bestätigt keinen Zugriff auf Inhalte. Der bisherige Pfad `/mcp` bleibt ein Alias für den Rovo-Adapter.

### Dienst hinzufügen

`RELAY_CONFIG` verweist auf eine schreibgeschützt eingehängte JSON-Datei. Je Dienst eine eindeutige ID, Anzeigenamen, geprüfte HTTPS-Adresse, Transport, Authentifizierung und Rollen mit expliziten Werkzeugen definieren. Vor Freigabe jedes Werkzeug auf Schreibwirkung und Datenzugriff prüfen. Bei Änderungen den Prozess neu starten. Ohne Rovo mindestens einen weiteren Dienst konfigurieren.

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

- `http` steht für Streamable HTTP, `sse` für ältere SSE-Dienste. Auf Clientseite immer Streamable HTTP wählen. Relay vermittelt Werkzeuglisten und Aufrufe. Keine stdio-Prozesse, MCP-Ressourcen, Prompts oder dauerhaften Sitzungen.
- `none` ausschließlich für frei zugängliche Ziele. `bearer` nimmt pro Person im Portal ein eigenes Token entgegen. Relay nutzt es für höchstens 24 Stunden. Ablauf löscht den Datensatz nicht. Zum Trennen mit persönlichem Zugriff `DELETE /mcp/<id>/link` verwenden.
- `oauth` benötigt im Diensteintrag ein Objekt `oauth` mit `authorize`, `token` (HTTPS-Adressen), `clientId`, `scope` und optional `resource` und `secretEnv` (Name der geschützten Umgebungsvariable). Authorization Code mit PKCE und bei vertraulichen Clients client_secret_post verwenden. Keine Zugangsdaten in URLs oder JSON ablegen. Vor einem Wechsel der Anbieteradresse alte Zuordnungen trennen.
- Im Portal unter **Einrichtung** den Dienst wählen, Rollen prüfen und die Server-URL kopieren. Der Dialog zeigt die Konfiguration. Dienste aus der Datei bleiben dort gepflegt. Weitere Ziele lassen sich mit `RELAY_SERVICES_FILE` direkt im Portal anlegen.

### Open WebUI und weitere Clients

1. Als Administrator unter Einstellungen → Integrationen → Tools (je nach Version Externe Tools) je Dienst eine Verbindung des Typs MCP (Streamable HTTP) hinzufügen. Server-URL einfügen und Gruppen einschränken.
2. Für OAuth 2.1 (Static) eine eigene Client-App in Entra mit delegierter Relay-Berechtigung einrichten. Die angezeigte Open-WebUI-Rückrufadresse in dieser App registrieren. Die Clientdaten nur in Open WebUI hinterlegen. Den Scope aus **Einrichtung → Entra-Adressen und Scope** eintragen. Discovery prüfen, Client registrieren und speichern. Externe WebUI-URL und dauerhaften Verschlüsselungsschlüssel für die Instanz konfigurieren.
3. Alternativ OAuth mit persönlichem SSO-Zugriffstoken verwenden, sofern Zielgruppe, Mandant, Rollen und Scope zur Relay-API passen. Andere registrierte Clients senden ein solches delegiertes Token als Bearer. Keinen gemeinsamen Schlüssel verwenden.
4. Jede Person verbindet im Portal ihr Dienstkonto, prüft den Katalog und aktiviert den Dienst im Chat. Ein erlaubtes Lesewerkzeug ausführen, Inhalt mit Quelle und Zeitpunkt mit persönlichem Verlauf vergleichen. Mit einem zweiten Konto und eingeschränkter Rolle wiederholen. Bei 401 Anmeldung und Tokenziel prüfen, bei 403 Rollen und Ursprung. Die konkrete Clientversion und den Mandanten separat abnehmen.

### Erscheinungsbild

**Erscheinungsbild** öffnen, öffentliche Firmenwebsite eingeben und **Scannen** wählen. Relay liest HTML und bis zu fünf Stylesheets desselben Ursprungs über HTTPS mit öffentlicher IPv4-Adresse. Dynamisch geladene Gestaltung kann fehlen. Der Scan führt keine Skripte aus und installiert keine Schriften. Eine vorgeschlagene Akzentfarbe wählen, Schrift prüfen und bei Bedarf ändern. Nicht installierte Schriften erhalten eine Ersatzschrift. Erst **Übernehmen** speichert Farbe und Schriftname in PostgreSQL. Die Website-Adresse wird nicht gespeichert. Andere Sitzungen übernehmen die Änderung beim Neuladen. Für eine Rückkehr zum Standard **Standard anzeigen** und **Übernehmen** wählen.

### Erster Chat mit dem Rovo-Adapter

1. Im Adminbereich von Open WebUI die externe WebUI-URL prüfen. Unter Integrationen → Tools eine Verbindung mit der ID `relay-atlassian` anlegen. Die Server-URL in Relay unter Einrichtung → Atlassian Cloud kopieren.
2. Streamable HTTP und OAuth 2.1 (Static) wählen. Bei der Entra-Client-App für Open WebUI den Rückruf `https://chat.example.com/oauth/clients/mcp:relay-atlassian/callback` mit der eigenen WebUI-Adresse registrieren. Die tatsächliche Connection ID muss übereinstimmen. Den externen Rückruf des Rovo-Adapters ausschließlich beim Anbieter hinterlegen.
3. Client-ID, Secret der Client-App und delegierten Scope aus der Einrichtung eintragen. Discovery prüfen, Register Client ausführen, speichern und die Gruppe berechtigen.
4. Als Benutzer einen Chat öffnen. Vor dem ersten Katalogabruf in einem weiteren Tab `https://gateway.example.com/connect/atlassian` öffnen. Mit demselben Organisationskonto anmelden, das eigene Atlassian-Konto auswählen, die Site prüfen und den Zugriff bestätigen. Zurück in Relay die Verbindung prüfen. Diese Verknüpfung erfolgt getrennt vom OAuth-Dialog des Chats.
5. Im Chat unter + → Tools den Dienst einschalten. Die persönliche Entra-Anmeldung im selben Browser abschließen. Nach der Rückkehr das aktivierte Werkzeug prüfen. Bei einem früheren Verbindungsfehler nach der Kontoverknüpfung erneut einschalten.
6. Als Test „Lies ein sichtbares Jira-Projekt und zeige Schlüssel und Namen. Frage bei mehreren Sites nach.“ senden. Für Confluence „Lies einen sichtbaren Confluence-Bereich und zeige Schlüssel und Titel.“ verwenden.
7. Werkzeugergebnis im Chat aufklappen, mit der Quelle vergleichen und im Portal den Vorgang mit Herkunft MCP prüfen. Katalogaufruf und Datenabruf unterscheiden. Kein Treffer oder ein grüner Verbindungstest allein bestätigt keinen gelesenen Datensatz.
