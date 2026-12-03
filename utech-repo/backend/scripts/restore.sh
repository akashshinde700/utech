#!/usr/bin/env bash
# Restore a verified, age-encrypted database backup. This REPLACES the target
# database; stop the API and confirm the database name before running it.
set -euo pipefail
umask 077

DUMP="${1:-}"
if [[ -z "$DUMP" || ! -f "$DUMP" ]]; then
  echo "Usage: DATABASE_URL=... BACKUP_AGE_IDENTITY=... $0 <dump.sql.gz.age>" >&2
  exit 1
fi

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/database-url.sh
source "$SCRIPT_DIR/lib/database-url.sh"
parse_database_url

RESTORE_DIR="$(mktemp -d "${TMPDIR:-/tmp}/utech-restore.XXXXXX")"
SQL_FILE="$RESTORE_DIR/database.sql.gz"
cleanup() { rm -rf -- "$RESTORE_DIR"; }
trap cleanup EXIT

case "$DUMP" in
  *.age)
    if [[ -z "${BACKUP_AGE_IDENTITY:-}" || ! -r "$BACKUP_AGE_IDENTITY" ]]; then
      echo "BACKUP_AGE_IDENTITY must point to the age private identity used for this backup." >&2
      exit 1
    fi
    command -v age >/dev/null 2>&1 || { echo "Required restore tool is missing: age" >&2; exit 1; }
    age -d -i "$BACKUP_AGE_IDENTITY" -o "$SQL_FILE" "$DUMP"
    ;;
  *.sql.gz)
    if [[ "${ALLOW_UNENCRYPTED_RESTORE:-}" != "1" ]]; then
      echo "Refusing an unencrypted legacy dump. Set ALLOW_UNENCRYPTED_RESTORE=1 only for a trusted archive." >&2
      exit 1
    fi
    cp -- "$DUMP" "$SQL_FILE"
    ;;
  *)
    echo "Unsupported backup format. Expected .sql.gz.age (or explicit legacy .sql.gz)." >&2
    exit 1
    ;;
esac

# Verify the entire compressed stream and mysqldump's completion marker before
# opening the destination database. A truncated archive must never be streamed
# into a live MySQL instance.
gzip -t "$SQL_FILE"
TABLES="$(gzip -dc "$SQL_FILE" | grep -c '^CREATE TABLE' || true)"
if [[ "$TABLES" -lt 50 ]]; then
  echo "ABORT: restored dump contains only $TABLES tables; expected at least 50." >&2
  exit 1
fi
if ! gzip -dc "$SQL_FILE" | tail -n 5 | grep -q 'Dump completed'; then
  echo "ABORT: dump has no mysqldump completion marker; refusing partial restore." >&2
  exit 1
fi

if [[ "${RESTORE_YES:-}" != "1" ]]; then
  echo "About to replace database '$DB_NAME' on $DB_HOST with $DUMP."
  printf "Type the database name to continue: "
  read -r answer
  [[ "$answer" == "$DB_NAME" ]] || { echo "Aborted."; exit 1; }
fi

# The archive contains CREATE DATABASE / USE. Stop the API first; an SQL error
# can still leave an incomplete restore, so verify schema and integrity before
# allowing application traffic again.
gzip -dc "$SQL_FILE" | MYSQL_PWD="$DB_PASS" mysql \
  --host="$DB_HOST" --port="$DB_PORT" --user="$DB_USER" \
  --default-character-set=utf8mb4

echo "Restored '$DB_NAME' from $DUMP ($TABLES tables; gzip and completion marker verified)."
echo "Now run:  npx prisma migrate status  &&  npm run db:check-integrity"
