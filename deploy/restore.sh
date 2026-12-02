#!/usr/bin/env bash
# Restore the MedTablo database from a backup made by backup.sh.
#
# Usage:
#   restore.sh FILE.dump --target-db NAME   restore into ANOTHER (test) database; does not touch production
#   restore.sh FILE.dump --production       restore into the production database from DATABASE_URL (OVERWRITES DATA)
#   restore.sh FILE.dump --verify-only      only verify the file (checksum, readable, is a MedTablo dump)
# Flags: --yes  skip the question (only together with --target-db).
#
# Before --production STOP the app:  sudo systemctl stop medtablo   (the script refuses if it is still active).
# --production first takes a safety copy ("prerestore") and stops if that fails.
# The test database must exist beforehand (see deploy/README.md). The restore runs in one transaction:
# on error the database stays as it was.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=deploy/lib.sh
source "$HERE/lib.sh"

file=""
mode=""
target=""
assume_yes=0
while [ $# -gt 0 ]; do
  case "$1" in
    --target-db)
      [ -z "$mode" ] || die "режими --target-db, --production, --verify-only взаємовиключні"
      [ -n "${2:-}" ] || die "після --target-db потрібна назва бази"
      # Names are compared with the production DB in lower case: an uppercase name is refused, not
      # silently lowercased (it could be a different, quoted database than the one the user meant).
      [[ "$2" != *[[:upper:]]* ]] || die "назва бази '$2' містить великі літери: вкажіть її малими літерами"
      mode="test"; target="$2"; shift 2 ;;
    --production)
      [ -z "$mode" ] || die "режими --target-db, --production, --verify-only взаємовиключні"
      mode="production"; shift ;;
    --verify-only)
      [ -z "$mode" ] || die "режими --target-db, --production, --verify-only взаємовиключні"
      mode="verify"; shift ;;
    --yes) assume_yes=1; shift ;;
    -h|--help) sed -n '2,13p' "$0"; exit 0 ;;
    -*) die "невідомий прапорець: $1" ;;
    *) file="$1"; shift ;;
  esac
done
[ -n "$file" ] || die "вкажіть файл бекапу (див. --help)"
[ -n "$mode" ] || die "вкажіть режим: --target-db НАЗВА, --production або --verify-only"
[ -f "$file" ] || die "файл не знайдено: $file"
command -v pg_restore >/dev/null || die "pg_restore не знайдено (apt install postgresql-client-16)"

# Only plain lower-case identifiers: no '=', '/', ':', no leading '-' (cannot become an option or a conninfo string).
if [ "$mode" = "test" ]; then
  target="$(printf '%s' "$target" | tr '[:upper:]' '[:lower:]')"
  [[ "$target" =~ ^[a-z_][a-z0-9_]{0,62}$ ]] || die "некоректна назва бази (дозволено a-z, 0-9, _; без '-', '=', '/', ':')"
  case "$target" in postgres|template0|template1) die "системна база '$target' не може бути ціллю відновлення" ;; esac
fi

# 1. Integrity: checksum (if present), readable archive, and it really is a MedTablo dump
#    (contains Prisma's _prisma_migrations). All of this happens BEFORE any change.
if [ -f "$file.sha256" ]; then
  ( cd "$(dirname "$file")" && sha256sum --check --status "$(basename "$file").sha256" ) \
    || die "контрольна сума НЕ збігається: файл пошкоджено"
  log "контрольна сума збігається"
else
  log "УВАГА: файлу .sha256 немає, перевіряю лише читабельність"
fi
toc="$(pg_restore --list "$file")" || die "pg_restore не може прочитати файл"
log "архів читається"
grep -q '_prisma_migrations' <<<"$toc" || die "у дампі немає _prisma_migrations: це не дамп МедТабло, відхилено"
log "це дамп МедТабло (є _prisma_migrations)"
if [ "$mode" = "verify" ]; then log "перевірка пройдена"; exit 0; fi

url="${DATABASE_URL:-$(env_get DATABASE_URL)}"
[ -n "$url" ] || die "DATABASE_URL не знайдено ні в середовищі, ні в $ENV_FILE"
pg_env_from_url "$url"
prod_db="$(printf '%s' "$PGDATABASE" | tr '[:upper:]' '[:lower:]')"
if [ "$mode" = "production" ]; then
  target="$PGDATABASE"
else
  [ "$target" != "$prod_db" ] || die "--target-db збігається з робочою базою ($prod_db): використайте --production"
fi

# 2. Confirmation (production: type the database name).
if [ "$mode" = "production" ]; then
  if command -v systemctl >/dev/null && systemctl is-active --quiet medtablo 2>/dev/null; then
    die "застосунок ще працює: спершу sudo systemctl stop medtablo"
  fi
  # Same lock file as deploy.sh: no deploy may start while we restore (and vice versa).
  BASE="${BASE:-/opt/medtablo}"
  if [ -d "$BASE" ]; then
    exec 9>"$BASE/.deploy.lock"
    flock -n 9 || die "зараз виконується розгортання (deploy.sh): дочекайтесь його завершення"
  else
    log "УВАГА: каталогу $BASE немає, блокування з deploy.sh не береться"
  fi
  echo "УВАГА: база '$target' на $PGHOST:$PGPORT буде ПЕРЕЗАПИСАНА даними з $(basename "$file")."
  echo "Застосунок має бути зупинений (sudo systemctl stop medtablo)."
  [ -t 0 ] || die "потрібен інтерактивний термінал для підтвердження"
  read -r -p "Щоб продовжити, введіть назву бази ($target): " answer
  [ "$answer" = "$target" ] || die "назва не збіглася, скасовано"
  # 3a. Safety copy of what is there now; no copy, no restore.
  log "страхувальна копія поточної бази (prerestore)"
  "$HERE/backup.sh" prerestore || die "страхувальну копію не створено: відновлення скасовано, базу не чіпали"
elif [ "$assume_yes" != 1 ]; then
  [ -t 0 ] || die "додайте --yes для неінтерактивного запуску"
  read -r -p "Відновити у тестову базу '$target'? [y/N] " answer
  [ "$answer" = "y" ] || die "скасовано"
fi

# 3. Restore in one transaction; --clean --if-exists drops existing objects before creating them.
log "відновлення у '$target'"
pg_restore --clean --if-exists --no-owner --no-acl --single-transaction --exit-on-error \
  --dbname="$target" "$file"

# 4. Minimal content check: applied Prisma migrations and number of tables.
migrations="$(psql -X -At --dbname="$target" -c 'select count(*) from _prisma_migrations')"
tables="$(psql -X -At --dbname="$target" -c "select count(*) from information_schema.tables where table_schema='public'")"
log "відновлено: таблиць у public = $tables, застосованих міграцій = $migrations"
[ "$migrations" -gt 0 ] || die "у базі немає записів _prisma_migrations: схожий на порожній або чужий дамп"
log "готово"
