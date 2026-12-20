#!/usr/bin/env bash
# MedTablo server pre-flight check: is this server ready for the platform upgrade (docs/UPGRADE_PLATFORM.md)?
#
# READ-ONLY. It changes nothing: no file is written (except, with --try-native, a throw-away `mktemp -d` directory
# that a trap removes), nothing is restarted, installed or deleted, no database row is changed (psql runs with
# default_transaction_read_only=on and SELECT only), pg_restore is only ever run with --list, `ufw` only as `status`.
# SECRETS: values of /etc/medtablo/*.env are never printed. The script prints variable NAMES and whether they are set.
# A few NON-secret values (paths, public URLs, a boolean) are read through the whitelist in env_public() to make
# decisions, and even they are not printed unless they are paths of this server.
#
# Usage: preflight.sh [options]
#   --online            also check DNS and https://<host>/api/health through Cloudflare (needs network)
#   --try-native        build argon2 and sharp for the INSTALLED node in a mktemp -d directory (needs the npm
#                       registry and a compiler; refuses to run as root; removes the directory on exit)
#   --check-dump        also check the newest dump: sha256 and `pg_restore --list` (reads the whole file)
#   --db-url-env NAME   name of an environment VARIABLE that holds a postgresql:// URL (database size and the number
#                       of applied migrations). The URL is taken from the process environment, never printed,
#                       never passed as an argument.
#   --host NAME         host for --online (default: host of PUBLIC_URL, else display.itbells.app)
#   -h, --help          this help
# Each item prints [OK] / [WARN] / [FAIL] / [SKIP] with a reason; the last line is
# `PREFLIGHT: N OK, N WARN, N FAIL, N SKIP`. Exit code: 0 when there is no FAIL, 1 otherwise, 2 for a usage error.
# Works as root or as the medtablo user; items that need root are reported as SKIP with the reason.
#
# Variables (also used by backup.sh): ENV_FILE, BACKUP_DIR, APK_STORAGE_DIR, OFFSITE_ENV_FILE.
# Test hooks (read-only paths): PF_OS_RELEASE, PF_MEMINFO, PF_CPUINFO, PF_PG_DIR, PF_PG_LIB_DIR, PF_NGINX_DIR,
# PF_SYSTEMD_DIR, PF_CRON_DIR, PF_APP_ROOT.
set -euo pipefail

PATH="$PATH:/usr/sbin:/sbin:/usr/local/sbin"
export LC_ALL=C

HERE="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" 2>/dev/null && pwd || echo /nonexistent)"

ENV_FILE="${ENV_FILE:-/etc/medtablo/medtablo.env}"
OFFSITE_ENV_FILE="${OFFSITE_ENV_FILE:-/etc/medtablo/offsite.env}"
OS_RELEASE_FILE="${PF_OS_RELEASE:-/etc/os-release}"
MEMINFO_FILE="${PF_MEMINFO:-/proc/meminfo}"
CPUINFO_FILE="${PF_CPUINFO:-/proc/cpuinfo}"
PG_DIR="${PF_PG_DIR:-/var/lib/postgresql}"
PG_LIB_DIR="${PF_PG_LIB_DIR:-/usr/lib/postgresql}"
NGINX_DIR="${PF_NGINX_DIR:-/etc/nginx}"
SYSTEMD_DIR="${PF_SYSTEMD_DIR:-/run/systemd/system}"
CRON_DIR="${PF_CRON_DIR:-/etc/cron.d}"
APP_ROOT="${PF_APP_ROOT:-/opt/medtablo}"

# Where the operator finds the fix (shown in the "what to do" block).
H_DISK="UPGRADE_PLATFORM.md, розділ 0"
H_STEP1="UPGRADE_PLATFORM.md, крок 1"
H_STEP2="UPGRADE_PLATFORM.md, крок 2"
H_STEP3="UPGRADE_PLATFORM.md, крок 3"
H_STEP4="UPGRADE_PLATFORM.md, крок 4"
H_STEP7="UPGRADE_PLATFORM.md, крок 7"
H_BACKUP="UPGRADE_PLATFORM.md, розділ 1; deploy/README.md, розділ 9"
H_OFFSITE="deploy/README.md, розділ «Офсайт-бекап»"
H_SVC="журнал: journalctl -u ІМ'Я_СЛУЖБИ -n 50 --no-pager; UPGRADE_PLATFORM.md, розділ 0"
H_SEC="docs/DEPLOY_DISPLAY.md, розділ про ufw; deploy/cloudflare.md, розділ 4"

ONLINE=0
TRY_NATIVE=0
CHECK_DUMP=0
DB_URL_VAR=""
HOST_OVERRIDE=""

usage() {
  printf '%s\n' \
    "Використання: preflight.sh [--online] [--try-native] [--check-dump] [--db-url-env ІМ'Я] [--host ДОМЕН]" \
    "Попередня перевірка сервера перед оновленням МедТабло. Лише читання: нічого не змінює, секретів не друкує." \
    "  --online          перевірити DNS і https://<домен>/api/health (потрібна мережа)" \
    "  --try-native      зібрати argon2 і sharp під встановлений Node у тимчасовому каталозі (npm-реєстр, не під root)" \
    "  --check-dump      перевірити найновіший дамп: sha256 і pg_restore --list" \
    "  --db-url-env ІМ'Я імʼя ЗМІННОЇ СЕРЕДОВИЩА з URL бази (розмір бази, кількість міграцій); сам URL не друкується" \
    "  --host ДОМЕН      домен для --online (типово хост із PUBLIC_URL, інакше display.itbells.app)" \
    "Код виходу: 0, якщо немає FAIL; 1, якщо є; 2 для помилки в аргументах."
}

while [ $# -gt 0 ]; do
  case "$1" in
    --online) ONLINE=1 ;;
    --try-native) TRY_NATIVE=1 ;;
    --check-dump) CHECK_DUMP=1 ;;
    --db-url-env)
      [ $# -ge 2 ] || { echo "ПОМИЛКА: --db-url-env потребує імʼя змінної" >&2; exit 2; }
      DB_URL_VAR="$2"
      shift
      ;;
    --host)
      [ $# -ge 2 ] || { echo "ПОМИЛКА: --host потребує домен" >&2; exit 2; }
      HOST_OVERRIDE="$2"
      shift
      ;;
    -h|--help) usage; exit 0 ;;
    *) echo "ПОМИЛКА: невідомий аргумент: $1" >&2; usage >&2; exit 2 ;;
  esac
  shift
done

if [ -n "$DB_URL_VAR" ] && ! [[ "$DB_URL_VAR" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
  echo "ПОМИЛКА: --db-url-env очікує імʼя змінної середовища (літери, цифри, _), а не значення" >&2
  exit 2
fi
if [ -n "$HOST_OVERRIDE" ] && ! [[ "$HOST_OVERRIDE" =~ ^[A-Za-z0-9][A-Za-z0-9.-]*$ ]]; then
  echo "ПОМИЛКА: --host очікує домен" >&2
  exit 2
fi

# ---------------------------------------------------------------------------------------------------------------
# Reporting
# ---------------------------------------------------------------------------------------------------------------
N_OK=0 N_WARN=0 N_FAIL=0 N_SKIP=0
TODO=()

emit() { # LEVEL MESSAGE [HINT]
  local level="$1" msg="$2" hint="${3:-}"
  case "$level" in
    OK) N_OK=$((N_OK + 1)) ;;
    WARN) N_WARN=$((N_WARN + 1)) ;;
    FAIL) N_FAIL=$((N_FAIL + 1)) ;;
    SKIP) N_SKIP=$((N_SKIP + 1)) ;;
  esac
  printf '[%s] %s\n' "$level" "$msg"
  if [ "$level" = WARN ] || [ "$level" = FAIL ]; then
    TODO+=("[$level] $msg${hint:+ → $hint}")
  fi
}
ok() { emit OK "$1"; }
warn() { emit WARN "$1" "${2:-}"; }
fail() { emit FAIL "$1" "${2:-}"; }
skip() { emit SKIP "$1"; }

