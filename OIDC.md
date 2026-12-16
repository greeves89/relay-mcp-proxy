# Persönliche Anmeldung für die Relay-Administration

Im [Direktbetrieb](SCHNELLSTART.md) kann jede freigegebene Person mit ihrem eigenen Identitätskonto ins Adminportal. Alle freigegebenen Konten erhalten die Rolle `Relay.Admin`. Für Zugriffe auf MCP-Dienste bleibt die jeweilige persönliche Anmeldung erforderlich.

## Anbindung einrichten

1. Einen vertraulichen Webclient beim Identitätsanbieter anlegen. Authorization Code mit PKCE S256, Scope `openid` und Rückgabe per GET aktivieren. Als exakte Rückrufadresse `https://relay.example.com/admin/oidc/callback` mit der eigenen Relay-Domain eintragen. Im Reverse-Proxy die Pfade unter `/admin/` weiterleiten. Query-Parameter, Cookies und Authorization-Header aus Protokollen ausschließen.
2. Den festen HTTPS-Issuer für den gewünschten Mandanten wählen. Relay liest dessen `/.well-known/openid-configuration` und verlangt für Anmeldung, Token und Schlüssel denselben HTTPS-Ursprung wie beim Issuer. Weiterleitungen beim Abruf sind gesperrt. Unterstützt werden `client_secret_basic` und `client_secret_post` sowie ID-Tokens mit RS256, ES256 oder PS256 und genau diesem Client als einziger Audience.
3. Die stabilen `sub`-Werte der Administratoren für genau diesen Client beim Identitätsanbieter ermitteln. Die Werte können sich je Client unterscheiden. E-Mail-Adressen, Rollen und Gruppennamen dienen hier nicht zur Identifikation. Mehrfaktor-Authentifizierung beim Identitätsanbieter vorgeben.
4. Die folgenden Variablen in der geschützten Laufzeitumgebung setzen. Alle Beispiele sind Platzhalter.

| Variable | Wert |
| --- | --- |
| `PUBLIC_ORIGIN` | `https://relay.example.com` |
| `RELAY_OIDC_ISSUER` | `https://login.example.com/tenant` exakt wie im Issuer-Claim |
| `RELAY_OIDC_CLIENT_ID` | Kennung des vertraulichen Webclients |
| `RELAY_OIDC_CLIENT_SECRET` | Geheimnis des Webclients aus dem Secret-Store |
| `RELAY_OIDC_ADMIN_SUBS` | JSON-Array, in der Compose-Umgebungsdatei etwa `'["subject-a","subject-b"]'` |
| `ADMIN_PIN` | Optionaler Notzugang aus 12 bis 32 zufälligen Ziffern |

Ohne die vier OIDC-Variablen bleibt OIDC aus. Teilweise gesetzte Werte oder eine leere Freigabeliste verhindern den Start. Änderungen an der Laufzeitumgebung erfordern das erneute Erstellen des Relay-Containers. Die optionale PIN gewährt ebenfalls volle Administration und umgeht die Anmeldung beim Identitätsanbieter. Nach erfolgreicher Abnahme kann sie entfernt werden. Einen sicheren Weg zum Wiederherstellen der Konfiguration bereithalten.

## Abnahme und Betrieb

- In einem privaten Browserfenster `https://relay.example.com/admin/oidc` öffnen und mit einem freigegebenen Konto anmelden. Nach dem Rückruf muss die Administration erscheinen.
- In einer unabhängigen Browsersitzung mit einem nicht freigegebenen Konto testen. Erwartet wird HTTP 403. Nach Abmeldung muss `/portal/status` ohne Sitzung HTTP 401 liefern.
- Ein Loginversuch ist fünf Minuten gültig und an ein Secure-Cookie gebunden. Bei HTTP 400 die Anmeldung im selben Browser erneut beginnen. HTTP 502 beim Start weist auf Probleme mit dem Abruf der Anbieterinformationen hin.
- Die Portalsitzung endet nach 30 Minuten. Eine Sperre beim Anbieter beendet bestehende lokale Sitzungen nicht unmittelbar. Bei sofortigem Entzug den betroffenen Eintrag aus der Freigabeliste entfernen und Relay mit aktualisierter Konfiguration neu starten. Dadurch enden alle lokalen Portalsitzungen. Portalanmeldung und Abmeldung beim Identitätsanbieter sind getrennt.
- Für den lokalen Prüfablauf mit simuliertem Anbieter `node --test admin-oidc.test.js` ausführen. Die Anmeldung beim eigenen Anbieter zusätzlich im Browser abnehmen.
