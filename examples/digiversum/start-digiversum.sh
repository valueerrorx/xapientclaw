#!/bin/bash
# Zweitinstanz Digiversum: eigener Prozess mit Restart-Schleife (/restart beendet mit exit 1).
# Vorschlag für ~/start.sh, VOR der exec-Zeile:  ~/digiversum/start-digiversum.sh &
CONF=~/digiversum/config.json
cd ~/xapient || exit 1
TOKFILE=~/secrets/claude-oauth-token
[ -s "$TOKFILE" ] && export CLAUDE_CODE_OAUTH_TOKEN=$(tr -d '[:space:]' < "$TOKFILE")
unset XAPIENT_CONFIG  # nie die Config der Hauptinstanz erben
while true; do
  node src/gateway.js --config="$CONF" >> ~/digiversum/gateway.log 2>&1
  sleep 5
done
