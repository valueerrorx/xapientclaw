# Zweite Instanz (z. B. Digiversum)

Ein Gateway-Code, mehrere Instanzen. Jede Instanz hat eine eigene Config, ihren eigenen Bot und Workspace sowie eigenen State. Ohne `--config` gilt wie bisher `~/xapient/config.json`.

## Was pro Instanz getrennt ist
- Bot-Token (`telegram.tokenFile`): jede Instanz braucht einen eigenen Bot, sonst gibt es 409-Konflikte beim Polling.
- `http.port` und `http.token`.
- `claude.workspace`: CLAUDE.md, Session, `jobs/`, `cron/schedule.json`, `private/reminders.json`, `.heartbeat-status`, `inbox/`.
- `stateFile` und `claude.addDirs`.
- Relative Pfade und `~` werden relativ zum Ordner der Config aufgelöst.
- Die bin-Tools (`xapient-send`, `-job`, `-cron`, `-remind`, …) erben `XAPIENT_CONFIG` vom Gateway und sprechen damit automatisch die richtige Instanz an.

## Einrichten
1. Bot anlegen: BotFather, `/newbot`. Den Token in eine Datei schreiben, z. B. `~/secrets/digiversum-bot-token` (chmod 600, nie ins Repo).
2. Optional eine Gruppe anlegen:
   - Bot hinzufügen, im BotFather `/setprivacy` → Disable.
   - Eine Nachricht in die Gruppe schreiben und die `chat.id` über `getUpdates` ermitteln (beginnt mit `-100…`).
   - Wird die Gruppe zur Supergroup, ändert sich die ID.
3. Ordner anlegen: `mkdir -p ~/digiversum/workspace`.
   - Vorlagen aus `examples/digiversum/` kopieren: `config.example.json` → `~/digiversum/config.json`, `CLAUDE.md` → `workspace/CLAUDE.md`.
   - Optional eine eigene `workspace/.claude/settings.json` (Allowlist) anlegen.
4. Config ausfüllen:
   - `owners` = deine Telegram-User-IDs (mehrere Konten möglich).
   - `telegram.groups` = erlaubte Gruppen.
   - `notifyChat` = Ziel für Cron-, Agent- und Reminder-Nachrichten.
   - Eigenen `http.port` und `http.token` setzen. `tts.enabled: false`, Signal einfach weglassen.
5. Starten (ohne root), eine der beiden Varianten:
   - `start-digiversum.sh` nach `~/digiversum/` kopieren und in `~/start.sh` vor `exec` eintragen: `~/digiversum/start-digiversum.sh &`
   - die User-Unit `xapient-digiversum.service`.

## Eingang
- Im Gruppenchat steht der Absender im Prompt: `[telegram <zeit> von Thomas @konto in Digiversum] …`.
- Im Direktchat steht der Absender nur bei mehreren `owners` dabei.
- Nachrichten aus nicht freigegebenen Gruppen oder von fremden Absendern werden ignoriert und geloggt.

## Hinweise
- Läuft die Zweitinstanz aus `start.sh`, gehört sie zum Dienst `xapient`. Jeder Neustart der Hauptinstanz (auch `xapient-restart`) startet sie mit neu und bricht laufende Turns ab. Die User-Unit ist davon unabhängig.
- Startest du ein Gateway aus einer laufenden Instanz heraus, immer `--config=` angeben, sonst erbt es `XAPIENT_CONFIG`.