have() { command -v "$1" >/dev/null 2>&1; }
is_uint() { [[ "${1:-}" =~ ^[0-9]+$ ]]; }

IS_ROOT=0
[ "$(id -u 2>/dev/null || echo 1)" = 0 ] && IS_ROOT=1
NOW="$(date +%s)"

NATIVE_TMP=""
cleanup() {
  if [ -n "$NATIVE_TMP" ] && [ -d "$NATIVE_TMP" ]; then
    case "$NATIVE_TMP" in
      */pf-native.*) rm -rf -- "$NATIVE_TMP" ;; # pf-allow-write
    esac
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# ---------------------------------------------------------------------------------------------------------------
# Reading the env files WITHOUT printing values
# ---------------------------------------------------------------------------------------------------------------
ENV_READABLE=0
if [ -f "$ENV_FILE" ] && [ -r "$ENV_FILE" ]; then ENV_READABLE=1; fi

# env_has NAME: true when NAME has a non-empty value that is not a <placeholder>. Only the exit code is used.
env_has() { [ "$ENV_READABLE" = 1 ] && grep -qE "^$1=[\"']?[^\"'[:space:]<]" "$ENV_FILE"; }
# env_long NAME N: the value has at least N characters (secrets must be long); only the exit code is used.
env_long() { [ "$ENV_READABLE" = 1 ] && grep -qE "^$1=[\"']?[^\"'[:space:]<].{$(($2 - 1)),}" "$ENV_FILE"; }
# env_marked NAME: the line exists but is empty or a <placeholder> (to explain "not set").
env_marked() { [ "$ENV_READABLE" = 1 ] && grep -qE "^$1=([\"']{0,2}|[\"']?<.*)$" "$ENV_FILE"; }

# env_public FILE NAME: prints the value of a NON-secret variable. Anything not in the whitelist prints nothing,
# so a secret cannot be read through this function by mistake.
# pf-env-whitelist: PUBLIC_URL|PLATFORM_ORIGINS|CABINET_ORIGIN|SUPERADMIN_BASE_PATH|CABINET_BASE_PATH|APK_STORAGE_DIR|BACKUP_DIR|MONITOR_DISK_PATH|CLOUDFLARE_MODE|OFFSITE_SSH_KEY
env_public() {
  case "$2" in
    PUBLIC_URL|PLATFORM_ORIGINS|CABINET_ORIGIN|SUPERADMIN_BASE_PATH|CABINET_BASE_PATH|APK_STORAGE_DIR|BACKUP_DIR|MONITOR_DISK_PATH|CLOUDFLARE_MODE|OFFSITE_SSH_KEY) ;;
    *) return 0 ;;
  esac
  [ -f "$1" ] && [ -r "$1" ] || return 0
  local line val
  line="$(grep -E "^$2=" "$1" | tail -n 1 || true)" # pf-env-public
  val="${line#*=}"
  val="${val%$'\r'}"
  val="${val%\"}"; val="${val#\"}"
  val="${val%\'}"; val="${val#\'}"
  printf '%s' "$val"
}

# Directories used by several checks: the process environment wins (as in backup.sh), then the env file, then defaults.
BACKUP_DIR="${BACKUP_DIR:-$(env_public "$ENV_FILE" BACKUP_DIR)}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/medtablo}"
APK_DIR="${APK_STORAGE_DIR:-$(env_public "$ENV_FILE" APK_STORAGE_DIR)}"
APK_DIR="${APK_DIR:-/var/lib/medtablo/apk}"

file_mode() { stat -c '%a' "$1" 2>/dev/null || true; }
file_owner() { stat -c '%U:%G' "$1" 2>/dev/null || true; }
age_hours() { local m; m="$(stat -c %Y "$1" 2>/dev/null || echo "$NOW")"; echo $(((NOW - m) / 3600)); }
gb_text() { printf '%d.%d' "$(($1 / 1048576))" "$((($1 * 10 / 1048576) % 10))"; }

# ---------------------------------------------------------------------------------------------------------------
# OS and resources
# ---------------------------------------------------------------------------------------------------------------
check_os() {
  if [ ! -r "$OS_RELEASE_FILE" ]; then skip "ОС: не вдалося прочитати $OS_RELEASE_FILE"; return; fi
  local id ver pretty
  id="$(grep -E '^ID=' "$OS_RELEASE_FILE" | head -n 1 | cut -d= -f2 | tr -d '"' || true)"
  ver="$(grep -E '^VERSION_ID=' "$OS_RELEASE_FILE" | head -n 1 | cut -d= -f2 | tr -d '"' || true)"
  pretty="$(grep -E '^PRETTY_NAME=' "$OS_RELEASE_FILE" | head -n 1 | cut -d= -f2 | tr -d '"' || true)"
  if [ "$id" = ubuntu ] && [ "$ver" = "24.04" ]; then
    ok "ОС: $pretty"
  else
    warn "ОС: ${pretty:-невідома} (очікується Ubuntu 24.04; документи й скрипти перевірялись лише на ній)" "$H_DISK"
  fi
}

check_disk() { # PATH
  local path="$1" line total avail pct gb
  if [ ! -e "$path" ]; then skip "Диск ($path): шляху немає на цьому сервері"; return; fi
  line="$(df -Pk -- "$path" 2>/dev/null | tail -n 1 || true)"
  total="$(awk '{print $2}' <<<"$line")"
  avail="$(awk '{print $4}' <<<"$line")"
  if ! is_uint "$total" || ! is_uint "$avail" || [ "$total" -eq 0 ]; then
    skip "Диск ($path): df не дав результату (немає прав?)"
    return
  fi
  pct=$((avail * 100 / total))
  gb="$(gb_text "$avail")"
  if [ "$avail" -lt 2097152 ]; then
    fail "Диск ($path): вільно лише $gb ГБ ($pct%): менше 2 ГБ, збірка релізу не вміститься" "$H_DISK"
  elif [ "$pct" -lt 15 ] || [ "$avail" -lt 5242880 ]; then
    warn "Диск ($path): вільно $gb ГБ ($pct%): менше за поріг моніторингу (15% і 5 ГБ)" "$H_DISK"
  else
    ok "Диск ($path): вільно $gb ГБ ($pct%)"
  fi
}

check_memory() {
  if [ ! -r "$MEMINFO_FILE" ]; then skip "Пам'ять: не вдалося прочитати $MEMINFO_FILE"; return; fi
  local total avail swap
  total="$(awk '/^MemTotal:/ {print $2}' "$MEMINFO_FILE")"
  avail="$(awk '/^MemAvailable:/ {print $2}' "$MEMINFO_FILE")"
  swap="$(awk '/^SwapTotal:/ {print $2}' "$MEMINFO_FILE")"
  if ! is_uint "$total" || ! is_uint "$avail"; then skip "Пам'ять: невідомий формат $MEMINFO_FILE"; return; fi
  if [ "$avail" -lt 1572864 ]; then
    warn "Пам'ять: доступно $(gb_text "$avail") ГБ з $(gb_text "$total") ГБ (для збірки Vite потрібно не менше 1,5 ГБ)" "$H_DISK"
  else
    ok "Пам'ять: доступно $(gb_text "$avail") ГБ з $(gb_text "$total") ГБ"
  fi
  if ! is_uint "$swap"; then swap=0; fi
  if [ "$swap" -eq 0 ] && [ "$total" -lt 4194304 ]; then
    warn "Swap: немає, а пам'яті менше 4 ГБ (збірка може впасти через брак пам'яті)" "$H_DISK"
  else
    ok "Swap: $(gb_text "$swap") ГБ"
  fi
}

check_cpu() {
  if [ ! -r "$CPUINFO_FILE" ] || ! grep -q '^flags' "$CPUINFO_FILE"; then
    skip "CPU (SSE4.2): немає списку flags (не x86?)"
    return
  fi
  if grep -qw sse4_2 "$CPUINFO_FILE"; then
    ok "CPU (SSE4.2): є (потрібен бібліотеці sharp)"
  else
    fail "CPU (SSE4.2): немає, sharp не запуститься" "$H_DISK"
  fi
}

