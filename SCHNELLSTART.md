# Relay einrichten und den ersten Jira-Abruf prüfen

**Neuinstallation unter Linux** · Im Projektverzeichnis `sh install.sh` starten. [Installationsassistent und Voraussetzungen](INSTALLATION.md)

Ziel ist eine private MCP-Verbindung in Open WebUI. Eine Testperson meldet sich mit ihrem eigenen Atlassian-Konto an und liest ein Jira-Projekt. Der Direktbetrieb verwendet `pending.js`. Die optionale Variante mit Entra ist in der [README](README.md#alternativer-betrieb-mit-entra) beschrieben.

## 1. Voraussetzungen prüfen

- Einen Linux-Host mit Docker Compose und einen Reverse-Proxy mit eigener HTTPS-Adresse bereitstellen. Auf diesem Host alle Pfade unverändert an den lokalen Port 17321 weiterleiten. Den externen Host-Header erhalten. Protokollierung von Abfrageparametern, Cookies und Authorization-Headern deaktivieren. Den Adminzugang auf berechtigte Netze beschränken.
- Browser und Open-WebUI-Backend müssen Relay erreichen. Relay muss den MCP- und OAuth-Anbieter erreichen. Der Browser muss zur externen Open-WebUI-Adresse zurückkehren können.
- Eine Jira-Testsite, ein sichtbares Testprojekt und eine Person mit Berechtigung zur Domainfreigabe bereithalten. Für getrennte Zugriffstests zusätzlich eine zweite Person mit abweichenden Rechten einplanen.

## 2. Relay starten

Im Projektordner einmalig die Vorlage kopieren und den Datenordner für die Container-UID 1000 vorbereiten. Bei einer bestehenden Installation zuerst die [Sicherungshinweise](BETRIEB.md) beachten.

```sh
umask 077
cp -n relay.env.example .env
mkdir -p relay-data
sudo chown 1000:1000 relay-data
chmod 700 relay-data
```

Die lokale `.env` in einem geschützten Editor bearbeiten. Alle Adressen mit `example.com` sind Platzhalter.

| Variable | Wert |
| --- | --- |
| `PUBLIC_ORIGIN` | `https://relay.example.com` ohne Unterpfad |
| `ADMIN_PIN` | 16 zufällige Ziffern aus einem Passwortmanager oder leer bei konfiguriertem [OIDC](OIDC.md) |
| `RELAY_ENTRYPOINT` | `pending.js` |
| `RELAY_STATE_KEY` | Eigener Schlüssel aus 32 zufälligen Bytes in Base64. Dauerhaft und getrennt vom Datenordner sichern. |
| `RELAY_REGISTRATION_OPEN` | Zunächst `false` |

```sh
docker compose up -d --build
```

Die externe Relay-Adresse öffnen und mit dem freigegebenen persönlichen Konto oder der eingerichteten PIN anmelden. Die PIN dient ausschließlich der Administration. Für den ersten Zugriff unter **MCP-Server → Atlassian Cloud → Einrichten** die drei Adressen prüfen.

![Server-URL, OAuth-Rückruf und Domainfreigabe im Dialog für die Einrichtung](docs/images/anbindung.png)

## 3. Relay bei Atlassian registrieren

1. In der Atlassian-Administration die Organisation der gewünschten Site öffnen. Unter **Connectors → Atlassian MCP server → Domains** den exakten Rückruf `https://relay.example.com/oauth/callback` für die eigene Domain zulassen. Ein Eintrag in der Domainliste und eine OAuth-Clientregistrierung sind zwei separate Schritte.
2. In `.env` den offiziellen Rovo-MCP-v2-Endpunkt mit Pfad `/v2/mcp` als `ROVO_MCP` eintragen. `ROVO_AUTH_ORIGIN` mit dem freigegebenen Ursprung des OAuth-Ausstellers abgleichen.
3. Einen vorhandenen vertraulichen Client mit demselben Rückruf verwenden oder nach Freigabe mit Node ab 22.22 einmalig `npm run register` ausführen. Das Skript erstellt `.env.rovo`. Die Werte für `ROVO_ID`, `ROVO_SECRET`, `ROVO_AUTHORIZE` und `ROVO_TOKEN` in die lokale `.env` übernehmen. Beide Dateien vor unbefugtem Zugriff schützen.
4. In Open WebUI die externe WebUI-URL und einen dauerhaften `WEBUI_SECRET_KEY` prüfen. Für die Verbindungs-ID `relay-atlassian` in Relay `WEBUI_REDIRECT_URI=https://chat.example.com/oauth/clients/mcp:relay-atlassian/callback` mit der eigenen WebUI-Adresse setzen.
5. Die Registrierung mit `RELAY_REGISTRATION_OPEN=true` kurzzeitig öffnen. `docker compose up -d --force-recreate` ausführen. Über die externe Adresse `/health` abrufen und den Betriebsmodus prüfen. Ein anonymer MCP-Aufruf an `/mcp/atlassian` muss HTTP 401 liefern.

## 4. Open WebUI als Client registrieren

Unter **Einstellungen → Integrationen → Werkzeuge → Konnektoren → Verbindung hinzufügen** den Typ **MCP** wählen.

| Feld | Einstellung für den Test |
| --- | --- |
| Name | Atlassian über Relay |
| Verbindungs-ID | `relay-atlassian` |
| Typ | MCP (Streamable HTTP) |
| URL | `https://relay.example.com/mcp/atlassian` |
| Authentifizierung | OAuth 2.1 mit dynamischer Clientregistrierung |
| Zugriff | Privat |

**Client registrieren** wählen, auf **Registriert** warten und **Speichern** anklicken. Die Verbindung erneut öffnen und die Registrierung kontrollieren. Danach `RELAY_REGISTRATION_OPEN=false` setzen und den Container mit `docker compose up -d --force-recreate` neu erstellen. Die Verbindungs-ID beibehalten.

## 5. Ersten Chat testen

1. Im neuen Chat ein Modell mit Werkzeugunterstützung wählen. Unter **+ → Werkzeuge** den Eintrag **Atlassian über Relay** aktivieren. Alternativ die gespeicherte Verbindung öffnen und **OAuth autorisieren** wählen.
2. Im selben Browser bei Atlassian anmelden. Den Relay-Rückruf und die richtige Site prüfen. Zunächst nur Lesen und Suchen freigeben. Nach der Rückkehr in Open WebUI prüfen, ob der Konnektor eingeschaltet ist.
3. Diese Anfrage absenden.

> Lies über Relay ein Jira-Projekt, das ich sehen darf. Gib den tatsächlichen Projektschlüssel und den Namen aus. Frage bei mehreren Sites nach. Falls der Abruf scheitert, zeige den Fehler.

4. Im Chat das Ergebnis des Projektwerkzeugs aufklappen. Projektschlüssel und Namen mit Jira vergleichen. Unter **Nutzungsstatistik** in Relay einen Werkzeugaufruf prüfen. Ein Katalogabruf allein genügt nicht.
5. Die [Abnahmeliste](README.md#abnahme) mit einem zweiten Konto und einer freigeschalteten Confluence-Site abarbeiten. Schreibzugriff separat in einem freigegebenen Testbereich prüfen.

## Wenn der Ablauf stockt

| Beobachtung | Nächster Prüfschritt |
| --- | --- |
| Clientregistrierung abgelehnt | Registrierungsfenster, externe WebUI-URL und Verbindungs-ID abgleichen. |
| Anbieter verweigert den Rückruf | Exakten Rückruf des Dienstes und Domainliste der zuständigen Organisation prüfen. |
| HTTP 401 | Persönliche Anmeldung, Ablauf und gewählten Dienst kontrollieren. |
| HTTP 403 oder fehlendes Werkzeug | Freigaben in Relay, Benutzerrechte beim Anbieter und die von ihm angebotenen Werkzeugnamen vergleichen. |
| HTTP 404 bei Confluence | Site, Produktverfügbarkeit und Zugriff auf den Bereich prüfen. |
| HTTP 503 | Betriebsmodus und eingerichtete Route prüfen. |

Für den Regelbetrieb gelten die Hinweise zu [OAuth, Sicherung und Wiederherstellung](BETRIEB.md).
