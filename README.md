# atlassian-mcp-proxy

Pilot für Jira und Confluence über Rovo MCP v2. Node 22, PostgreSQL, Streamable HTTP. Kein LiteLLM erforderlich. Der Proxy akzeptiert delegierte Entra-Zugriffstoken und verbindet eine Person über den Browser mit ihrem eigenen Atlassian-Konto. Er ist selbst kein OAuth-Aussteller.

## Einrichtung

1. Einen internen HTTPS-Ursprung wie `https://gateway.example.com` als PUBLIC_ORIGIN reservieren. Genau einen Prozess hinter dem Reverse-Proxy betreiben, nur intern erreichbar. Port 3000 intern über BIND_ADDRESS binden. Keine Anfrageinhalte, Abfrageparameter, Cookies, Tokens oder Callback-URLs protokollieren. Der Proxy begrenzt Anfragen nach direkter Gegenstelle, hinter einem Reverse-Proxy daher auch dort pro Person begrenzen.
2. Entra-App für genau einen Mandanten registrieren. Web-Rückruf `/identity/callback` am öffentlichen Ursprung eintragen. API mit Kennung api:// gefolgt von der App-ID, delegiertem Scope `Mcp.Read` und Zugriffstoken Version 2 konfigurieren. App-Rollen `Jira.Read` und `Confluence.Read` für Benutzer anlegen und den jeweiligen Gruppen zuordnen. MFA und Zugriffsrichtlinien beim Identitätsanbieter konfigurieren. TENANT_ID, APP_ID, APP_SECRET und IDENTITY_ORIGIN (HTTPS-Ursprung des Identitätsanbieters ohne Mandant) über die geschützte Laufzeitumgebung setzen.
3. ROVO_MCP auf die offizielle HTTPS-Adresse mit Pfad /v2/mcp setzen. ROVO_AUTH_ORIGIN unabhängig mit dem freigegebenen Aussteller abgleichen. Nur den Gateway-Ursprung für den Rückruf `/oauth/callback` zulassen. Nach Freigabe einmalig lokal `node register.js` ausführen. Das Skript registriert einen öffentlichen PKCE-Client über die offiziellen Metadaten und schreibt eine neue Datei .env.rovo mit Modus 0600. ROVO_ID, ROVO_AUTHORIZE und ROVO_TOKEN in die Laufzeitkonfiguration übernehmen. Alternativ einen bestehenden Client mit diesen Angaben und gegebenenfalls ROVO_SECRET für client_secret_post verwenden. Endpunkte sind ausschließlich durch die Administration konfigurierbar.
4. Eine separate leere Datenbank mit eingeschränktem Dienstkonto bereitstellen. DATABASE_URL mit geschützter Verbindung und VAULT_KEY (zufällige 32 Byte in Base64, dauerhaft im Secret Store) setzen. Beim Start entsteht die Tabelle links. Ohne den passenden Schlüssel sind gespeicherte Verbindungen unlesbar. Vor Änderungen sichern.
5. `npm ci --ignore-scripts` und `npm start`. Der Endpunkt GET /health prüft nur den laufenden Prozess. Alternativ liegt ein Dockerfile ohne veröffentlichte Ports bei.

## Benutzung und Abnahme

- Im Browser /connect öffnen. Zuerst mit dem eigenen Organisationskonto anmelden, danach nur das eigene Atlassian-Konto verbinden. Die Zuordnung beruht auf der Zustimmung im selben Browser. Ein Abgleich der beiden Verzeichnisidentitäten findet nicht statt.
- Im MCP-Client die Streamable-HTTP-Adresse mit Pfad /mcp konfigurieren. Für den Pilot einen vorab registrierten Client verwenden, der delegierte Entra-Token für diese API besorgt und als Bearer-Header übergibt. Niemals Token in Projektdateien speichern. Die Metadaten unter /.well-known/oauth-protected-resource/mcp verweisen auf den Aussteller. Automatische Clientregistrierung bei Entra und Ein-Klick-Anmeldung aus Editoren sind nicht implementiert.
- Mit zwei Testpersonen und unterschiedlichen Projektberechtigungen prüfen. Ohne Anmeldung HTTP 401 erwarten. Nur Jira.Read darf Jira-Werkzeuge verwenden, nur Confluence.Read die Confluence-Werkzeuge. Gemeinsame Ressourcenabfrage beachten. Pro Person ein freigegebenes Objekt lesen und fehlenden Zugriff auf das jeweils andere prüfen. Einen Schreibaufruf lokal abweisen. Nach Tokenablauf die Erneuerung prüfen. Antworten können vertrauliche Daten enthalten.
- DELETE /mcp/link mit demselben persönlichen Zugriff trennt die lokale Verbindung. Zusätzlich die Zustimmung beim Anbieter widerrufen. Vor dem Austritt die Verbindung trennen, dann Benutzer sperren. Bereits ausgestellte Zugriffstoken können bis zum Ablauf gültig bleiben. Automatisches Offboarding und sofortiger Widerruf fehlen. Vor breiter Nutzung verbindlich klären.
- Das Audit enthält Zeit, Mandanten- und Objekt-ID, Werkzeug und Ergebnisstatus. Zugriff und Aufbewahrung begrenzen. Es enthält keine Werkzeugargumente oder Antworten.

## Entwicklungsstand

Die Positivliste in proxy.js beschränkt direkt aufrufbare Werkzeuge. Für jede Anfrage entsteht eine eigene MCP-Verbindung. AES-256-GCM bindet verschlüsselte Zugangsdaten an die Person. Anmeldevorgänge und Aktualisierungssperren sind pro Prozess gespeichert. Ein Neustart unterbricht laufende Anmeldungen.

Gezielte lokale Prüfungen mit `node --test identity.test.js app.test.js proxy.test.js`. Die Tests nutzen lokal signierte JWTs, eine simulierte Browseranmeldung, eine lokale MCP-Gegenstelle und eine eingebettete PostgreSQL-Variante. Echte Registrierung, Anbieter, externe Datenbank, Container und Editor-Clients sind noch nicht abgenommen.