# ---------------------------------------------------------------------------------------------------------------
# Node.js
# ---------------------------------------------------------------------------------------------------------------
NODE_BIN=""
NODE_VER=""
check_node() {
  NODE_BIN="$(command -v node || true)"
  if [ -z "$NODE_BIN" ]; then fail "Node.js: не знайдено в PATH" "$H_STEP1"; return; fi
  NODE_VER="$("$NODE_BIN" -v 2>/dev/null || true)"
  local major="${NODE_VER#v}"
  major="${major%%.*}"
  if ! is_uint "$major"; then fail "Node.js: не вдалося визначити версію ($NODE_BIN)" "$H_STEP1"; return; fi
  if [ "$major" -eq 22 ]; then
    ok "Node.js: $NODE_VER (потрібна гілка 22 LTS)"
  elif [ "$major" -eq 20 ]; then
    warn "Node.js: $NODE_VER: потрібне оновлення до 22 LTS, UPGRADE крок 1" "$H_STEP1"
  elif [ "$major" -gt 22 ]; then
    warn "Node.js: $NODE_VER новіший за 22 LTS (перевірялось на 22)" "$H_STEP1"
  else
    fail "Node.js: $NODE_VER занадто старий, потрібна гілка 22 LTS" "$H_STEP1"
  fi
}

check_node_source() {
  [ -n "$NODE_BIN" ] || return 0
  local pkg
  case "$NODE_BIN" in
    */.nvm/*|*/nvm/*)
      warn "Node.js (джерело): node з nvm ($NODE_BIN): systemd і користувач medtablo його не побачать, потрібен NodeSource" "$H_STEP1"
      return
      ;;
  esac
  pkg="$(dpkg-query -W -f='${Version}' nodejs 2>/dev/null || true)"
  if [[ "$pkg" == *nodesource* ]]; then
    ok "Node.js (джерело): NodeSource, пакет nodejs $pkg"
  elif [ -n "$pkg" ]; then
    warn "Node.js (джерело): пакет nodejs $pkg не з NodeSource (оновлення до 22 робиться через NodeSource)" "$H_STEP1"
  else
    warn "Node.js (джерело): node ($NODE_BIN) не з apt-пакета (nvm чи ручне встановлення?), NodeSource не знайдено" "$H_STEP1"
  fi
}

check_toolchain() {
  local missing=() t
  have gcc || have cc || missing+=("gcc")
  for t in make python3; do have "$t" || missing+=("$t"); done
  if [ "${#missing[@]}" -eq 0 ]; then
    ok "Збірка нативних модулів: gcc, make, python3 є (потрібні argon2)"
  else
    warn "Збірка нативних модулів: бракує ${missing[*]} (пакети build-essential і python3), argon2 не збереться" "$H_STEP1"
  fi
}

pkg_version() { # NAME: the version range from apps/server/package.json next to this script, else latest
  local f="$HERE/../apps/server/package.json" v=""
  if [ -r "$f" ]; then
    v="$(grep -oE "\"$1\": *\"[^\"]+\"" "$f" | head -n 1 | sed -E 's/.*: *"([^"]+)"/\1/' || true)"
  fi
  printf '%s' "${v:-latest}"
}

check_native() {
  if [ "$TRY_NATIVE" != 1 ]; then
    skip "Нативні модулі (argon2, sharp): не перевірялось; додайте --try-native (потрібні npm-реєстр і компілятор)"
    return
  fi
  if [ "$IS_ROOT" = 1 ]; then
    skip "Нативні модулі (argon2, sharp): під root не запускаю npm install; запустіть від medtablo: sudo -u medtablo -H bash preflight.sh --try-native"
    return
  fi
  if [ -z "$NODE_BIN" ] || ! have npm; then
    fail "Нативні модулі (argon2, sharp): немає node або npm" "$H_STEP1"
    return
  fi
  local argon sharpv
  argon="$(pkg_version argon2)"
  sharpv="$(pkg_version sharp)"
  NATIVE_TMP="$(mktemp -d "${TMPDIR:-/tmp}/pf-native.XXXXXX")" # pf-allow-write
  printf '{"name":"pf-native","private":true}\n' > "$NATIVE_TMP/package.json" # pf-allow-write
  # Same recipe as deploy.sh: install without scripts, then rebuild argon2 (node-gyp-build compiles when the binary is bad).
  if ! ( cd "$NATIVE_TMP" && env HOME="$NATIVE_TMP" TMPDIR="$NATIVE_TMP" npm_config_cache="$NATIVE_TMP/npm-cache" npm_config_update_notifier=false timeout 900 npm install --prefix "$NATIVE_TMP" --ignore-scripts --no-audit --no-fund "argon2@$argon" "sharp@$sharpv" >/dev/null 2>&1 ); then # pf-allow-write
    fail "Нативні модулі (argon2@$argon, sharp@$sharpv): npm install не вдався (мережа, реєстр?)" "$H_STEP1"
    return
  fi
  if ! ( cd "$NATIVE_TMP" && env HOME="$NATIVE_TMP" TMPDIR="$NATIVE_TMP" npm_config_cache="$NATIVE_TMP/npm-cache" timeout 900 npm rebuild --prefix "$NATIVE_TMP" argon2 >/dev/null 2>&1 ); then # pf-allow-write
    fail "Нативні модулі (argon2@$argon): збірка з коду не вдалася (потрібні build-essential і python3)" "$H_STEP1"
    return
  fi
  if ( cd "$NATIVE_TMP" && env HOME="$NATIVE_TMP" TMPDIR="$NATIVE_TMP" node -e 'const a=require("argon2"),s=require("sharp");(async()=>{const h=await a.hash("x",{type:a.argon2id});if(!(await a.verify(h,"x")))process.exit(1);await s({create:{width:2,height:2,channels:3,background:"#fff"}}).png().toBuffer()})().catch(()=>process.exit(1))' >/dev/null 2>&1 ); then
    ok "Нативні модулі: argon2@$argon і sharp@$sharpv збираються й працюють під node $NODE_VER (тимчасовий каталог прибрано)"
  else
    fail "Нативні модулі: argon2 або sharp зібрались, але не працюють під node $NODE_VER" "$H_STEP1"
  fi
}

# ---------------------------------------------------------------------------------------------------------------
# PostgreSQL
# ---------------------------------------------------------------------------------------------------------------
SS_OUT=""
have ss && SS_OUT="$(ss -ltnp 2>/dev/null || true)"

port_lines() { awk -v p=":$1" '$1=="LISTEN" { a=$4; if (substr(a, length(a)-length(p)+1)==p) print }' <<<"$SS_OUT"; }
is_loopback_addr() { case "${1%:*}" in 127.*|'[::1]') return 0 ;; *) return 1 ;; esac; }

check_pg_version() {
  local major="" d src=""
  for d in "$PG_DIR"/* "$PG_LIB_DIR"/*; do
    [ -d "$d" ] || continue
    d="${d##*/}"
    if is_uint "$d" && { [ -z "$major" ] || [ "$d" -gt "$major" ]; }; then major="$d"; src="каталоги PostgreSQL"; fi
  done
  if [ -z "$major" ] && have psql; then
    major="$(psql --version 2>/dev/null | grep -oE '[0-9]+' | head -n 1 || true)"
    src="psql --version (клієнт)"
  fi
  if [ -z "$major" ]; then fail "PostgreSQL (версія): PostgreSQL не знайдено на цьому сервері" "UPGRADE_PLATFORM.md, розділ 0"; return; fi
  if [ "$major" = 16 ]; then ok "PostgreSQL (версія): 16 ($src)"; else warn "PostgreSQL (версія): $major ($src); очікується 16" "UPGRADE_PLATFORM.md, розділ 0"; fi
}

