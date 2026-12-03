#!/usr/bin/env bash
# Decrypt, validate and replace the uploaded-files directory from a backup.sh
# archive. The target parent should be the backend directory (the archive's
# root is the UPLOAD_DIR basename, usually `uploads`).
set -euo pipefail
umask 077

ARCHIVE="${1:-}"
TARGET_PARENT="${2:-.}"
if [[ -z "$ARCHIVE" || ! -f "$ARCHIVE" || "$ARCHIVE" != *.tar.gz.age ]]; then
  echo "Usage: BACKUP_AGE_IDENTITY=... $0 <uploads.tar.gz.age> [target-parent]" >&2
  exit 1
fi
if [[ -z "${BACKUP_AGE_IDENTITY:-}" || ! -r "$BACKUP_AGE_IDENTITY" ]]; then
  echo "BACKUP_AGE_IDENTITY must point to the age private identity used for this backup." >&2
  exit 1
fi
for tool in age gzip tar awk; do
  command -v "$tool" >/dev/null 2>&1 || { echo "Required restore tool is missing: $tool" >&2; exit 1; }
done

while [[ "$TARGET_PARENT" != "/" && "$TARGET_PARENT" == */ ]]; do TARGET_PARENT="${TARGET_PARENT%/}"; done
if [[ -L "$TARGET_PARENT" ]]; then
  echo "TARGET_PARENT must not be a symlink." >&2
  exit 1
fi
mkdir -p -- "$TARGET_PARENT"
if [[ -L "$TARGET_PARENT" || ! -d "$TARGET_PARENT" ]]; then
  echo "TARGET_PARENT must be a real directory." >&2
  exit 1
fi
TARGET_PARENT="$(cd -- "$TARGET_PARENT" && pwd)"
if [[ "$TARGET_PARENT" == "/" ]]; then
  echo "Refusing to restore uploads directly into the filesystem root." >&2
  exit 1
fi
STAGE="$(mktemp -d "$TARGET_PARENT/.utech-uploads-restore.XXXXXX")"
DESTINATION=""
ROOT=""
HAD_PREVIOUS=0
COMMITTED=0
PRESERVE_STAGE=0
cleanup() {
  local status=$?
  trap - EXIT
  if [[ "$COMMITTED" != "1" && "$HAD_PREVIOUS" == "1" && -e "$STAGE/previous" ]]; then
    # If installation was interrupted after the new directory was moved into
    # place, move it aside and restore the original. Never delete the only
    # remaining copy if rollback itself fails.
    if [[ -e "$DESTINATION" || -L "$DESTINATION" ]]; then
      if ! mv -- "$DESTINATION" "$STAGE/failed-install"; then
        echo "CRITICAL: could not move the interrupted upload restore aside; preserving $STAGE" >&2
        PRESERVE_STAGE=1
        status=1
      fi
    fi
    if [[ "$PRESERVE_STAGE" != "1" ]] && ! mv -- "$STAGE/previous" "$DESTINATION"; then
      echo "CRITICAL: could not restore the original uploads; preserving it at $STAGE/previous" >&2
      PRESERVE_STAGE=1
      status=1
    fi
  fi
  if [[ "$PRESERVE_STAGE" != "1" ]]; then rm -rf -- "$STAGE"; fi
  exit "$status"
}
trap cleanup EXIT

ARCHIVE_FILE="$STAGE/uploads.tar.gz"
age -d -i "$BACKUP_AGE_IDENTITY" -o "$ARCHIVE_FILE" "$ARCHIVE"
gzip -t "$ARCHIVE_FILE"

# GNU tar escapes non-printable characters in its listing. Refuse backslashes
# in listed paths as well as control characters, so line-based parsing cannot
# hide a newline or carriage return inside a member name. The source backup
# script applies the same portable-name policy before it creates the archive.
if ! tar --quoting-style=escape -tzf "$ARCHIVE_FILE" >/dev/null; then
  echo "ABORT: uploads archive is not a valid tar.gz file." >&2
  exit 1
fi
mapfile -t entries < <(tar --quoting-style=escape -tzf "$ARCHIVE_FILE")
if [[ "${#entries[@]}" -eq 0 ]]; then
  echo "ABORT: uploads archive is empty." >&2
  exit 1
fi

# Only regular files and directories are allowed. Links and special files can
# redirect later file access or create unsafe filesystem objects after restore.
if ! tar --quoting-style=escape -tvzf "$ARCHIVE_FILE" | awk '
  substr($0, 1, 1) != "-" && substr($0, 1, 1) != "d" { invalid = 1 }
  END { exit invalid }
'; then
  echo "ABORT: uploads archive may contain only regular files and directories." >&2
  exit 1
fi

root=""
for entry in "${entries[@]}"; do
  if [[ "$entry" == *\\* || "$entry" == *[[:cntrl:]]* ]]; then
    echo "ABORT: invalid or non-portable path in uploads archive." >&2
    exit 1
  fi
  normalized="${entry%/}"
  if [[ -z "$normalized" || "$normalized" == /* ]]; then
    echo "ABORT: absolute or empty path in uploads archive." >&2
    exit 1
  fi
  IFS='/' read -r -a components <<< "$normalized"
  for component in "${components[@]}"; do
    if [[ -z "$component" || "$component" == "." || "$component" == ".." ]]; then
      echo "ABORT: unsafe path component in uploads archive." >&2
      exit 1
    fi
  done
  first="${components[0]}"
  if [[ ! "$first" =~ ^[A-Za-z0-9._-]+$ || "$first" == "." || "$first" == ".." ]]; then
    echo "ABORT: archive must contain exactly one simple top-level uploads directory." >&2
    exit 1
  fi
  if [[ -z "$root" ]]; then root="$first"; fi
  if [[ "$first" != "$root" ]]; then
    echo "ABORT: archive must contain exactly one top-level uploads directory." >&2
    exit 1
  fi
done
ROOT="$root"
DESTINATION="$TARGET_PARENT/$ROOT"
if [[ -L "$DESTINATION" ]]; then
  echo "ABORT: upload destination is a symlink." >&2
  exit 1
fi
if [[ -e "$DESTINATION" && ! -d "$DESTINATION" ]]; then
  echo "ABORT: upload destination exists but is not a directory." >&2
  exit 1
fi
if [[ "${RESTORE_UPLOADS_YES:-}" != "1" ]]; then
  echo "This will replace '$DESTINATION' with the backed-up upload directory."
  printf "Type the directory name to continue: "
  read -r answer
  [[ "$answer" == "$ROOT" ]] || { echo "Aborted."; exit 1; }
fi

tar -xzf "$ARCHIVE_FILE" -C "$STAGE" --no-same-owner --no-same-permissions --no-overwrite-dir
if [[ ! -d "$STAGE/$ROOT" || -L "$STAGE/$ROOT" ]]; then
  echo "ABORT: extracted archive does not contain a safe upload directory." >&2
  exit 1
fi

if [[ -e "$DESTINATION" ]]; then
  mv -- "$DESTINATION" "$STAGE/previous"
  HAD_PREVIOUS=1
fi
if ! mv -- "$STAGE/$ROOT" "$DESTINATION"; then
  echo "ABORT: could not install the restored upload directory." >&2
  exit 1
fi
COMMITTED=1

echo "Restored uploads to $DESTINATION."
