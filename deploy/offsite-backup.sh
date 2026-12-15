#!/usr/bin/env bash
# MedTablo off-site backup (R1.11): encrypt the newest daily dump (and the APK archive, if any) and copy it
# to a Hetzner Storage Box over SSH (rsync), verify the checksum on the remote side, rotate, write a marker.
#
# Usage: offsite-backup.sh [--dry-run]
#   --dry-run   validates the settings and the local files and prints what would be done; copies nothing,
#               connects nowhere, writes no marker.
# Settings come ONLY from OFFSITE_ENV_FILE (default /etc/medtablo/offsite.env, owner = the user running the
# script, mode 600). The script refuses to start if the file is wider than 600 or owned by someone else.
#   OFFSITE_HOST            Storage Box host (uNNNNNN.your-storagebox.de)
#   OFFSITE_USER            Storage Box user
#   OFFSITE_PORT            SSH port (default 23, the Storage Box SSH port)
#   OFFSITE_PATH            remote directory (relative to the box home), e.g. medtablo
#   OFFSITE_SSH_KEY         path to the PRIVATE SSH key file (the key itself never goes into the env file)
#   OFFSITE_KNOWN_HOSTS     optional known_hosts file (default: the running user's ~/.ssh/known_hosts)
#   OFFSITE_ENCRYPTION      age (default) or gpg
#   OFFSITE_AGE_RECIPIENT   age PUBLIC key (age1...), when OFFSITE_ENCRYPTION=age
#   OFFSITE_GPG_RECIPIENT   gpg recipient (public key must be imported), when OFFSITE_ENCRYPTION=gpg
#   OFFSITE_KEEP            remote copies to keep per kind (default 30, 1..1000)
#   OFFSITE_MAX_AGE_HOURS   refuse to send a dump older than this (default 36): a stale dump means backup.sh is broken
# File format: one KEY=value per line, no spaces around =, no inline comments, quotes allowed; the file is never executed
# (lines that are not OFFSITE_* are ignored, a repeated key: the last one wins).
# The private decryption key is NOT on the server. Variable: BACKUP_DIR (/var/backups/medtablo).
# A successful run writes $BACKUP_DIR/.offsite-last-success (atomically, mode 600): UTC time, sent dump name, its mtime.
# The newest dump without a valid .sha256 (backup.sh may be running right now) is refused: fail closed, retry later.
# No secret is ever passed as an argument or printed: the script prints file names and sizes only.
set -euo pipefail
set +x
umask 077

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=deploy/lib.sh
source "$HERE/lib.sh"

dry_run=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) dry_run=1 ;;
    -h|--help) sed -n '2,/^set -/{/^set -/!p}' "$0"; exit 0 ;;
    *) die "невідомий аргумент: $arg" ;;
  esac
done

BACKUP_DIR="${BACKUP_DIR:-/var/backups/medtablo}"
OFFSITE_ENV_FILE="${OFFSITE_ENV_FILE:-/etc/medtablo/offsite.env}"

