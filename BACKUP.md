# Relay sichern und wiederherstellen

Für den lokalen Relay-Datenspeicher mit einer Instanz. Das Werkzeug verarbeitet ausschließlich vorhandene Dateien aus dieser Liste.

| Datei | Inhalt |
| --- | --- |
| `admin-audit.json` | Administrationsprotokoll |
| `skills.json` | Eigene Skill-Anleitungen und Dienstzuordnung |
| `services.json` | Im Portal erfasste Dienste und Freigaben |
| `appearance.json` | Lokales Erscheinungsbild |
| `usage.json` | Nutzungsaggregate |
| `oauth.sqlite` | Lokaler OAuth-Zustand, sofern aktiviert |

Die Dateien dürfen zusammen mit dem Archivkopf höchstens 128 MiB belegen. Das Werkzeug verarbeitet das Archiv im Arbeitsspeicher. PostgreSQL, externe Konfiguration, Umgebungsdateien und Schlüssel separat sichern. Zugriff auf alle Sicherungen einschränken und abgelaufene Kopien gemäß Aufbewahrungsplan entfernen.

## Voraussetzungen

- Node.js ab 22.22 auf dem Sicherungshost, Zugriff als Eigentümer der Daten. Die Beispiele verwenden relative Hostpfade. Im Container entspricht `relay-data` standardmäßig `/data`.
- Einen separaten zufälligen 32-Byte-Schlüssel als Base64 in einem Passwortmanager erzeugen und dem Sicherungsprozess als `RELAY_BACKUP_KEY` bereitstellen. Keine Schlüssel in Shell-Verlauf, Argumentlisten, Git oder Archiv ablegen.
- Den zum gesicherten Stand gehörenden `RELAY_STATE_KEY` unabhängig verwahren und den identischen `PUBLIC_ORIGIN` beibehalten. Ohne ihn sind verschlüsselte Verbindungsdaten nach dem Wiederherstellen unbrauchbar.

## Automatische Sicherung im laufenden Direktbetrieb

Die Automatik in `pending.js` ist standardmäßig aus. Sie startet, wenn `RELAY_BACKUP_DIR` gesetzt ist. Die Dateien landen verschlüsselt in einem getrennten Zielverzeichnis. Bei dieser Betriebsart benötigt der Relay-Prozess Zugriff auf den Backup-Schlüssel. Wer den Schlüssel ausschließlich außerhalb des Relay-Prozesses verwahren will, verwendet die manuelle Offline-Sicherung.

1. Auf dem Host ein eigenes, leeres Zielverzeichnis außerhalb des Projekts und des Datenordners bereitstellen. Für den Container muss es UID 1000 gehören, Modus 0700 haben und Hardlinks unterstützen. Keine symbolischen Verweise oder überlappenden Bind-Mounts verwenden. Ein getrenntes Dateisystem verhindert, dass volle Backup-Medien das Datenverzeichnis blockieren.
2. Für Compose den absoluten Hostpfad als `RELAY_BACKUP_HOST_DIR` angeben. `RELAY_BACKUP_KEY` aus dem Passwortmanager bereitstellen. `RELAY_BACKUP_INTERVAL_MINUTES` optional auf eine ganze Zahl zwischen 1 und 10080 setzen. Standard sind 1440 Minuten. Das Zusatzprofil bindet das Ziel unter `/backup` ein und setzt `RELAY_BACKUP_DIR=/backup`. Ohne Compose stattdessen den absoluten Zielpfad direkt in `RELAY_BACKUP_DIR` eintragen.
3. Das Zusatzprofil auch bei späteren Containerwechseln angeben. Die folgenden Befehle setzen ein aktuelles Relay-Abbild voraus. Die Konfigurationsprüfung mit `--quiet` verhindert eine Ausgabe der Geheimnisse.

```sh
docker compose -f compose.yaml -f compose.backup.yaml config --quiet
docker compose -f compose.yaml -f compose.backup.yaml up -d --force-recreate relay
```

Der erste Lauf beginnt beim Start. Der nächste Lauf folgt im eingestellten Abstand nach Abschluss. Bei Fehlern versucht Relay es nach spätestens fünf Minuten erneut. Sicherungen überlappen sich nicht. Bei fehlenden oder ungültigen Einstellungen für eine aktivierte Sicherung kann Relay den Start verweigern.

