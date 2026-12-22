# DuplikatCheck

Findet mögliche Duplikate in ZIP-Abgaben, zum Beispiel aus dem IServ-Aufgabenmodul. Verglichen werden Dateiname, Dateigröße und Bildinhalt.

Die Prüfung läuft vollständig im Browser. Es wird nichts hochgeladen und nichts gespeichert. Als installierte App funktioniert DuplikatCheck auch offline.

Beim Bildinhalt werden auch zugeschnittene, skalierte und neu komprimierte Kopien gefunden. Unterschiedliche Zustände desselben Applets gelten nicht als Duplikat. Stimmt ein Inhalt bei vielen Personen überein oder passen nur getrennte Fotos zueinander, erscheint die Gruppe als schwacher Hinweis. Dateien im Ordner derselben Person werden nicht als Duplikate gemeldet.

Nicht gezielt erkannt werden übermalte, gespiegelte oder stark gedrehte Bilder. Bei stark verkleinerten Bildern können kleine Unterschiede, etwa eine einzelne Ziffer, untergehen.

Treffer sind Hinweise, keine Beweise: Vorlagen und erlaubte Zusammenarbeit können ebenfalls zu gleichen Dateien führen.

## Veröffentlichen

Die App besteht aus statischen Dateien ohne Build-Schritt. Das Repository kann direkt über HTTPS ausgeliefert werden, zum Beispiel mit GitHub Pages.

## Entwicklung

- Nach dem Klonen einmalig `sh scripts/install-hooks.sh` ausführen.
- Lokal starten: `python3 -m http.server`, dann `http://localhost:8000` öffnen.
- Tests: `node --test tests/*.test.mjs` (benötigt Chrome, Chromium oder Edge).
