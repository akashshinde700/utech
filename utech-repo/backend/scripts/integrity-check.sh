#!/usr/bin/env bash
# Scheduled read-only ledger reconciliation with an explicit healthcheck ping.
set -euo pipefail

if [[ -z "${INTEGRITY_HEALTHCHECK_URL:-}" || "$INTEGRITY_HEALTHCHECK_URL" != https://* ]]; then
  echo "INTEGRITY_HEALTHCHECK_URL must be an HTTPS scheduled-job monitoring URL." >&2
  exit 1
fi
command -v curl >/dev/null 2>&1 || { echo "Required tool is missing: curl" >&2; exit 1; }

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR/.."

if npm run db:check-integrity; then
  curl --fail --silent --max-time 15 "$INTEGRITY_HEALTHCHECK_URL" >/dev/null
else
  status=$?
  curl --fail --silent --max-time 15 "${INTEGRITY_HEALTHCHECK_URL%/}/fail" >/dev/null || true
  exit "$status"
fi
