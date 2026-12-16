# Geführte Erstinstallation

Auf einem Linux-Server mit Python 3 ab 3.8, Docker Engine und Compose v2 im Relay-Projektordner ausführen. Für einen vorhandenen Checkout beide Dateien install.sh und install.py neben compose.yaml kopieren. Das Skript benötigt ein interaktives Terminal, Docker-Zugriff sowie UID 1000 oder root.

```sh
sh install.sh
```

1. Für den Betrieb ohne Open WebUI bei der zweiten Adresse `-` eingeben und nach dem Start statt der WebUI-Schritte die [Clientfreigabe](BETRIEB.md#weitere-clients) nutzen. Für den Betrieb mit Open WebUI die öffentlichen HTTPS-Adressen von Relay und Open WebUI ohne Unterpfad eingeben. Beispielwerte sind https://relay.example.com und https://chat.example.com.
2. Im Passwortmanager eine zufällige PIN mit 12 bis 32 Ziffern erzeugen. Zweimal verdeckt eingeben. Der Assistent erzeugt den Zustandsschlüssel und speichert ihn mit der PIN in .env mit Modus 0600. Die Datei getrennt und verschlüsselt sichern.
3. Installation bestätigen. Der Assistent baut das Image. Für die optionale Atlassian-Anbindung zuerst die angezeigte Rückrufadresse in der Organisation zulassen. MCP-Ursprung und OAuth-Ursprung aus der freigegebenen Anbieter-Konfiguration ohne Pfad eingeben. Der Assistent ergänzt /v2/mcp und ruft nach Bestätigung register.js im Container auf. Bei einem Registrierungsfehler den Anbieter und den geschützten Arbeitsordner prüfen, keine zweite Registrierung auf Verdacht.
4. Reverse-Proxy mit TLS auf 127.0.0.1:17321 konfigurieren. Den externen Host-Header erhalten. Den Administrationszugriff auf berechtigte Netze beschränken. Die öffentliche Relay-Adresse mit /health prüfen. Anmeldung an der Relay-Adresse mit der selbst gewählten PIN.
5. In Open WebUI die private MCP-Verbindung mit Streamable HTTP und OAuth 2.1 vorbereiten. Für Atlassian die Adresse https://relay.example.com/mcp/atlassian und die ID relay-atlassian nutzen. Für M365 zuerst den Dienst in Relay einrichten. Die M365-Vorlage gibt es ab Version 0.7.0. Dann https://relay.example.com/mcp/m365 und die ID relay-m365 verwenden. Die Beispieldomain ersetzen.

Erst wenn der Dialog „Client registrieren“ bereitsteht, im Projektordner ausführen.

```sh
sh install.sh --register
```

Der Assistent startet Relay zweimal neu. Das unterbricht laufende Anmeldungen. In Open WebUI registrieren und speichern, dann im Terminal Enter drücken. Nach 180 Sekunden Wartezeit oder bei normalem Abbruch wird die Registrierung wieder geschlossen. Die Prüfung kontrolliert den lokalen Direktbetrieb und das geschlossene Registrierungsfenster.

```sh
sh install.sh --check
```

Bei Stromausfall oder hartem Abbruch während der Registrierung die Grundkonfiguration mit RELAY_REGISTRATION_OPEN=false prüfen und mit docker compose -f compose.yaml up -d --force-recreate relay wiederherstellen. Danach erneut prüfen.

## Bestehende Installation

Bei einer vorbereiteten .env fragt der Assistent nach der Übernahme. Er sichert die Datei unter .env.backup-… und übernimmt gültige Adressen, PIN und Zustandsschlüssel. Ein leerer Datenordner ist zulässig. Bei aktiven Sonderoptionen, vorhandener .env.rovo, gefülltem Datenordner oder Installationsmarkierung bricht er ab. Bestehende Daten und Schlüssel beibehalten. Bei einem abgebrochenen Build nach erfolgreicher Konfiguration die Ursache beheben und mit docker compose -f compose.yaml up -d --build relay fortsetzen. Die Option --register ist für Installationen mit Assistent vorgesehen. Für manuelle Installationen gilt SCHNELLSTART.md. Keine bestehende Installation mit dem Assistenten aktualisieren.

## Startfehler beim Öffnen von pending.js

Bei EACCES für /app/pending.js kann ein restriktiver Checkout Dateien mit Modus 0600 ins Image übernommen haben. Das korrigierte Dockerfile setzt die Leserechte der Anwendungsdateien und prüft sie als node. Im Ordner mit der vorhandenen Konfiguration das aktualisierte Image bauen und den Dienst neu starten.

```sh
docker compose build relay && docker compose up -d --no-build --force-recreate relay && sh install.sh --check
```

Die bestehende .env und relay-data beibehalten. Die OAuth-Registrierung bleibt erhalten.