check_pg_port() {
  if [ -z "$SS_OUT" ]; then skip "PostgreSQL (порт 5432): немає ss або він нічого не показав"; return; fi
  local l addr any=0 public=0
  while IFS= read -r l; do
    [ -n "$l" ] || continue
    any=1
    addr="$(awk '{print $4}' <<<"$l")"
    is_loopback_addr "$addr" || public=1
  done <<<"$(port_lines 5432)"
  if [ "$public" = 1 ]; then
    fail "PostgreSQL (порт 5432): слухає не лише 127.0.0.1 (0.0.0.0 чи зовнішня адреса): база відкрита назовні" "$H_SEC"
  elif [ "$any" = 1 ]; then
    ok "PostgreSQL (порт 5432): слухає лише 127.0.0.1"
  else
    warn "PostgreSQL (порт 5432): не слухає TCP (лише unix-сокет?), а DATABASE_URL очікує 127.0.0.1:5432" "$H_DISK"
  fi
}

check_pg_ready() {
  if ! have pg_isready; then skip "PostgreSQL (pg_isready): утиліти немає в PATH (postgresql-client)"; return; fi
  if pg_isready -t 3 >/dev/null 2>&1; then
    ok "PostgreSQL (pg_isready): приймає з'єднання"
  else
    fail "PostgreSQL (pg_isready): не приймає з'єднань" "$H_SVC"
  fi
}

# db_probe: runs in a subshell (called through $(...)), so the PG* variables with the password never reach other
# commands. Prints key=value lines without secrets. Read-only session.
db_probe() {
  local url="${!DB_URL_VAR:-}"
  local re='^postgres(ql)?://([^:@/]+)(:([^@/]*))?@([^:/]+)(:([0-9]+))?/([^?]+)(\?.*)?$'
  [[ "$url" =~ $re ]] || { echo "bad=url"; return 0; }
  export PGUSER="${BASH_REMATCH[2]}" PGPASSWORD="${BASH_REMATCH[4]}" PGHOST="${BASH_REMATCH[5]}"
  export PGPORT="${BASH_REMATCH[7]:-5432}" PGDATABASE="${BASH_REMATCH[8]}"
  export PGOPTIONS="-c default_transaction_read_only=on -c statement_timeout=15000" PGCONNECT_TIMEOUT=5
  local v s m
  v="$(psql --no-psqlrc -w -At -c "select current_setting('server_version')" 2>/dev/null)" || { echo "bad=connect"; return 0; }
  s="$(psql --no-psqlrc -w -At -c "select pg_size_pretty(pg_database_size(current_database()))" 2>/dev/null)" || s=""
  m="$(psql --no-psqlrc -w -At -c "select count(*) filter (where finished_at is not null), count(*) filter (where finished_at is null and rolled_back_at is null) from _prisma_migrations" 2>/dev/null)" || m=""
  echo "ver=$v"
  echo "size=$s"
  echo "mig=$m"
}

check_db() {
  if [ -z "$DB_URL_VAR" ]; then
    skip "БД (розмір, міграції): не перевірялось; задайте --db-url-env ІМ'Я_ЗМІННОЇ із URL бази (див. deploy/README.md)"
    return
  fi
  if [ -z "${!DB_URL_VAR:-}" ]; then skip "БД: змінна $DB_URL_VAR порожня або не задана в середовищі процесу"; return; fi
  if ! have psql; then skip "БД: psql немає в PATH (postgresql-client)"; return; fi
  local out ver size mig applied unfinished
  out="$(db_probe)"
  if grep -q '^bad=url' <<<"$out"; then fail "БД: значення $DB_URL_VAR не схоже на postgresql://користувач:пароль@хост:порт/база" "$H_DISK"; return; fi
  if grep -q '^bad=connect' <<<"$out" || [ -z "$out" ]; then
    fail "БД: не вдалося підключитись або виконати запит (адреса й пароль не друкуються; перевірте змінну й що PostgreSQL працює)" "$H_DISK"
    return
  fi
  ver="$(sed -n 's/^ver=//p' <<<"$out" | head -n 1)"
  size="$(sed -n 's/^size=//p' <<<"$out" | head -n 1)"
  mig="$(sed -n 's/^mig=//p' <<<"$out" | head -n 1)"
  [ -z "$ver" ] || ok "БД (версія сервера): $ver"
  [ -z "$size" ] || ok "БД (розмір): $size"
  applied="${mig%%|*}"
  unfinished="${mig#*|}"
  if ! is_uint "$applied" || ! is_uint "$unfinished"; then
    warn "БД (кількість міграцій): не вдалося прочитати _prisma_migrations" "UPGRADE_PLATFORM.md, розділ 5"
  elif [ "$unfinished" -gt 0 ]; then
    fail "БД (міграції): $unfinished не завершена (finished_at порожнє): база в проміжному стані, не оновлюйте" "UPGRADE_PLATFORM.md, крок 6, таблиця помилок"
  elif [ "$applied" -eq 9 ]; then
    ok "БД (кількість міграцій): застосовано 9, як очікується на проді v0.5"
  elif [ "$applied" -gt 9 ]; then
    warn "БД (кількість міграцій): застосовано $applied, більше за 9 (оновлення вже виконувалось чи частково?)" "UPGRADE_PLATFORM.md, розділ 5"
  else
    fail "БД (кількість міграцій): застосовано $applied, менше за 9: прод не такий, як припущено в документі" "UPGRADE_PLATFORM.md, розділ 0"
  fi
}

# ---------------------------------------------------------------------------------------------------------------
# systemd
# ---------------------------------------------------------------------------------------------------------------
UNIT_TEXT=""
check_systemd() {
  if ! have systemctl || [ ! -d "$SYSTEMD_DIR" ]; then
    skip "systemd: не запущено або systemctl немає (контейнер, WSL без systemd): служби й юніт не перевірено"
    return
  fi
  local u st en rw
  for u in medtablo postgresql nginx; do
    st="$(systemctl is-active "$u" 2>/dev/null || true)"
    if [ "$st" = active ]; then
      ok "systemd $u: active"
    else
      fail "systemd $u: ${st:-невідомо} (очікується active)" "$H_SVC"
    fi
  done
  en="$(systemctl is-enabled medtablo 2>/dev/null || true)"
  if [ "$en" = enabled ]; then
    ok "systemd medtablo (автозапуск): enabled"
  else
    warn "systemd medtablo (автозапуск): ${en:-невідомо}: після перезавантаження VPS сервіс не підніметься (systemctl enable medtablo, deploy/README.md, розділ 8)" "$H_SVC"
  fi
  UNIT_TEXT="$(systemctl cat medtablo 2>/dev/null || true)"
  if [ -z "$UNIT_TEXT" ]; then fail "Юніт medtablo: systemctl cat не знайшов юніт" "$H_STEP3"; return; fi
  if grep -qE '^User=medtablo[[:space:]]*$' <<<"$UNIT_TEXT"; then ok "Юніт medtablo (User=medtablo): так"; else fail "Юніт medtablo (User=): не medtablo: сервіс не має працювати від root" "$H_STEP3"; fi
  if grep -qE '^EnvironmentFile=' <<<"$UNIT_TEXT"; then ok "Юніт medtablo (EnvironmentFile=): задано"; else fail "Юніт medtablo (EnvironmentFile=): немає, змінні середовища не підтягнуться" "$H_STEP3"; fi
  rw="$(grep -E '^ReadWritePaths=' <<<"$UNIT_TEXT" || true)"
  if grep -qF -- "$APK_DIR" <<<"$rw"; then
    ok "Юніт medtablo (ReadWritePaths): включає каталог APK"
  else
    warn "Юніт medtablo (ReadWritePaths): немає запису для каталогу APK: завантаження APK не запишеться (ProtectSystem=strict)" "$H_STEP3"
  fi
  if grep -qE '^InaccessiblePaths=.*offsite' <<<"$UNIT_TEXT"; then
    ok "Юніт medtablo (InaccessiblePaths): ключ і конфіг офсайт-бекапу закриті від Node"
  else
    warn "Юніт medtablo (InaccessiblePaths): немає (старий юніт): оновіть medtablo.service з релізу" "$H_STEP3"
  fi
}

