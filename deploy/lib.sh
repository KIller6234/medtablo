#!/usr/bin/env bash
# Shared helpers for the deploy/ scripts (sourced, runs nothing by itself).
# No function prints secret values.

# Application environment file (the same one systemd reads via EnvironmentFile=).
ENV_FILE="${ENV_FILE:-/etc/medtablo/medtablo.env}"

log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }
die() { log "ПОМИЛКА: $*" >&2; exit 1; }

# env_get KEY: prints the value of KEY from ENV_FILE (empty if absent).
# The file is NOT executed as shell: only the KEY=value line is read and quotes are stripped.
env_get() {
  local key="$1" line val
  [ -r "$ENV_FILE" ] || return 0
  line="$(grep -E "^${key}=" "$ENV_FILE" | tail -n 1 || true)"
  val="${line#*=}"
  val="${val%\"}"; val="${val#\"}"
  val="${val%\'}"; val="${val#\'}"
  printf '%s' "$val"
}

# pg_env_from_url URL: parses postgresql://user:pass@host:port/db and exports PGHOST, PGPORT, PGUSER,
# PGPASSWORD, PGDATABASE, so the password never appears in process arguments (visible in `ps`).
# The DB password must be a plain hex string (openssl rand -hex 24): percent-encoding is not supported.
pg_env_from_url() {
  local url="$1"
  local re='^postgres(ql)?://([^:@/]+)(:([^@/]*))?@([^:/]+)(:([0-9]+))?/([^?]+)(\?.*)?$'
  [[ "$url" =~ $re ]] || die "DATABASE_URL має вигляд postgresql://користувач:пароль@хост:порт/база"
  export PGUSER="${BASH_REMATCH[2]}"
  export PGPASSWORD="${BASH_REMATCH[4]}"
  export PGHOST="${BASH_REMATCH[5]}"
  export PGPORT="${BASH_REMATCH[7]:-5432}"
  export PGDATABASE="${BASH_REMATCH[8]}"
}