# --- settings file: must exist, be a regular file of ours, and not readable by others ---
[ -e "$OFFSITE_ENV_FILE" ] || die "немає файлу налаштувань $OFFSITE_ENV_FILE (див. deploy/README.md, розділ «Офсайт-бекап»)"
[ -f "$OFFSITE_ENV_FILE" ] && [ ! -L "$OFFSITE_ENV_FILE" ] || die "$OFFSITE_ENV_FILE має бути звичайним файлом, не посиланням"
read -r env_mode env_uid < <(stat -c '%a %u' "$OFFSITE_ENV_FILE")
[ "$env_uid" = "$(id -u)" ] || die "$OFFSITE_ENV_FILE має належати користувачу, що запускає скрипт (виконайте chown)"
(( (8#$env_mode & 8#177) == 0 )) || die "права $OFFSITE_ENV_FILE ($env_mode) ширші за 600: виконайте chmod 600"

# Parse KEY=value lines; the file is NOT executed as shell and only OFFSITE_* keys are accepted.
OFFSITE_HOST="" OFFSITE_USER="" OFFSITE_PORT="23" OFFSITE_PATH="" OFFSITE_SSH_KEY="" OFFSITE_KNOWN_HOSTS=""
OFFSITE_ENCRYPTION="age" OFFSITE_AGE_RECIPIENT="" OFFSITE_GPG_RECIPIENT="" OFFSITE_KEEP="30" OFFSITE_MAX_AGE_HOURS="36"
first=1
while IFS= read -r line || [ -n "$line" ]; do
  # Tolerate a UTF-8 BOM on the first line and CRLF line endings (files edited on Windows).
  if [ "$first" = 1 ]; then line="${line#$'\xEF\xBB\xBF'}"; first=0; fi
  line="${line%$'\r'}"
  [[ "$line" =~ ^[[:space:]]*(OFFSITE_[A-Z_]+)=(.*)$ ]] || continue
  key="${BASH_REMATCH[1]}"; val="${BASH_REMATCH[2]}"
  val="${val%\"}"; val="${val#\"}"; val="${val%\'}"; val="${val#\'}"
  case "$key" in
    OFFSITE_HOST|OFFSITE_USER|OFFSITE_PORT|OFFSITE_PATH|OFFSITE_SSH_KEY|OFFSITE_KNOWN_HOSTS|\
    OFFSITE_ENCRYPTION|OFFSITE_AGE_RECIPIENT|OFFSITE_GPG_RECIPIENT|OFFSITE_KEEP|OFFSITE_MAX_AGE_HOURS)
      printf -v "$key" '%s' "$val" ;;
    *) ;;
  esac
done < "$OFFSITE_ENV_FILE"

for req in OFFSITE_HOST OFFSITE_USER OFFSITE_PATH OFFSITE_SSH_KEY; do
  [ -n "${!req}" ] || die "у $OFFSITE_ENV_FILE не задано $req"
done
[[ "$OFFSITE_HOST" =~ ^[A-Za-z0-9][A-Za-z0-9.-]*$ ]] || die "OFFSITE_HOST має недопустимі символи"
[[ "$OFFSITE_USER" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || die "OFFSITE_USER має недопустимі символи"
[[ "$OFFSITE_PORT" =~ ^[0-9]{1,5}$ ]] && [ "$((10#$OFFSITE_PORT))" -ge 1 ] && [ "$((10#$OFFSITE_PORT))" -le 65535 ] \
  || die "OFFSITE_PORT має бути числом 1..65535"
OFFSITE_PORT="$((10#$OFFSITE_PORT))"
[[ "$OFFSITE_PATH" =~ ^[A-Za-z0-9][A-Za-z0-9._/-]*$ ]] && [[ "$OFFSITE_PATH" != *..* ]] \
  || die "OFFSITE_PATH: відносний шлях із літер, цифр, . _ - / без .. і без початкового / чи -"
OFFSITE_PATH="${OFFSITE_PATH%/}"
[[ "$OFFSITE_KEEP" =~ ^[0-9]{1,4}$ ]] || die "OFFSITE_KEEP має бути числом від 1 до 1000"
OFFSITE_KEEP="$((10#$OFFSITE_KEEP))"
{ [ "$OFFSITE_KEEP" -ge 1 ] && [ "$OFFSITE_KEEP" -le 1000 ]; } || die "OFFSITE_KEEP має бути числом від 1 до 1000"
[[ "$OFFSITE_MAX_AGE_HOURS" =~ ^[0-9]{1,5}$ ]] && [ "$((10#$OFFSITE_MAX_AGE_HOURS))" -ge 1 ] \
  || die "OFFSITE_MAX_AGE_HOURS має бути додатним числом"
OFFSITE_MAX_AGE_HOURS="$((10#$OFFSITE_MAX_AGE_HOURS))"
[[ "$OFFSITE_SSH_KEY" =~ ^[A-Za-z0-9._/-]+$ ]] && [ -f "$OFFSITE_SSH_KEY" ] && [ -r "$OFFSITE_SSH_KEY" ] \
  || die "OFFSITE_SSH_KEY: шлях (літери, цифри, . _ - /) до читаного файлу ключа SSH"
if [ -n "$OFFSITE_KNOWN_HOSTS" ]; then
  [[ "$OFFSITE_KNOWN_HOSTS" =~ ^[A-Za-z0-9._/-]+$ ]] && [ -f "$OFFSITE_KNOWN_HOSTS" ] \
    || die "OFFSITE_KNOWN_HOSTS: шлях (літери, цифри, . _ - /) до наявного файлу known_hosts"
fi
case "$OFFSITE_ENCRYPTION" in
  age)
    [ -n "$OFFSITE_AGE_RECIPIENT" ] || die "для age задайте OFFSITE_AGE_RECIPIENT (відкритий ключ)"
    [[ "$OFFSITE_AGE_RECIPIENT" =~ ^age1[a-z0-9]+$ ]] || die "OFFSITE_AGE_RECIPIENT має бути відкритим ключем age1..." ;;
  gpg)
    [ -n "$OFFSITE_GPG_RECIPIENT" ] || die "для gpg задайте OFFSITE_GPG_RECIPIENT (відбиток відкритого ключа)"
    [[ "$OFFSITE_GPG_RECIPIENT" =~ ^[0-9A-F]{40}$ ]] || die "OFFSITE_GPG_RECIPIENT має бути повним відбитком (40 символів 0-9 A-F)" ;;
  *) die "OFFSITE_ENCRYPTION має бути age або gpg" ;;
