# Relay · Pilot für den persönlichen Jira-Lesezugriff

## Ziel und Grenzen

Open WebUI ruft über Relay Werkzeuge mit den persönlichen Berechtigungen des angemeldeten Atlassian-Kontos auf. Die Admin-PIN ist ausschließlich für die Verwaltung. Jira und Confluence sind auf Lesen und Suchen beschränkt. Keine Schreibrechte.

Der direkte Pilot unterstützt im Chat nur den Atlassian-Adapter. Weitere Dienste können im Portal vorbereitet werden. Für deren Weiterleitung ist der separate Betrieb mit Entra und PostgreSQL gemäß README erforderlich. Die konkrete Open-WebUI-Instanz und die jeweilige Site müssen vor Freigabe mit einem echten Konto abgenommen werden.

## 1 · Installation

Docker Compose auf einem Linux-Host und einen eigenen HTTPS-Ursprung hinter einem Reverse-Proxy bereitstellen. Alle Pfade an den lokalen Port 17321 weiterleiten. Den externen Host-Header erhalten. Protokollierung von Abfrageparametern, Cookies und Authorization-Headern deaktivieren. Nur eine Instanz betreiben.

```sh
umask 077
cp -n relay.env.example .env
mkdir -p relay-data
sudo chown 1000:1000 relay-data
chmod 700 relay-data
```

In der lokalen Datei .env PUBLIC_ORIGIN auf die eigene HTTPS-Adresse ohne Unterpfad setzen. ADMIN_PIN mit 16 zufälligen Ziffern aus einem Passwortmanager belegen. Keine echten Werte weitergeben. RELAY_ENTRYPOINT=pending.js beibehalten.

```sh
docker compose up -d --build
```

An der Startseite mit PIN anmelden. Fünf fehlgeschlagene Versuche pro Minute sind pro Instanz erlaubt. Die Sitzung läuft 30 Minuten. Eine PIN-Änderung erfordert eine Neuerstellung des Containers. Im Einrichtungsmodus ist die Weiterleitung gesperrt.

## 2 · Persönliche Anmeldung ohne Entra

1. Unter Einrichtung → Atlassian Cloud den exakten Rückruf kopieren. Die Organisation gibt den Pfad /oauth/callback am Relay-Ursprung in der Domainliste des Atlassian MCP Servers frei.
2. ROVO_MCP auf den offiziellen HTTPS-Endpunkt für Rovo MCP v2 setzen. ROVO_AUTH_ORIGIN mit dem freigegebenen Ursprung des Ausstellers belegen. Bei vorhandenem vertraulichem Client dessen Daten verwenden. Sonst mit Node ab 22.9 einmalig `npm run register` ausführen. Die Datei .env.rovo geschützt verwahren. Die vier ROVO-Werte daraus in .env übernehmen.
3. WEBUI_REDIRECT_URI mit der echten Adresse von Open WebUI und der gewählten Verbindungs-ID setzen. Beispiel für die ID relay-atlassian ist `https://chat.example.com/oauth/clients/mcp:relay-atlassian/callback`.
4. `docker compose up -d --force-recreate` ausführen. GET /health muss den Modus bridge melden. Ohne Bearer muss /mcp/atlassian HTTP 401 liefern.
5. Als Admin in Open WebUI unter Integrationen → Werkzeuge → Konnektoren eine Verbindung hinzufügen. Typ MCP (Streamable HTTP), ID relay-atlassian, URL `https://gateway.example.com/mcp/atlassian` mit eigener Domain und OAuth 2.1 wählen. Client registrieren, Zugriff auf Testpersonen beschränken, speichern.
6. Im neuen Chat über + → Werkzeuge den Dienst einschalten. Im selben Browser bei Atlassian anmelden, Site prüfen und den Lesezugriff bestätigen.

## 3 · Abnahme

„Lies mit dem Jira-Werkzeug ein für mich sichtbares Projekt. Gib den tatsächlichen Projektschlüssel und den Namen aus. Frage bei mehreren Sites nach.“

Das Werkzeugergebnis im Chat aufklappen und gegen Jira prüfen. Unter Administration → Nutzungsstatistik müssen Werkzeugaufrufe zu sehen sein. Katalogabrufe allein reichen nicht. Mit einem zweiten Konto und eingeschränktem Zugriff wiederholen. Confluence separat auf einer Site mit freigeschaltetem Produkt testen.

Der Pilot hält Clientregistrierungen, Anmeldungen und Statistik im Arbeitsspeicher. Nach einem Neustart in Open WebUI den Client neu registrieren und erneut anmelden. Persönliche Sitzungen laufen spätestens nach 30 Minuten aus. Kein automatischer Refresh im Direktmodus. Diese Version ist für einen begrenzten Test vorgesehen.

## 4 · Weitere Dienste

Unter Server anlegen Name, eindeutige Kennung, öffentliche HTTPS-Zieladresse, Transport, Authentifizierung, Rolle und erlaubte Werkzeugnamen eintragen. Im Portal angelegte Dienste können deaktiviert und erneut aktiviert werden. Das Verzeichnis relay-data sichert die Konfiguration. Interne Ziele und vertrauliche OAuth-Clients über die geschützte Betreiberkonfiguration im regulären Betrieb einrichten. Für den Wechsel zum Entra-Betrieb siehe README. Das Erscheinungsbild im Pilot liegt in relay-data, im Entra-Betrieb in PostgreSQL.
