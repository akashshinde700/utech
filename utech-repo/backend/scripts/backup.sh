#!/usr/bin/env bash
# Encrypted, verified, off-site backup of the MySQL database and uploads.
#
# Required environment: DATABASE_URL, UPLOAD_DIR, BACKUP_AGE_RECIPIENT,
# BACKUP_REMOTE (an rclone destination), BACKUP_HEALTHCHECK_URL (HTTPS ping).
# See docs/BACKUP_AND_RESTORE.md for key management and restore instructions.
set -euo pipefail
umask 077

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/database-url.sh
source "$SCRIPT_DIR/lib/database-url.sh"

TARGET_DIR="${1:-/var/backups/utech}"
UPLOAD_DIR="${UPLOAD_DIR:-./uploads}"
STAMP="$(date +%Y%m%d-%H%M%S)-$$"

for tool in node realpath stat find mysqldump gzip tar age rclone curl sha256sum awk grep du cut tail; do
  command -v "$tool" >/dev/null 2>&1 || { echo "Required backup tool is missing: $tool" >&2; exit 1; }
done
parse_database_url

if [[ ! -d "$UPLOAD_DIR" || -L "$UPLOAD_DIR" || ! -r "$UPLOAD_DIR" ]]; then
  echo "ABORT: UPLOAD_DIR must exist, be readable, and not be a symlink: $UPLOAD_DIR" >&2
  exit 1
fi
UPLOAD_REAL="$(realpath -e -- "$UPLOAD_DIR")"
UPLOAD_ROOT="$(basename -- "$UPLOAD_REAL")"
if [[ ! "$UPLOAD_ROOT" =~ ^[A-Za-z0-9._-]+$ || "$UPLOAD_ROOT" == "." || "$UPLOAD_ROOT" == ".." ]]; then
  echo "ABORT: UPLOAD_DIR must have a simple top-level directory name." >&2
  exit 1
fi
if find "$UPLOAD_REAL" ! -type d ! -type f -print -quit | grep -q .; then
  echo "ABORT: UPLOAD_DIR may contain only regular files and directories (no links or special files)." >&2
  exit 1
fi
if find "$UPLOAD_REAL" -type f -links +1 -print -quit | grep -q .; then
  echo "ABORT: UPLOAD_DIR contains hard-linked files; resolve them before backing up." >&2
  exit 1
fi
while IFS= read -r -d '' entry; do
  if [[ "$entry" == *[[:cntrl:]]* || "$entry" == *\\* ]]; then
    echo "ABORT: UPLOAD_DIR contains a path with control characters or backslashes." >&2
    exit 1
  fi
done < <(find "$UPLOAD_REAL" -print0)

if [[ -z "${BACKUP_AGE_RECIPIENT:-}" ]]; then
  echo "BACKUP_AGE_RECIPIENT must be set; plaintext backups are disabled." >&2
  exit 1
fi
if [[ -z "${BACKUP_REMOTE:-}" || ! "$BACKUP_REMOTE" =~ ^[A-Za-z0-9_.-]+: ]]; then
  echo "BACKUP_REMOTE must use a named rclone remote (for example, r2:bucket/production)." >&2
  exit 1