esac

# --- what to send: the newest daily dump (+ APK archive), each with a valid local checksum ---
[ -d "$BACKUP_DIR" ] || die "каталог бекапів $BACKUP_DIR не існує"
newest() { find "$BACKUP_DIR" -maxdepth 1 -type f -name "$1" | sort | tail -n 1; }
dump="$(newest 'medtablo-daily-*.dump')"
[ -n "$dump" ] || die "у $BACKUP_DIR немає жодного medtablo-daily-*.dump (спершу backup.sh daily)"
apk="$(newest 'apk-daily-*.tar')"
sources=("$dump")
[ -z "$apk" ] || sources+=("$apk")
for f in "${sources[@]}"; do
  [ -f "$f.sha256" ] || die "немає $(basename "$f").sha256: бекап не завершено, копіювати не буду"
  ( cd "$BACKUP_DIR" && sha256sum --check --status "$(basename "$f").sha256" ) \
    || die "контрольна сума $(basename "$f") не збігається, копіювати не буду"
done
# A stale dump means backup.sh is broken: do not report the off-site copy as fresh.
dump_mtime="$(stat -c %Y "$dump")"
dump_age_h=$(( ( $(date +%s) - dump_mtime ) / 3600 ))
[ "$dump_age_h" -lt "$OFFSITE_MAX_AGE_HOURS" ] \
  || die "найновіший дамп $(basename "$dump") старший за $OFFSITE_MAX_AGE_HOURS год ($dump_age_h год): перевірте backup.sh, застарілу копію не відправляю"
dump_mtime_iso="$(date -u -d "@$dump_mtime" +%Y-%m-%dT%H:%M:%SZ)"

if [ "$dry_run" = 1 ]; then
  for f in "${sources[@]}"; do
    log "dry-run: зашифрував би ($OFFSITE_ENCRYPTION) $(basename "$f") ($(stat -c %s "$f") байт) і скопіював би на Storage Box у $OFFSITE_PATH/ як $(basename "$f").${OFFSITE_ENCRYPTION}"
  done
  log "dry-run: перевірив би sha256 на віддаленій стороні, залишив би $OFFSITE_KEEP останніх копій кожного виду, оновив би .offsite-last-success"
  exit 0
fi

for c in rsync ssh sha256sum flock "$OFFSITE_ENCRYPTION"; do
  command -v "$c" >/dev/null || die "не знайдено $c (apt install rsync openssh-client age)"
done

# One off-site run at a time.
exec 9>"$BACKUP_DIR/.offsite.lock"
flock -n 9 || die "інший офсайт-бекап уже виконується"

