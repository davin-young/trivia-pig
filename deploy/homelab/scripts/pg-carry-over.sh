#!/bin/sh
# One-off step in front of a Postgres 19 database service (runs inside postgres:17-alpine).
#
# The data folder of Postgres 17 cannot be opened by Postgres 19, and from 18 on the image keeps
# its data in a different place. So Postgres 19 gets a folder of its own, and this takes a dump
# of the old database for it to load the first time it starts (scripts/pg-restore-on-init.sh).
# The old folder is only read: to go back, put the old image and folder back in the compose file.
#
# Does nothing when there is no Postgres 17 data (a new install), or once Postgres 19 has data.
#
#   /old       the Postgres 17 data folder (./data/postgres)
#   /new       the Postgres 19 folder (./data/postgres19)
#   /upgrade   where the dump goes
#   PGUSER PGDATABASE   the database and its owner
set -eu
log() { echo "[pg-carry-over] $*"; }

dump="/upgrade/$PGDATABASE-from-17.dump"
if [ ! -f /old/PG_VERSION ]; then
  # (A dump left from some other time must not be loaded into a new database.)
  if [ -z "$(find /new -maxdepth 3 -name PG_VERSION 2>/dev/null | head -1)" ]; then rm -f "$dump" "$dump.partial"; fi
  log "no earlier database here: nothing to carry over"
  exit 0
fi
if [ -n "$(find /new -maxdepth 3 -name PG_VERSION 2>/dev/null | head -1)" ]; then
  log "Postgres 19 already has its data: nothing to do"
  exit 0
fi
was="$(cat /old/PG_VERSION)"
if [ "$was" != "17" ]; then
  log "ERROR: the earlier database is Postgres $was; this step only knows Postgres 17."
  log "Dump it with its own version and load the dump by hand (see the README, 'Postgres 19')."
  exit 1
fi

mkdir -p /upgrade
rm -f "$dump" "$dump.partial"

# The old database is not running: its service has just been replaced by Postgres 19. Start
# it here on its own data, reachable by nobody else, for as long as the dump takes.
# (The image has gosu; older builds of it had su-exec.)
run="$(command -v gosu || command -v su-exec) postgres"
if ! $run pg_ctl -D /old -o "-c listen_addresses='' -c unix_socket_directories=/tmp" -w -t 120 start >/tmp/old.log 2>&1; then
  cat /tmp/old.log
  log "ERROR: could not start the Postgres 17 data in /old. If another container has it open, stop that one first."
  exit 1
fi
log "dumping the Postgres 17 database"
if ! PGHOST=/tmp pg_dump -Fc --no-owner --no-privileges -f "$dump.partial"; then
  $run pg_ctl -D /old -m fast -w stop >/dev/null 2>&1 || true
  log "ERROR: the dump failed"
  exit 1
fi
$run pg_ctl -D /old -m fast -w stop >/dev/null

# A dump that cannot be listed is not one to start a new database from.
pg_restore -l "$dump.partial" >/dev/null
chmod 644 "$dump.partial"
mv "$dump.partial" "$dump"
log "dump ready: $(du -h "$dump" | cut -f1). Postgres 19 loads it when it first starts."