fi
if [[ -z "${BACKUP_HEALTHCHECK_URL:-}" || "$BACKUP_HEALTHCHECK_URL" != https://* ]]; then
  echo "BACKUP_HEALTHCHECK_URL must be an HTTPS scheduled-job monitoring ping." >&2
  exit 1
fi

# Do not chmod an arbitrary existing directory supplied as TARGET_DIR (a typo
# such as /var/backups could otherwise change permissions on shared data).
# New leaf directories are private through umask 077; existing ones must
# already be private. Resolve paths before creating anything so the archive
# cannot contain its own temporary/final backup files.
while [[ "$TARGET_DIR" != "/" && "$TARGET_DIR" == */ ]]; do TARGET_DIR="${TARGET_DIR%/}"; done
TARGET_CANDIDATE="$(realpath -m -- "$TARGET_DIR")"
if [[ "$TARGET_CANDIDATE" == "/" || "$TARGET_CANDIDATE" == "$UPLOAD_REAL" || "$TARGET_CANDIDATE" == "$UPLOAD_REAL/"* || "$UPLOAD_REAL" == "$TARGET_CANDIDATE/"* ]]; then
  echo "ABORT: TARGET_DIR and UPLOAD_DIR must be separate, non-overlapping directories other than filesystem root." >&2
  exit 1
fi
if [[ -L "$TARGET_DIR" ]]; then
  echo "ABORT: TARGET_DIR must not be a symlink." >&2
  exit 1
fi
TARGET_CREATED=0
if [[ ! -e "$TARGET_DIR" ]]; then
  mkdir -p -- "$TARGET_DIR"
  TARGET_CREATED=1
fi
if [[ -L "$TARGET_DIR" || ! -d "$TARGET_DIR" ]]; then
  echo "ABORT: TARGET_DIR must be a real directory: $TARGET_DIR" >&2
  exit 1
fi
TARGET_REAL="$(realpath -e -- "$TARGET_DIR")"
if [[ "$TARGET_REAL" == "/" ]]; then
  echo "ABORT: refusing to use the filesystem root as TARGET_DIR." >&2
  exit 1
fi
if [[ "$TARGET_REAL" == "$UPLOAD_REAL" || "$TARGET_REAL" == "$UPLOAD_REAL/"* || "$UPLOAD_REAL" == "$TARGET_REAL/"* ]]; then
  echo "ABORT: TARGET_DIR and UPLOAD_DIR must be separate, non-overlapping directories." >&2
  exit 1
fi
if [[ "$TARGET_CREATED" == "1" ]]; then
  chmod 700 -- "$TARGET_REAL"
fi
TARGET_MODE="$(stat -c '%a' -- "$TARGET_REAL")"
if [[ ! "$TARGET_MODE" =~ ^[0-7]+$ ]] || (( (8#$TARGET_MODE & 077) != 0 )); then
  echo "ABORT: existing TARGET_DIR must not be accessible by group or other users (mode is $TARGET_MODE)." >&2
  exit 1
fi
TARGET_DIR="$TARGET_REAL"

SQL_TEMP="$(mktemp "$TARGET_DIR/.utech-database.XXXXXX.sql.gz")"
UPLOADS_TEMP="$(mktemp "$TARGET_DIR/.utech-uploads.XXXXXX.tar.gz")"
SQL_AGE_PART="$TARGET_DIR/.utech-$STAMP.sql.gz.age.part"
UPLOADS_AGE_PART="$TARGET_DIR/.utech-uploads-$STAMP.tar.gz.age.part"
SQL_FILE="$TARGET_DIR/utech-$STAMP.sql.gz.age"
UPLOADS_FILE="$TARGET_DIR/utech-uploads-$STAMP.tar.gz.age"
cleanup() {
  rm -f -- "$SQL_TEMP" "$UPLOADS_TEMP" "$SQL_AGE_PART" "$UPLOADS_AGE_PART"
}
trap cleanup EXIT

# Decode URL-escaped username/password with Node's URL parser rather than
# shell-splitting DATABASE_URL. MYSQL_PWD avoids exposing the password in argv.
MYSQL_PWD="$DB_PASS" mysqldump \
  --host="$DB_HOST" --port="$DB_PORT" --user="$DB_USER" \
  --get-server-public-key \
  --single-transaction --quick --routines --triggers --events --no-tablespaces \
  --default-character-set=utf8mb4 \
  --databases "$DB_NAME" | gzip -9 > "$SQL_TEMP"

gzip -t "$SQL_TEMP"
TABLES="$(gzip -dc "$SQL_TEMP" | grep -c '^CREATE TABLE' || true)"
if [[ "$TABLES" -lt 50 ]]; then
  echo "ABORT: database dump contains only $TABLES tables; expected at least 50." >&2
  exit 1
fi
if ! gzip -dc "$SQL_TEMP" | tail -n 5 | grep -q 'Dump completed'; then
  echo "ABORT: database dump has no mysqldump completion marker." >&2
  exit 1
fi

tar -czf "$UPLOADS_TEMP" -C "$(dirname -- "$UPLOAD_REAL")" -- "$UPLOAD_ROOT"
tar -tzf "$UPLOADS_TEMP" >/dev/null

# Encrypt both archives before they are considered backups. Plaintext files are
# mode 0600 and are removed by the EXIT trap even when any later stage fails.
age -r "$BACKUP_AGE_RECIPIENT" -o "$SQL_AGE_PART" "$SQL_TEMP"
age -r "$BACKUP_AGE_RECIPIENT" -o "$UPLOADS_AGE_PART" "$UPLOADS_TEMP"
chmod 600 "$SQL_AGE_PART" "$UPLOADS_AGE_PART"
mv -- "$SQL_AGE_PART" "$SQL_FILE"
mv -- "$UPLOADS_AGE_PART" "$UPLOADS_FILE"

# Upload each encrypted archive and verify the remote bytes by their digest.
REMOTE_ROOT="${BACKUP_REMOTE%/}"
for file in "$SQL_FILE" "$UPLOADS_FILE"; do
  remote_file="$REMOTE_ROOT/$(basename -- "$file")"
  rclone copyto "$file" "$remote_file"
  local_hash="$(sha256sum "$file" | awk '{print $1}')"
  remote_hash="$(rclone cat "$remote_file" | sha256sum | awk '{print $1}')"
  if [[ "$local_hash" != "$remote_hash" ]]; then
    echo "ABORT: remote checksum mismatch for $(basename -- "$file")." >&2
    exit 1
  fi
done

# A backup is successful only after the external store is verified and the
# monitor receives its success ping. A missed ping is the alert on failure.
curl --fail --silent --show-error --max-time 15 --retry 2 "$BACKUP_HEALTHCHECK_URL" >/dev/null

# Retention is for local encrypted copies only; configure an equivalent remote
# lifecycle policy at the storage provider to prevent indefinite growth.
find "$TARGET_DIR" -maxdepth 1 -type f -name 'utech-*.age' -mtime +14 -print -delete

echo "database -> $SQL_FILE ($(du -h "$SQL_FILE" | cut -f1), $TABLES tables, age-encrypted, off-site verified)"
echo "uploads  -> $UPLOADS_FILE ($(du -h "$UPLOADS_FILE" | cut -f1), age-encrypted, off-site verified)"
echo "monitor  -> success ping sent"