**Konsistenz.** Ein separater Worker liest die JSON-Dateien und erstellt über die SQLite-Backup-Funktion eine Kopie der bestätigten Daten einschließlich der Änderungen aus dem Schreibprotokoll. Die Datenbank liegt vorübergehend in einem privaten Unterverzeichnis von `/data`. Relay vergleicht Dateikennungen, Größen und Änderungszeiten der JSON-Dateien vor und nach der Kopie. Ein Wechsel, eine neue oder eine verschwundene Datei verwirft den Lauf. Diese Prüfung setzt die atomaren Dateischreibvorgänge von Relay voraus. Sie koordiniert keine Transaktionen über mehrere Speicher. Bei anhaltend hoher Last die Instanz in einem Wartungsfenster offline sichern.

**Kontrolle.** Erst nach der Prüfung mit demselben Verfahren wie `verify` erhält das Archiv den Namen `relay-<Unixzeit in ms>-<UUID>.relay`. Es gibt keine automatische Löschung. Platz für die SQLite-Kopie im Datenverzeichnis sowie für neue Archive im Ziel einplanen. Den Bestand zusätzlich an einen vom Relay-Prozess unabhängigen Ort kopieren und Wiederherstellungen regelmäßig in einem neuen Verzeichnis testen. Nach einem Prozessabbruch können temporäre Verzeichnisse mit den Präfixen `.relay-snapshot-` oder `.relay-archive-` übrig bleiben. Diese gelten nicht als Sicherung.

Unter `GET /portal/operations` enthält `health.backup` für angemeldete Administratoren die Felder `enabled`, `running`, `intervalMinutes`, `lastSuccess`, `lastFailure` und `nextRun`. Zeitpunkte sind Unix-Millisekunden oder `null` und gelten seit dem letzten Prozessstart. Nach der Einrichtung den ersten erfolgreichen Lauf und das Archiv selbst prüfen. `GET /health/ready` liefert bei einem jüngeren Fehler oder einem über zwei Intervalle zurückliegenden Erfolg HTTP 503. Ein fehlender erster Erfolg allein löst diesen Status nicht aus.

## Manuelle Offline-Sicherung

Die Instanz geordnet stoppen. Alle Schreiber müssen beendet sein. Das Werkzeug erkennt keine laufenden Prozesse. SQLite-Nebendateien verhindern die Sicherung. Bei einem Fehler diese Dateien erhalten und den Zustand durch den Betrieb prüfen lassen.


Aus dem Projektverzeichnis ausführen. Für jeden Lauf einen neuen, geschützten Zielpfad außerhalb des Datenverzeichnisses verwenden.

```sh
docker compose stop relay
node backup.js backup ./relay-data ../relay-01.relay
node backup.js verify ../relay-01.relay
docker compose start relay
```

Jeden Schritt einzeln prüfen. Das Archiv ist mit AES-256-GCM verschlüsselt und authentifiziert. `verify` kontrolliert Schlüssel, Integrität, zulässige eindeutige Dateinamen, Längen, JSON-Syntax und SQLite-Dateikopf. Die fachliche Prüfung der Inhalte erfolgt beim Wiederanlauf. Die Ausgabe nennt nur die enthaltenen Dateinamen. Gegen die erwarteten Dateien abgleichen.

## Wiederherstellung

Vorher einen aktuellen Rückfallstand sichern und die Instanz stoppen. Das Zielverzeichnis darf noch nicht existieren.

```sh
node backup.js verify ../relay-01.relay
node backup.js restore ../relay-01.relay ./relay-restored
```

1. Nur nach Exitcode 0 fortfahren. Bei Schreibfehlern kann ein unvollständiges Ziel zurückbleiben. Einen neuen Pfad für den nächsten Versuch wählen.
2. Dateirechte und Eigentümer prüfen. Das Verzeichnis hat Modus 0700 und Dateien 0600. Die Dienstkennung des Containers benötigt Schreibzugriff.
3. Das wiederhergestellte Verzeichnis kontrolliert statt des bisherigen Verzeichnisses als `/data` einhängen. Ursprüngliche Schlüssel und Konfiguration bereitstellen. Den bisherigen Datenstand unverändert erhalten.
4. Vor der Freigabe Dienste, Rollen, Widerrufe und Benutzerzugänge abgleichen. Eine ältere Sicherung kann zwischenzeitlich entfernte Rechte und Verbindungen zurückbringen. Abgelaufene oder rotierte Zugänge erfordern ggf. erneute Anmeldung.
5. Mit `docker compose up -d relay` starten. Status, Adminoberfläche, Statistik und einen autorisierten Lesetest prüfen. Bei Fehlern stoppen und den bisherigen Datenstand wieder einhängen.
