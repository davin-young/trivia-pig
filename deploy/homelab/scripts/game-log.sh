#!/bin/sh
# Print what happened in one game, from the event log in ./data/logs.
#
#   ./scripts/game-log.sh V2PZW            the whole game, oldest first
#   ./scripts/game-log.sh V2PZW problems   only the trouble: drops, refusals, phone reports
#
# Each line is one JSON event: "socket.connect" / "socket.disconnect" (with the reason, the
# device and how long it was connected), "action" (a step of the game), "action.rejected",
# "socket.refused" and "buzz.ignored" (something a person tried that did nothing), and
# "client.*" (what a phone reported about itself: a connection that came back after N ms,
# a page that reloaded itself, a script error).
set -eu
cd "$(dirname "$0")/.."

CODE="$(printf '%s' "${1:-}" | tr '[:lower:]' '[:upper:]' | tr -cd 'A-Z0-9')"
[ -n "$CODE" ] || { echo "usage: $0 ROOM-CODE [problems]" >&2; exit 2; }
ls data/logs/events-*.jsonl >/dev/null 2>&1 || { echo "no event log yet in $(pwd)/data/logs" >&2; exit 1; }

# Server lines carry "game":"CODE"; phone reports carry the page path (/play/CODE, /host/CODE).
lines() { cat data/logs/events-*.jsonl | grep -E "\"game\":\"$CODE\"|/$CODE\""; }

if [ "${2:-}" = "problems" ]; then
  lines | grep -E '"ev":"(socket\.(disconnect|reject|refused)|action\.rejected|buzz\.ignored|game\.saveFailed|server\.[a-z]+|client\.[a-z.]+)"' || echo "nothing went wrong that was logged"
else
  lines || echo "nothing logged for $CODE"
fi