check_unit_node() {
  [ -n "$UNIT_TEXT" ] || return 0
  local exec t unit_node="" unit_ver
  exec="$(grep -E '^ExecStart=' <<<"$UNIT_TEXT" | tail -n 1 || true)"
  exec="${exec#ExecStart=}"
  exec="${exec#[-@+!:]}"
  for t in $exec; do
    case "$t" in */node|node) unit_node="$t" ;; esac
  done
  if [ -z "$unit_node" ]; then skip "Node.js (юніт): у ExecStart не знайдено шляху до node"; return; fi
  if [ "${unit_node#/}" = "$unit_node" ]; then unit_node="$(command -v "$unit_node" || true)"; fi
  if [ -z "$unit_node" ] || [ ! -x "$unit_node" ]; then
    fail "Node.js (юніт): ExecStart вказує на node, якого немає або який не виконується ($unit_node)" "$H_STEP1"
    return
  fi
  unit_ver="$("$unit_node" -v 2>/dev/null || true)"
  if [ -n "$NODE_VER" ] && [ "$unit_ver" != "$NODE_VER" ]; then
    warn "Node.js (юніт): systemd запускає $unit_node ($unit_ver), а в PATH $NODE_VER: перезапуск підхопить саме перший" "$H_STEP1"
  else
    ok "Node.js (юніт): systemd запускає той самий node ($unit_ver), $unit_node"
  fi
}

check_user() {
  if id medtablo >/dev/null 2>&1; then ok "Користувач medtablo: є"; else fail "Користувач medtablo: немає (deploy/README.md, розділ 1)" "$H_STEP1"; fi
}

# ---------------------------------------------------------------------------------------------------------------
# nginx
# ---------------------------------------------------------------------------------------------------------------
check_nginx() {
  local ver="" text="" src=""
  if have nginx; then
    ver="$(nginx -v 2>&1 | head -n 1 || true)"
    ok "nginx (версія): ${ver#nginx version: }"
  else
    skip "nginx: не знайдено в PATH"
  fi
  if have nginx && [ "$IS_ROOT" = 1 ]; then
    if nginx -t >/dev/null 2>&1; then
      ok "nginx (nginx -t): синтаксис конфігурації коректний"
      text="$(nginx -T 2>/dev/null || true)"
      src="nginx -T"
    else
      fail "nginx (nginx -t): конфігурація не проходить перевірку (nginx -t)" "$H_STEP4"
    fi
  elif have nginx; then
    skip "nginx (nginx -t): потрібен root; запустіть від root, щоб перевірити синтаксис"
  fi
  if [ -z "$text" ] && [ -d "$NGINX_DIR" ]; then
    text="$(grep -RhsI -v '^[[:space:]]*#' "$NGINX_DIR" 2>/dev/null || true)"
    src="файли $NGINX_DIR"
  fi
  if [ -z "$text" ]; then skip "nginx (конфіг): вміст не прочитано (немає прав або каталогу): перевірки server_name і location пропущено"; return; fi
  if grep -qE 'server_name[^;]*display\.itbells\.app' <<<"$text"; then
    ok "nginx (server_name): display.itbells.app знайдено ($src)"
  else
    warn "nginx (server_name): display.itbells.app не знайдено ($src): сайт у FastPanel налаштований під інший домен?" "$H_STEP4"
  fi
  if grep -qE 'location[^{]*/admin/' <<<"$text"; then ok "nginx (location /admin/): є"; else warn "nginx (location /admin/): немає" "$H_STEP4"; fi
  if grep -qE 'location[^{]*/organization/' <<<"$text"; then
    ok "nginx (location /organization/): є"
  else
    warn "nginx (location /organization/): ще немає: кабінет закладу переїжджає сюди, оновіть фрагмент nginx" "$H_STEP4"
  fi
  if grep -qE 'location[[:space:]]+\^~[[:space:]]+/widget/' <<<"$text"; then
    ok "nginx (location /widget/): є"
  else
    warn "nginx (location /widget/): немає: віджет для сайту закладу не відкриється, замініть фрагмент сайту й medtablo-zones.conf" "$H_STEP4"
  fi
  if grep -qE 'location[^{]*/ws' <<<"$text" && grep -qiE 'proxy_set_header[[:space:]]+Upgrade' <<<"$text"; then
    ok "nginx (/ws): location з Upgrade для WebSocket є"
  else
    warn "nginx (/ws): немає location /ws із proxy_set_header Upgrade: табло не отримуватимуть зміни миттєво" "$H_STEP4"
  fi
  if grep -qE 'limit_req_zone[^;]*zone=apk_upload' <<<"$text"; then
    ok "nginx (zone apk_upload): оголошено"
  else
    warn "nginx (zone apk_upload): не оголошено в http (conf.d/medtablo-zones.conf): новий фрагмент сайту не пройде nginx -t" "$H_STEP4"
  fi
  if grep -qE 'limit_req_zone[^;]*zone=widget' <<<"$text"; then
    ok "nginx (zone widget): оголошено"
  else
    warn "nginx (zone widget): не оголошено в http: перевстановіть conf.d/medtablo-zones.conf, інакше новий фрагмент сайту не пройде nginx -t" "$H_STEP4"
  fi
}

