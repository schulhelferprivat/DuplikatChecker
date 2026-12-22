# DuplikatCheck: Orientierung für Coding-Agenten

- Statische Browser-PWA mit JavaScript, HTML und CSS; kein Build, kein `package.json`.
- `index.html` lädt `src/app.js` (Oberfläche, Regeln, Gruppen) und `src/pwa.js` (Service-Worker-Registrierung, nicht auf localhost; Anzeige der laufenden Version neben der Überschrift).
- `src/zip-client.js` startet pro Analyse einen Worker (`src/zip-worker.js`), der bei Abbruch oder Zeitüberschreitung beendet wird.
- Bildvergleich: `src/image-client.js` verteilt die Arbeit auf Worker (`src/image-worker.js`). `src/image-features.js` berechnet Merkmale, `src/image-match.js` richtet Bildpaare aus und sucht Unterschiede, `src/image-groups.js` stuft Treffer ein und bildet Gruppen.
- Ziel des Bildvergleichs: Kopien trotz Zuschnitt finden, verschiedene Zustände desselben Applets nicht melden. Schwellenwerte nur mit Gegenproben für beide Richtungen ändern.
- Gruppen brauchen mindestens zwei Personen; eine Person entspricht dem ersten Ordner unter dem gemeinsamen Wurzelordner.
- `src/file-guards.js` enthält alle Größen-, Mengen- und Zeitlimits. ZIP-Inhalte sind nicht vertrauenswürdig; die Limits gelten für tatsächlich entpackte Bytes.
- `src/app.css` folgt über `prefers-color-scheme` der Systemeinstellung.
- `sw.js` cacht alle App-Dateien vorab. Neue Laufzeitdateien in `APP_FILES` eintragen; ein Test prüft die Vollständigkeit. Das Cache-Präfix `duplikatcheck-` beibehalten, weil andere Apps auf derselben Domain liegen können.
- Eine neue Version wird aktiv, sobald alle Fenster der App geschlossen wurden.
- Die CSP in `index.html` verbietet Inline-Skripte, Inline-Styles und externe Quellen.
- JSZip liegt in `src/vendor/`; Version und Prüfsummen stehen in `vendor-manifest.json`.

## Prüfen

- Tests: `node --test tests/*.test.mjs`; Browserpfad bei Bedarf über `CHROME_BIN` setzen.
- Python-Tests: `for test_file in tests/*.test.py; do python3 "$test_file" || exit 1; done`
- Kompletter Pre-Commit-Ablauf: `sh scripts/pre-commit-checks.sh`. Er erhöht zuletzt die Version in `sw.js`.
