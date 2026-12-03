#!/usr/bin/env bash
# Parse the Prisma mysql:// DATABASE_URL using Node's standards-compliant URL
# parser. Values are NUL-delimited so encoded credentials may safely contain
# shell separators, whitespace or newlines without being re-parsed by Bash.
parse_database_url() {
  if [[ -z "${DATABASE_URL:-}" ]]; then
    echo "DATABASE_URL is not set." >&2
    return 1
  fi

  local -a values=()
  if ! mapfile -d '' -t values < <(DATABASE_URL="$DATABASE_URL" node -e '
    try {
      const url = new URL(process.env.DATABASE_URL);
      if (url.protocol !== "mysql:") throw new Error();
      const decode = (value) => decodeURIComponent(value);
      const path = url.pathname.startsWith("/") ? url.pathname.slice(1) : url.pathname;
      const host = url.hostname.startsWith("[") && url.hostname.endsWith("]")
        ? url.hostname.slice(1, -1) : url.hostname;
      const fields = [decode(url.username), decode(url.password), host, url.port || "3306", decode(path)];
      if (!fields[0] || !fields[2] || !fields[4] || fields[4].includes("/")
          || fields.some((field) => field.includes(String.fromCharCode(0)))) throw new Error();
      process.stdout.write(fields.join("\0") + "\0");
    } catch {
      process.stderr.write("DATABASE_URL must be a valid mysql:// URL with user, host and database.\n");
      process.exit(2);
    }
  '); then
    return 1
  fi
  if [[ "${#values[@]}" -ne 5 ]]; then
    echo "DATABASE_URL could not be parsed safely." >&2
    return 1
  fi

  DB_USER="${values[0]}"
  DB_PASS="${values[1]}"
  DB_HOST="${values[2]}"
  DB_PORT="${values[3]}"
  DB_NAME="${values[4]}"
  if [[ ! "$DB_PORT" =~ ^[0-9]+$ ]] || (( DB_PORT < 1 || DB_PORT > 65535 )); then
    echo "DATABASE_URL contains an invalid MySQL port." >&2
    return 1
  fi
}
