# Relay offline sichern und wiederherstellen

Für den lokalen Relay-Datenspeicher mit einer Instanz. Das Werkzeug verarbeitet ausschließlich vorhandene Dateien aus dieser Liste.

| Datei | Inhalt |
| --- | --- |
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
- Die Instanz geordnet stoppen. Alle Schreiber müssen beendet sein. Das Werkzeug erkennt keine laufenden Prozesse. SQLite-Nebendateien verhindern die Sicherung. Bei einem Fehler diese Dateien erhalten und den Zustand durch den Betrieb prüfen lassen.

## Sicherung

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
