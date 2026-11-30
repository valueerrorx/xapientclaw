Play-Watch (alle 2 Stunden). Zweck: Thomas' 15 Android-Apps (aapps) sind seit 26.11.2026 in Production eingereicht und warten auf Googles Prüfung. Melden, sobald welche freigegeben sind, und offene Nacharbeiten erledigen.

Apps (Package solutions.xapient.<app>): levlr sleepr nordr spinr scorr focusr roundr pulsr loudr tunr magnr dozr hertzr hudr dividr.

1. Status-Datei lesen: /home/xapient/aapps-tools/play/playwatch-state.json (fehlt sie, gilt: noch keine App als live gemeldet). Sie enthält die Liste der bereits als live gemeldeten Apps.
2. Für jede noch nicht gemeldete App prüfen, ob sie öffentlich im Play Store ist: `curl -s -o /dev/null -w '%{http_code}' 'https://play.google.com/store/apps/details?id=solutions.xapient.<app>&hl=en'` (200 = live, 404 = noch nicht). Als Shell-Schleife geht das nicht, also ein kleines Node-Skript /home/xapient/aapps-tools/play/live-check.mjs nutzen (bei Bedarf anlegen: liest die App-Liste, fetch je App, gibt JSON {app: status} aus).
3. Neu live gewordene Apps in der Status-Datei ergänzen.
4. Nacharbeit roundr: Sobald roundr live ist UND in der Status-Datei roundrUpdate nicht "done" ist: das fertige AAB /srv/data/thomas/GIT/aapps-apks/aab/roundr-release.aab (versionCode 101, Blöcke/Aktiv-Umbenennung) per `node /home/xapient/aapps-tools/play/play.mjs upload roundr` in Production hochladen. Vorher den Code des Tools lesen, er soll production completed setzen und Release-Notes aus apps/roundr/fastlane/metadata/android/*/changelogs/101.txt nehmen. Erfolg per API zurücklesen, dann roundrUpdate = "done" in die Status-Datei schreiben. Bei Fehlern: nicht erzwingen, Fehler wörtlich melden.
5. Prüfen, ob Google eine App abgelehnt hat: Falls play.mjs oder die API einen Ablehnungs-/Policy-Hinweis liefern, melden. Den Review-Status selbst liefert die API nicht, darum zählt nur live/nicht live.
6. Antwort:
   - Wenn sich NICHTS geändert hat (keine App neu live, kein Upload, kein Fehler): exakt `NOOP`.
   - Sonst kurze Nachricht (österreichisches Deutsch, Telegram-HTML, kurz): welche Apps neu live sind (x von 15), ggf. roundr-Update hochgeladen, ggf. Fehler.
7. Sind alle 15 live und ist das roundr-Update erledigt: in der Nachricht melden, dass dieser Cron jetzt entfernt wird, und `xapient-cron remove playwatch` ausführen.

Den 12-Tester-Closed-Test NIE erwähnen. Keine Issues. Nichts pushen. Eine Zeile ins Tageslog (memory/log/YYYY-MM-DD.md) nur, wenn sich etwas geändert hat.