# ---------------------------------------------------------------------------------------------------------------
# env file (names only)
# ---------------------------------------------------------------------------------------------------------------
check_env() {
  if [ ! -e "$ENV_FILE" ]; then fail "env-файл: $ENV_FILE не існує (не розгорнуто чи інший шлях: змінна ENV_FILE)" "$H_STEP2"; return; fi
  local mode owner m
  mode="$(file_mode "$ENV_FILE")"
  owner="$(file_owner "$ENV_FILE")"
  if is_uint "$mode"; then
    m=$((8#$mode))
    if [ $((m & 7)) -ne 0 ]; then
      fail "env-файл: права $mode: доступний усім користувачам сервера; має бути 600 або 640 (root:medtablo)" "$H_STEP2"
    elif [ $((m & 31)) -ne 0 ]; then
      warn "env-файл: права $mode: група може писати; має бути 600 або 640" "$H_STEP2"
    else
      ok "env-файл: права $mode"
    fi
  fi
  case "$owner" in
    root:medtablo|root:root|medtablo:medtablo) ok "env-файл (власник): $owner" ;;
    *) warn "env-файл (власник): $owner (очікується root:medtablo або medtablo:medtablo)" "$H_STEP2" ;;
  esac
  if [ "$ENV_READABLE" != 1 ]; then
    skip "env-файл (змінні): файл не читається цим користувачем (потрібен root чи група medtablo): імена змінних не перевірено"
    return
  fi
  local n missing=() empty=()
  for n in DATABASE_URL PUBLIC_URL SESSION_SECRET; do env_has "$n" || missing+=("$n"); done
  if [ "${#missing[@]}" -gt 0 ]; then
    fail "env-файл (обов'язкові): бракує ${missing[*]}: сервер у продакшні не стартує" "$H_STEP2"
  else
    ok "env-файл (обов'язкові): DATABASE_URL, PUBLIC_URL, SESSION_SECRET задано"
  fi
  if env_has SESSION_SECRET && ! env_long SESSION_SECRET 32; then
    fail "env-файл (SESSION_SECRET): коротший за 32 символи: сервер не стартує" "$H_STEP2"
  fi
  missing=()
  for n in QUEUE_KEY_SECRET UKRAINEALARM_TOKEN CLOUDFLARE_MODE; do env_has "$n" || missing+=("$n"); done
  if [ "${#missing[@]}" -gt 0 ]; then
    warn "env-файл (поточні змінні v0.5): бракує ${missing[*]} (черга не збереже ключ, тривоги без даних, режим Cloudflare)" "$H_STEP2"
  else
    ok "env-файл (поточні змінні v0.5): QUEUE_KEY_SECRET, UKRAINEALARM_TOKEN, CLOUDFLARE_MODE задано"
  fi
  missing=()
  for n in PLATFORM_KEY_SECRET PLATFORM_ORIGINS CABINET_ORIGIN APK_STORAGE_DIR BACKUP_DIR MONITOR_DISK_PATH; do
    if env_has "$n"; then continue; fi
    if env_marked "$n"; then empty+=("$n"); else missing+=("$n"); fi
  done
  if [ "${#missing[@]}" -gt 0 ] || [ "${#empty[@]}" -gt 0 ]; then
    warn "env-файл (змінні платформи): бракує ${missing[*]:-—}; порожні або <заглушка>: ${empty[*]:-—}" "$H_STEP2"
  else
    ok "env-файл (змінні платформи): PLATFORM_KEY_SECRET, PLATFORM_ORIGINS, CABINET_ORIGIN, APK_STORAGE_DIR, BACKUP_DIR, MONITOR_DISK_PATH задано"
  fi
  if env_has PLATFORM_KEY_SECRET && ! env_long PLATFORM_KEY_SECRET 32; then
    fail "env-файл (PLATFORM_KEY_SECRET): коротший за 32 символи: сервер не стартує" "$H_STEP2"
  fi
  local pub plat cab
  pub="$(env_public "$ENV_FILE" PUBLIC_URL)"
  plat="$(env_public "$ENV_FILE" PLATFORM_ORIGINS)"
  cab="$(env_public "$ENV_FILE" CABINET_ORIGIN)"
  if [ -n "$pub" ] && [[ "$pub" != https://* ]]; then warn "env-файл (PUBLIC_URL): не https: у продакшні cookie сесії Secure потребують https" "$H_STEP2"; fi
  if [ -n "$pub" ] && [ -n "$plat" ] && [ -n "$cab" ]; then
    if [ "${pub%/}" = "${plat%/}" ] && [ "${pub%/}" = "${cab%/}" ]; then
      ok "env-файл (адреси): PUBLIC_URL, PLATFORM_ORIGINS, CABINET_ORIGIN однакові (одна адреса, ADR 0027)"
    else
      warn "env-файл (адреси): PUBLIC_URL, PLATFORM_ORIGINS, CABINET_ORIGIN мають збігатися (без піддомену super.)" "$H_STEP2"
    fi
  fi
  if [ "$(env_public "$ENV_FILE" CLOUDFLARE_MODE)" = true ]; then
    ok "env-файл (CLOUDFLARE_MODE): true"
  elif env_has CLOUDFLARE_MODE; then
    warn "env-файл (CLOUDFLARE_MODE): не true, а домен за Cloudflare: IP клієнта визначатиметься неправильно" "$H_STEP2"
  fi
  local opt=() half=()
  if env_has TELEGRAM_BOT_TOKEN && env_has TELEGRAM_CHAT_ID; then opt+=("TELEGRAM_*"); elif env_has TELEGRAM_BOT_TOKEN || env_has TELEGRAM_CHAT_ID; then half+=("TELEGRAM_BOT_TOKEN і TELEGRAM_CHAT_ID потрібні обидві"); fi
  if env_has SMTP_HOST && env_has SMTP_FROM; then opt+=("SMTP_*"); elif env_has SMTP_HOST || env_has SMTP_FROM; then half+=("SMTP_HOST і SMTP_FROM потрібні обидві"); fi
  # Names only: the values are never printed. The server refuses to start with one of the two.
  if env_has SMTP_HOST; then
    if { env_has SMTP_USER && ! env_has SMTP_PASS; } || { env_has SMTP_PASS && ! env_has SMTP_USER; }; then half+=("SMTP_USER і SMTP_PASS задаються тільки разом (інакше сервер не стартує)"); fi
  fi
  if [ "${#half[@]}" -gt 0 ]; then
    warn "env-файл (необов'язкові): задано лише половину пари: ${half[*]}; без пари функція вимкнена" "$H_STEP2"
  elif [ "${#opt[@]}" -gt 0 ]; then
    ok "env-файл (необов'язкові): задано ${opt[*]// /, }"
  else
    skip "env-файл (необов'язкові): TELEGRAM_* і SMTP_* не задано (сповіщення й листи вимкнені; це дозволено)"
  fi
}

# ---------------------------------------------------------------------------------------------------------------
# Backups
# ---------------------------------------------------------------------------------------------------------------
check_backups() {
  if [ ! -d "$BACKUP_DIR" ]; then fail "Бекап (каталог): $BACKUP_DIR не існує" "$H_BACKUP"; return; fi
  if [ ! -r "$BACKUP_DIR" ] || [ ! -x "$BACKUP_DIR" ]; then
    skip "Бекап: каталог $BACKUP_DIR недоступний цьому користувачеві (потрібен root або medtablo)"
    return
  fi
  local mode
  mode="$(file_mode "$BACKUP_DIR")"
  if [ "$mode" = 700 ]; then ok "Бекап (каталог): права 700"; else warn "Бекап (каталог): права $mode, очікується 700 (там дампи з даними закладів)" "$H_BACKUP"; fi
  local marker="$BACKUP_DIR/.last-success" h
  if [ -f "$marker" ]; then
    h="$(age_hours "$marker")"
    if [ "$h" -le 26 ]; then ok "Бекап (.last-success): оновлено $h год тому"; else warn "Бекап (.last-success): оновлено $h год тому, старіший за 26 год: щоденний бекап не працює" "$H_BACKUP"; fi
  else
    warn "Бекап (.last-success): немає (старий backup.sh без маркера чи жодного щоденного бекапу): маркер з'явиться після backup.sh daily нової версії" "$H_BACKUP"
  fi
  shopt -s nullglob
  local dumps=("$BACKUP_DIR"/medtablo-daily-*.dump)
  shopt -u nullglob
  if [ "${#dumps[@]}" -eq 0 ]; then
    fail "Бекап (останній дамп): немає жодного medtablo-daily-*.dump у $BACKUP_DIR: бекап не працює" "$H_BACKUP"
    return
  fi
  LATEST_DUMP="${dumps[${#dumps[@]} - 1]}"
  local size hrs
  size="$(stat -c %s "$LATEST_DUMP" 2>/dev/null || echo 0)"
  hrs="$(age_hours "$LATEST_DUMP")"
  if [ "$size" -lt 2048 ]; then
    fail "Бекап (останній дамп): ${LATEST_DUMP##*/} має підозріло малий розмір ($size байт)" "$H_BACKUP"
  elif [ "$hrs" -gt 50 ]; then
    fail "Бекап (останній дамп): ${LATEST_DUMP##*/}, вік $hrs год (старіший за 50 год), $size байт" "$H_BACKUP"
  elif [ "$hrs" -gt 26 ]; then
    warn "Бекап (останній дамп): ${LATEST_DUMP##*/}, вік $hrs год (старіший за 26 год), $size байт" "$H_BACKUP"
  else
    ok "Бекап (останній дамп): ${LATEST_DUMP##*/}, вік $hrs год, $size байт"
  fi
}
LATEST_DUMP=""

check_dump_integrity() {
  if [ "$CHECK_DUMP" != 1 ]; then skip "Бекап (цілісність): не перевірялось; додайте --check-dump (читає весь дамп)"; return; fi
  if [ -z "$LATEST_DUMP" ]; then skip "Бекап (цілісність): немає дампа для перевірки"; return; fi
  if [ ! -r "$LATEST_DUMP" ]; then skip "Бекап (цілісність): дамп не читається цим користувачем (потрібен root або medtablo)"; return; fi
  if ! have pg_restore; then skip "Бекап (цілісність): pg_restore немає в PATH (postgresql-client-16)"; return; fi
  local sum="$LATEST_DUMP.sha256" toc objects
  if [ -f "$sum" ]; then
    if ! ( cd "$BACKUP_DIR" && sha256sum -c --status "${sum##*/}" ) 2>/dev/null; then
      fail "Бекап (цілісність): контрольна сума sha256 дампа ${LATEST_DUMP##*/} не збігається" "$H_BACKUP"
      return
    fi
  else
    warn "Бекап (цілісність): немає ${sum##*/}, контрольну суму не звірено" "$H_BACKUP"
  fi
  toc="$(pg_restore --list "$LATEST_DUMP" 2>/dev/null)" || toc=""
  objects="$(grep -vc '^;' <<<"$toc" || true)"
  if [ -n "$toc" ] && is_uint "$objects" && [ "$objects" -gt 0 ]; then
    ok "Бекап (цілісність): sha256 збігається, pg_restore --list читає дамп ($objects об'єктів)"
  else
    fail "Бекап (цілісність): pg_restore --list не прочитав ${LATEST_DUMP##*/}" "$H_BACKUP"
  fi
}

check_backup_schedule() {
  local timer_ok=0 en act
  if have systemctl && [ -d "$SYSTEMD_DIR" ]; then
    en="$(systemctl is-enabled medtablo-backup.timer 2>/dev/null || true)"
    act="$(systemctl is-active medtablo-backup.timer 2>/dev/null || true)"
    if [ "$en" = enabled ] && { [ "$act" = active ] || grep -q 'medtablo-backup\.timer' <<<"$(systemctl list-timers --all --no-pager 2>/dev/null || true)"; }; then
      timer_ok=1
    fi
  fi
  if [ "$timer_ok" = 1 ]; then
    ok "Таймер бекапу: medtablo-backup.timer увімкнений і в розкладі systemd"
  elif [ -d "$CRON_DIR" ] && grep -rqs 'backup\.sh' "$CRON_DIR" 2>/dev/null; then
    ok "Таймер бекапу: розклад через cron ($CRON_DIR)"
  elif [ "$IS_ROOT" = 1 ] && grep -qs 'backup\.sh' /var/spool/cron/crontabs/medtablo 2>/dev/null; then
    ok "Таймер бекапу: розклад через crontab користувача medtablo"
  elif ! have systemctl || [ ! -d "$SYSTEMD_DIR" ]; then
    skip "Таймер бекапу: systemd недоступний і в $CRON_DIR розкладу немає; crontab користувача medtablo бачить лише root"
  else
    fail "Таймер бекапу: немає ні medtablo-backup.timer, ні запису cron з backup.sh: щоденних бекапів не буде" "$H_BACKUP"
  fi
}

check_offsite() {
  if [ ! -e "$OFFSITE_ENV_FILE" ]; then
    skip "Офсайт: не налаштовано (немає $OFFSITE_ENV_FILE; облікових даних Storage Box ще немає, QUESTIONS.md п. 3)"
    return
  fi
  local mode m
  mode="$(file_mode "$OFFSITE_ENV_FILE")"
  if is_uint "$mode"; then
    m=$((8#$mode))
    if [ $((m & 63)) -ne 0 ]; then
      fail "Офсайт: права $mode, потрібно 600 (в файлі налаштування доступу до сховища; offsite-backup.sh відмовиться працювати)" "$H_OFFSITE"
    else
      ok "Офсайт: права $mode"
    fi
  fi
  if [ ! -r "$OFFSITE_ENV_FILE" ]; then
    skip "Офсайт (змінні): $OFFSITE_ENV_FILE не читається цим користувачем (потрібен власник файлу або root)"
  else
    local n set_names=() missing=()
    for n in OFFSITE_HOST OFFSITE_USER OFFSITE_PATH OFFSITE_SSH_KEY OFFSITE_AGE_RECIPIENT; do
      if grep -qE "^$n=[^[:space:]]" "$OFFSITE_ENV_FILE"; then set_names+=("$n"); else missing+=("$n"); fi
    done
    # With gpg the recipient name differs; a missing age recipient is only a problem when encryption is age.
    if grep -qE '^OFFSITE_ENCRYPTION=gpg' "$OFFSITE_ENV_FILE"; then
      missing=("${missing[@]/OFFSITE_AGE_RECIPIENT}")
      grep -qE '^OFFSITE_GPG_RECIPIENT=[^[:space:]]' "$OFFSITE_ENV_FILE" || missing+=("OFFSITE_GPG_RECIPIENT")
    fi
    local miss_text="${missing[*]:-}"
    miss_text="${miss_text// /}"
    if [ -z "$miss_text" ]; then
      ok "Офсайт (змінні): задано ${set_names[*]}"
    else
      warn "Офсайт (змінні): бракує ${missing[*]}" "$H_OFFSITE"
    fi
    local key kmode
    key="$(env_public "$OFFSITE_ENV_FILE" OFFSITE_SSH_KEY)"
    if [ -n "$key" ] && [ -f "$key" ]; then
      kmode="$(file_mode "$key")"
      if is_uint "$kmode" && [ $((8#$kmode & 63)) -eq 0 ]; then ok "Офсайт (ключ SSH): файл є, права $kmode"; else warn "Офсайт (ключ SSH): файл є, права $kmode: ключ має бути доступний лише власнику (600)" "$H_OFFSITE"; fi
    elif [ -n "$key" ]; then
      warn "Офсайт (ключ SSH): файл, на який вказує OFFSITE_SSH_KEY, не існує" "$H_OFFSITE"
    fi
  fi
  local t=() tool
  for tool in rsync ssh age; do have "$tool" || t+=("$tool"); done
  if [ "${#t[@]}" -gt 0 ]; then warn "Офсайт (інструменти): бракує ${t[*]} (apt-пакети rsync, openssh-client, age)" "$H_OFFSITE"; fi
  local marker="$BACKUP_DIR/.offsite-last-success" h
  if [ -f "$marker" ]; then
    h="$(age_hours "$marker")"
    if [ "$h" -le 26 ]; then ok "Офсайт (.offsite-last-success): оновлено $h год тому"; else warn "Офсайт (.offsite-last-success): оновлено $h год тому, старіший за 26 год: копія поза сервером не відправляється" "$H_OFFSITE"; fi
  elif [ -r "$BACKUP_DIR" ]; then
    warn "Офсайт (.offsite-last-success): немає: жодної успішної відправки поки не було" "$H_OFFSITE"
  fi
}

# ---------------------------------------------------------------------------------------------------------------
# Firewall, files, ports, version
# ---------------------------------------------------------------------------------------------------------------
UFW_OUT=""
ufw_allows() { # PORT SCOPE(any|world): is there an inbound ALLOW rule (world = from Anywhere only)
  awk -v p="$1" -v scope="$2" 'index($0,"ALLOW")>0 && index($0,"ALLOW OUT")==0 && index($0,"(v6)")==0 { spec=substr($0,1,index($0,"ALLOW")-1); gsub(/^ +| +$/,"",spec); if (scope=="world" && index($0,"Anywhere")==0) next; n=split(spec,a,","); for(i=1;i<=n;i++){ s=a[i]; sub(/\/.*/,"",s); if (s==p) f=1; if (s=="OpenSSH" && p==22) f=1; if (s ~ /^Nginx (Full|HTTP)$/ && p==80) f=1; if (s ~ /^Nginx (Full|HTTPS)$/ && p==443) f=1; if (s ~ /^[0-9]+:[0-9]+$/) { split(s,r,":"); if (p+0>=r[1]+0 && p+0<=r[2]+0) f=1 } } } END { exit f?0:1 }' <<<"$UFW_OUT"
}

check_firewall() {
  if ! have ufw; then skip "Firewall (ufw): ufw не встановлено або не в PATH (інший файрвол не перевірявся)"; return; fi
  if [ "$IS_ROOT" != 1 ]; then skip "Firewall (ufw): ufw status потребує root; запустіть від root"; return; fi
  UFW_OUT="$(ufw status 2>/dev/null || true)"
  if ! grep -qE '^Status: active' <<<"$UFW_OUT"; then
    warn "Firewall (ufw): не ввімкнено (відомо, окреме завдання; закрийте 5432 і 3000 назовні)" "$H_SEC"
    return
  fi
  local p missing=()
  for p in 22 80 443; do ufw_allows "$p" any || missing+=("$p"); done
  if ufw_allows 5432 world; then
    fail "Firewall (ufw): порт 5432 (PostgreSQL) дозволено для всіх" "$H_SEC"
  elif [ "${#missing[@]}" -gt 0 ]; then
    warn "Firewall (ufw): активний, але не дозволено ${missing[*]}: перевірте, чи не заблоковано доступ (SSH, сайт)" "$H_SEC"
  else
    ok "Firewall (ufw): активний; дозволено 22, 80, 443; 5432 закритий"
  fi
}

check_apk_dir() {
  local mode owner
  if [ ! -d "$APK_DIR" ]; then
    warn "Файли (APK): каталог $APK_DIR не існує: створіть до перезапуску, інакше юніт з ReadWritePaths не стартує" "$H_STEP3"
  else
    owner="$(stat -c '%U' "$APK_DIR" 2>/dev/null || true)"
    mode="$(file_mode "$APK_DIR")"
    if [ "$owner" = medtablo ] && [ $((8#${mode:-0} & 128)) -ne 0 ]; then
      ok "Файли (APK): $APK_DIR, власник medtablo, запис для власника дозволено (права $mode)"
    else
      warn "Файли (APK): $APK_DIR має власника ${owner:-?} і права ${mode:-?}: очікується medtablo і 750" "$H_STEP3"
    fi
  fi
  ok "Файли (логотипи): зберігаються в базі (ADR 0016) і входять у pg_dump, окремого каталогу не потрібно"
}

check_ports() {
  if [ -z "$SS_OUT" ]; then skip "Порти 3000 і 3100: немає ss або він нічого не показав"; return; fi
  local port l addr proc any public re='users:\(\("([^"]+)"'
  for port in 3000 3100; do
    any=0 public=0 proc=""
    while IFS= read -r l; do
      [ -n "$l" ] || continue
      any=1
      addr="$(awk '{print $4}' <<<"$l")"
      is_loopback_addr "$addr" || public=1
      if [[ "$l" =~ $re ]]; then proc="${BASH_REMATCH[1]}"; fi
    done <<<"$(port_lines "$port")"
    if [ "$any" = 0 ]; then
      if [ "$port" = 3000 ] && [ -n "$UNIT_TEXT" ] && [ "$(systemctl is-active medtablo 2>/dev/null || true)" = active ]; then
        warn "Порт 3000: ніхто не слухає, хоча сервіс medtablo active" "$H_SVC"
      else
        ok "Порт $port: вільний"
      fi
    elif [ "$public" = 1 ]; then
      fail "Порт $port: слухає не лише 127.0.0.1 (процес ${proc:-невідомий}): застосунок відкритий повз nginx і Cloudflare" "$H_SEC"
    elif [ "$port" = 3000 ] && [ -n "$proc" ] && [ "$proc" != node ] && [ "$proc" != medtablo ]; then
      warn "Порт 3000: зайнятий процесом $proc, а не node: medtablo не зможе стартувати" "$H_SVC"
    else
      ok "Порт $port: слухає 127.0.0.1, процес ${proc:-невідомий (потрібен root, щоб побачити)}"
    fi
  done
}

check_version() {
  local cur="$APP_ROOT/current" rel="" tag=""
  if [ -L "$cur" ] || [ -d "$cur" ]; then rel="$(basename "$(readlink -f "$cur" 2>/dev/null || echo "$cur")")"; fi
  if [ -d "$APP_ROOT/src" ] && have git; then
    tag="$(git -c safe.directory="$APP_ROOT/src" -C "$APP_ROOT/src" describe --tags --always 2>/dev/null || true)"
  fi
  if [ -n "$rel" ]; then
    ok "Версія застосунку: поточний реліз $rel${tag:+; src: $tag}"
  elif [ -n "$tag" ]; then
    ok "Версія застосунку: src $tag (current відсутній)"
  else
    skip "Версія застосунку: не знайдено $cur і git-клону $APP_ROOT/src"
  fi
}

# ---------------------------------------------------------------------------------------------------------------
# Network (only with --online)
# ---------------------------------------------------------------------------------------------------------------
check_online() {
  if [ "$ONLINE" != 1 ]; then
    skip "Cloudflare і DNS (DNS, https /api/health, заголовки cf-*): не перевірялось; додайте --online (потрібна мережа)"
    return
  fi
  local host="$HOST_OVERRIDE" pub
  if [ -z "$host" ]; then
    pub="$(env_public "$ENV_FILE" PUBLIC_URL)"
    pub="${pub#*://}"
    host="${pub%%[/:]*}"
  fi
  host="${host:-display.itbells.app}"
  [[ "$host" =~ ^[A-Za-z0-9][A-Za-z0-9.-]*$ ]] || host="display.itbells.app"
  if have getent; then
    if getent hosts "$host" >/dev/null 2>&1; then ok "DNS: $host резолвиться"; else fail "DNS: $host не резолвиться з цього сервера" "$H_STEP7"; fi
  else
    skip "DNS: getent немає"
  fi
  if ! have curl; then skip "Cloudflare: curl немає в PATH"; return; fi
  local hdr rc=0 status
  hdr="$(curl -sS -m 10 -o /dev/null -D - "https://$host/api/health" 2>/dev/null)" || rc=$?
  if [ "$rc" -ne 0 ]; then
    fail "Cloudflare: не вдалося отримати https://$host/api/health (curl, код $rc): DNS, сертифікат чи сайт недоступні" "$H_STEP7"
    return
  fi
  hdr="$(tr -d '\r' <<<"$hdr")"
  status="$(awk 'NR==1 {print $2}' <<<"$hdr")"
  if [ "$status" = 200 ]; then ok "Cloudflare: /api/health відповів 200"; else fail "Cloudflare: /api/health відповів $status (очікується 200)" "$H_STEP7"; fi
  if grep -qi '^cf-ray:' <<<"$hdr" && grep -qi '^server: *cloudflare' <<<"$hdr"; then
    ok "Cloudflare (проксі): заголовки cf-ray і server: cloudflare є"
  else
    warn "Cloudflare (проксі): відповідь без cf-ray / server: cloudflare, домен не за Cloudflare або прямий доступ до сервера" "$H_STEP7"
  fi
  if grep -qiE '^cf-cache-status: *HIT' <<<"$hdr"; then
    fail "Cloudflare (кеш): cf-cache-status HIT на /api/health: API не повинен кешуватись (правила кешу, deploy/cloudflare.md)" "$H_STEP7"
  fi
  if grep -qi '^strict-transport-security:' <<<"$hdr"; then ok "Cloudflare (HSTS): заголовок є"; else warn "Cloudflare (HSTS): заголовка strict-transport-security немає" "$H_STEP7"; fi
}

# ---------------------------------------------------------------------------------------------------------------
# Run
# ---------------------------------------------------------------------------------------------------------------
printf 'МедТабло: попередня перевірка сервера (лише читання, нічого не змінюється)\n'
printf 'Запуск: %s, режими: online=%s try-native=%s check-dump=%s\n\n' \
  "$([ "$IS_ROOT" = 1 ] && echo root || echo "не root")" "$ONLINE" "$TRY_NATIVE" "$CHECK_DUMP"

check_os
check_disk /
check_disk "$PG_DIR"
check_disk "$BACKUP_DIR"
check_memory
check_cpu
check_node
check_node_source
check_toolchain
check_native
check_user
check_pg_version
check_pg_port
check_pg_ready
check_db
check_systemd
check_unit_node
check_nginx
check_env
check_backups
check_dump_integrity
check_backup_schedule
check_offsite
check_firewall
check_apk_dir
check_ports
check_version
check_online

printf '\nPREFLIGHT: %s OK, %s WARN, %s FAIL, %s SKIP\n' "$N_OK" "$N_WARN" "$N_FAIL" "$N_SKIP"

printf '\nЩо зробити:\n'
if [ "${#TODO[@]}" -eq 0 ]; then
  printf '  нічого: зауважень немає.\n'
else
  for item in "${TODO[@]}"; do printf '  - %s\n' "$item"; done
fi
if [ "$N_SKIP" -gt 0 ]; then
  printf '\nПропущені пункти (SKIP) не означають помилки: причина вказана в кожному рядку. Щоб перевірити їх, запустіть від root,\n'
  printf 'додайте --online, --check-dump, --try-native (від medtablo) або --db-url-env (див. deploy/README.md).\n'
fi

[ "$N_FAIL" -eq 0 ]
