#!/bin/sh
# Runs once, inside a Postgres 19 container that is setting up an empty data folder: loads the
# dump scripts/pg-carry-over.sh took of the Postgres 17 database, if there is one.
#
# If the load fails the half-made data folder is emptied, so the next start tries again from the
# start: a database that came up empty would look like every account and board had gone.
set -eu
dump="/upgrade/$POSTGRES_DB-from-17.dump"
if [ ! -s "$dump" ]; then
  echo "[pg-restore-on-init] no dump to load: this is a new database"
  exit 0
fi
echo "[pg-restore-on-init] loading $dump"
if pg_restore --no-owner --no-privileges --exit-on-error -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$dump"; then
  echo "[pg-restore-on-init] loaded: the data of Postgres 17 is now in Postgres 19"
  exit 0
fi
echo "[pg-restore-on-init] ERROR: the load failed; emptying the new data folder so the next start tries again"
pg_ctl -D "$PGDATA" -m immediate -w stop >/dev/null 2>&1 || true
find "$PGDATA" -mindepth 1 -delete 2>/dev/null || true
exit 1
