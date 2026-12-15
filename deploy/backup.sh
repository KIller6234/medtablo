#!/usr/bin/env bash
# MedTablo database backup: pg_dump (custom format, compressed) + verification + rotation.
#
# Usage: backup.sh [daily|predeploy|prerestore] [--dry-run]
#   daily       the daily backup (default), keeps the newest 14 (KEEP_DAILY);
#   predeploy   taken by deploy.sh before migrations, keeps the newest 5 (KEEP_PREDEPLOY);
#   prerestore  safety copy taken by restore.sh --production, keeps the newest 5 (KEEP_PREDEPLOY).
# Variables: BACKUP_DIR (/var/backups/medtablo), ENV_FILE (/etc/medtablo/medtablo.env).
# The uploaded Android APKs (APK_STORAGE_DIR, outside the database) are archived next to the dump as
# apk-<kind>-<stamp>.tar (only `*.apk`, never the temp files), rotated like the dumps. pg_dump does not cover them.
#
# A successful daily backup also touches $BACKUP_DIR/.last-success (read by the server monitoring, R1.8a).
#
# Rotation is by file COUNT, not age: if backups ever stop, old copies do not vanish. Deleting
# happens only after a new backup succeeded. DB access: DATABASE_URL from ENV_FILE; the password is
# passed through environment variables, not arguments.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=deploy/lib.sh
source "$HERE/lib.sh"

kind="daily"
dry_run=0
for arg in "$@"; do
  case "$arg" in
    daily|predeploy|prerestore) kind="$arg" ;;
    --dry-run) dry_run=1 ;;
    -h|--help) sed -n '2,/^set -/{/^set -/!p}' "$0"; exit 0 ;;
    *) die "невідомий аргумент: $arg" ;;
  esac
done

BACKUP_DIR="${BACKUP_DIR:-/var/backups/medtablo}"
KEEP_DAILY="${KEEP_DAILY:-14}"
KEEP_PREDEPLOY="${KEEP_PREDEPLOY:-5}"
keep="$KEEP_DAILY"
[ "$kind" = "daily" ] || keep="$KEEP_PREDEPLOY"
# A dump of the MedTablo schema is far larger than this; anything smaller is almost surely a failure.
MIN_BYTES="${MIN_BYTES:-2048}"

# Every backup file is owner-only (600), the directory is 700.
umask 077

url="${DATABASE_URL:-$(env_get DATABASE_URL)}"
[ -n "$url" ] || die "DATABASE_URL не знайдено ні в середовищі, ні в $ENV_FILE"
pg_env_from_url "$url"

stamp="$(date -u +%Y%m%d-%H%M%S)"
final="$BACKUP_DIR/medtablo-$kind-$stamp.dump"

if [ "$dry_run" = 1 ]; then
  log "dry-run: створив би $final (pg_dump -Fc бази $PGDATABASE на $PGHOST:$PGPORT), залишив би $keep останніх '$kind'"
  exit 0
fi

command -v pg_dump >/dev/null || die "pg_dump не знайдено (apt install postgresql-client-16)"
command -v pg_restore >/dev/null || die "pg_restore не знайдено (apt install postgresql-client-16)"

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

# One backup at a time (timer + deploy.sh + restore.sh could overlap).
exec 8>"$BACKUP_DIR/.lock"
flock -n 8 || die "інший бекап уже виконується"

# Leftovers of a killed run (kill -9, power loss); safe to delete under the lock.
rm -f "${BACKUP_DIR:?}"/*.part "${BACKUP_DIR:?}"/.last-success.tmp

tmp="$final.part"
trap 'rm -f "$tmp"' EXIT

log "бекап ($kind): $PGDATABASE -> $final"
pg_dump --format=custom --compress=6 --no-owner --no-acl --file="$tmp"

# Verification: the file is not tiny and pg_restore can read its table of contents.
size="$(stat -c %s "$tmp")"
# prerestore is exempt: a safety copy of an empty or fresh database is legitimately tiny, and refusing it
# would block restoring after the loss of the server (pg_restore --list below still must succeed).
if [ "$kind" != "prerestore" ]; then
  [ "$size" -ge "$MIN_BYTES" ] || die "дамп підозріло малий ($size байт), бекап відхилено"
fi
pg_restore --list "$tmp" >/dev/null || die "pg_restore не зміг прочитати дамп, бекап відхилено"

chmod 600 "$tmp"
mv "$tmp" "$final"
( cd "$BACKUP_DIR" && sha256sum "$(basename "$final")" > "$(basename "$final").sha256" )
chmod 600 "$final.sha256"
log "готово: $size байт, контрольна сума записана"

# The APK files: the database rows without the files are useless, so archive the directory too.
apk_dir="${APK_STORAGE_DIR:-$(env_get APK_STORAGE_DIR)}"
if [ -n "$apk_dir" ] && [ -d "$apk_dir" ]; then
  apk_final="$BACKUP_DIR/apk-$kind-$stamp.tar"
  apk_tmp="$apk_final.part"
  trap 'rm -f "$tmp" "$apk_tmp"' EXIT
  if find "$apk_dir" -maxdepth 1 -type f -name '*.apk' | grep -q .; then
    ( cd "$apk_dir" && tar --create --file="$apk_tmp" -- *.apk )
    tar --list --file="$apk_tmp" >/dev/null || die "архів APK не читається, бекап відхилено"
    chmod 600 "$apk_tmp"
    mv "$apk_tmp" "$apk_final"
    ( cd "$BACKUP_DIR" && sha256sum "$(basename "$apk_final")" > "$(basename "$apk_final").sha256" )
    chmod 600 "$apk_final.sha256"
    log "APK: $(stat -c %s "$apk_final") байт, $apk_final"
  else
    log "APK: у $apk_dir немає файлів, архів не створюється"
  fi
fi

# Success marker for the application monitoring (R1.8a): its mtime is the time of the last successful
# DAILY backup (a predeploy copy must not hide a broken timer). Written last, atomically, so a failed
# run never refreshes it. Contains the UTC time for humans; the server reads only the mtime.
if [ "$kind" = "daily" ]; then
  date -u +%Y-%m-%dT%H:%M:%SZ > "$BACKUP_DIR/.last-success.tmp"
  chmod 600 "$BACKUP_DIR/.last-success.tmp"
  mv -f "$BACKUP_DIR/.last-success.tmp" "$BACKUP_DIR/.last-success"
fi

# Rotation: keep the newest $keep dumps of this kind (names contain a timestamp, so name order = time order).
mapfile -t all < <(find "$BACKUP_DIR" -maxdepth 1 -type f -name "medtablo-$kind-*.dump" | sort -r)
if [ "${#all[@]}" -gt "$keep" ]; then
  for old in "${all[@]:$keep}"; do
    log "ротація: видаляю $(basename "$old")"
    rm -f -- "$old" "$old.sha256"
  done
fi
mapfile -t apk_all < <(find "$BACKUP_DIR" -maxdepth 1 -type f -name "apk-$kind-*.tar" | sort -r)
if [ "${#apk_all[@]}" -gt "$keep" ]; then
  for old in "${apk_all[@]:$keep}"; do
    log "ротація: видаляю $(basename "$old")"
    rm -f -- "$old" "$old.sha256"
  done
fi