# Leftovers of a killed run (under the lock, so nobody else is using them).
rm -f "$BACKUP_DIR/.offsite-last-success.tmp"
for stale in "$BACKUP_DIR"/.offsite-tmp.*; do
  [ -d "$stale" ] || continue
  rm -f -- "$stale"/* 2>/dev/null || true
  rmdir -- "$stale" 2>/dev/null || true
done
work="$(mktemp -d "$BACKUP_DIR/.offsite-tmp.XXXXXX")"
cleanup() { rm -f -- "$work"/* 2>/dev/null || true; rmdir -- "$work" 2>/dev/null || true; }
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

ssh_opts=(-F /dev/null -p "$OFFSITE_PORT" -i "$OFFSITE_SSH_KEY" -o BatchMode=yes -o IdentitiesOnly=yes
  -o PreferredAuthentications=publickey -o StrictHostKeyChecking=yes -o ConnectTimeout=20 -o ServerAliveInterval=15
  -o ClearAllForwardings=yes -o ControlMaster=no -o ForwardAgent=no)
[ -z "$OFFSITE_KNOWN_HOSTS" ] || ssh_opts+=(-o "UserKnownHostsFile=$OFFSITE_KNOWN_HOSTS")
remote="$OFFSITE_USER@$OFFSITE_HOST"
# rsync takes its remote shell as ONE string, so a tiny wrapper keeps the ssh options as a real argument list.
rsh_wrapper="$work/ssh-wrapper.sh"
{ printf '#!/bin/bash\nexec ssh'; printf ' %q' "${ssh_opts[@]}"; printf ' "$@"\n'; } > "$rsh_wrapper"
chmod 700 "$rsh_wrapper"

# Run a command with stderr captured; on failure print it with the host, user, key paths and recipients masked
# (ssh/rsync/age messages would otherwise leak them into logs).
scrubbed() {
  local rc=0 msg v
  "$@" 2>"$work/err" || rc=$?
  if [ "$rc" -ne 0 ]; then
    msg="$(head -c 2000 "$work/err" 2>/dev/null || true)"
    for v in "$remote" "$OFFSITE_HOST" "$OFFSITE_USER" "$OFFSITE_SSH_KEY" "$OFFSITE_KNOWN_HOSTS" \
      "$OFFSITE_AGE_RECIPIENT" "$OFFSITE_GPG_RECIPIENT"; do
      [ -z "$v" ] || msg="${msg//"$v"/***}"
    done
    [ -z "$msg" ] || printf '%s\n' "$msg" >&2
  fi
  return "$rc"
}
remote_run() { scrubbed ssh "${ssh_opts[@]}" "$remote" "$@"; }

# Encrypt BEFORE anything leaves the server (the public key only; nothing secret is on the command line).
encrypt() {
  local in="$1" out="$2"
  if [ "$OFFSITE_ENCRYPTION" = age ]; then
    scrubbed age --encrypt --recipient "$OFFSITE_AGE_RECIPIENT" --output "$out" "$in"
  else
    scrubbed gpg --batch --yes --trust-model always --encrypt --recipient "$OFFSITE_GPG_RECIPIENT" --output "$out" "$in"
  fi
}

upload=()
for f in "${sources[@]}"; do
  name="$(basename "$f").$OFFSITE_ENCRYPTION"
  log "шифрування: $(basename "$f") -> $name"
  encrypt "$f" "$work/$name" || die "шифрування $(basename "$f") не вдалося"
  [ -s "$work/$name" ] || die "шифрування $(basename "$f") дало порожній файл"
  ( cd "$work" && sha256sum "$name" > "$name.sha256" )
  upload+=("$work/$name" "$work/$name.sha256")
done

log "копіювання на Storage Box (rsync через SSH)"
remote_run "mkdir -p $OFFSITE_PATH" || die "не вдалося підключитися до Storage Box або створити каталог"
# --partial-dir keeps an interrupted transfer out of the final name; the checksum file is sent after its data file.
scrubbed rsync --archive --partial-dir=.rsync-partial --timeout=120 --rsh="bash $rsh_wrapper" -- \
  "${upload[@]}" "$remote:$OFFSITE_PATH/" || die "rsync завершився помилкою, копію не підтверджено"

# Verify: the checksum computed on the box must equal the local one of the encrypted file.
for f in "${sources[@]}"; do
  name="$(basename "$f").$OFFSITE_ENCRYPTION"
  local_sum="$(cut -d' ' -f1 < "$work/$name.sha256")"
  remote_sum="$(remote_run "sha256sum $OFFSITE_PATH/$name" | cut -d' ' -f1)" \
    || die "не вдалося порахувати sha256 на Storage Box для $name"
  [ -n "$remote_sum" ] && [ "$remote_sum" = "$local_sum" ] || die "sha256 $name на Storage Box не збігається з локальним"
  log "перевірено: $name ($(stat -c %s "$work/$name") байт), sha256 збігається"
done

# Rotation on the box: keep the newest $OFFSITE_KEEP per kind. Names are matched strictly before use in a command.
rotate() {
  local re="$1" listing old all
  listing="$(remote_run "ls -1 $OFFSITE_PATH")" || die "не вдалося прочитати список копій на Storage Box"
  all="$(printf '%s\n' "$listing" | grep -E "$re" | sort -r || true)"
  # Only copies with a checksum file count as real: a truncated copy must not push good ones out.
  names=()
  while IFS= read -r old; do
    [ -n "$old" ] || continue
    if printf '%s\n' "$listing" | grep -Fxq -- "$old.sha256"; then names+=("$old"); fi
  done <<< "$all"
  if [ "${#names[@]}" -gt "$OFFSITE_KEEP" ]; then
    for old in "${names[@]:$OFFSITE_KEEP}"; do
      log "ротація на Storage Box: видаляю $old"
      remote_run "rm -f -- $OFFSITE_PATH/$old $OFFSITE_PATH/$old.sha256" || die "не вдалося видалити стару копію $old"
    done
  fi
}
rotate "^medtablo-daily-[0-9]{8}-[0-9]{6}\\.dump\\.$OFFSITE_ENCRYPTION\$"
rotate "^apk-daily-[0-9]{8}-[0-9]{6}\\.tar\\.$OFFSITE_ENCRYPTION\$"

# Success marker (read by monitoring later): written last and atomically, so a failed run never refreshes it.
printf '%s %s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$(basename "$dump")" "$dump_mtime_iso" > "$BACKUP_DIR/.offsite-last-success.tmp"
chmod 600 "$BACKUP_DIR/.offsite-last-success.tmp"
mv -f "$BACKUP_DIR/.offsite-last-success.tmp" "$BACKUP_DIR/.offsite-last-success"
log "офсайт-бекап завершено успішно"
