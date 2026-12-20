#!/usr/bin/env bash
# Deploy / update / roll back MedTablo on the VPS (Ubuntu 22.04 / 24.04). Run as the `medtablo` user.
#
# Usage:
#   deploy.sh [--ref REF] [--force] [--dry-run]   build and deploy revision REF (default origin/main)
#   deploy.sh --rollback [--dry-run]              switch back to the previous release
#
# Layout (BASE=/opt/medtablo):
#   src/                 git clone (created once by a human, see deploy/README.md)
#   releases/<id>/       built releases: code + node_modules + www/ (static files: the board at the root,
#                        the superadmin in www/admin/, the clinic cabinet in www/organization/; ADR 0027)
#   current -> releases/<id>   symlink to the active release (switched atomically)
#   previous             file with the id of the release that --rollback returns to
#
# Order: fetch + checkout in src (and re-exec the updated script) -> build in a separate directory
#   -> DB backup -> prisma migrate deploy -> switch current -> restart -> health check
#   -> automatic rollback to the previous release if the check fails.
# `previous` is written ONLY after a successful health check, so a failed deploy never
# makes --rollback a no-op. A failed release directory is deleted. A failed switch (restart command
# error) is handled like a failed health check. A failed FIRST deploy stops the service (STOP_CMD).
# Idempotency: a deploy is skipped only when the commit is already active AND healthy.
# NOTE: rollback restores CODE only. Migrations are not reverted; write them compatible with the
# previous release (add, do not drop). To get the data back use restore.sh from the predeploy backup.
# SECURITY: RESTART_CMD and STOP_CMD are run unquoted (word-split) as the deploy user. They must
# NEVER come from an untrusted source (user input, a repository file, a web form, a CI variable
# an outsider can edit): set them only in the operator's own shell or in a root-owned file.
# Secrets: DATABASE_URL is read from ENV_FILE and never printed; `set -x` is never used.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=deploy/lib.sh
source "$HERE/lib.sh"

BASE="${BASE:-/opt/medtablo}"
SRC_DIR="${SRC_DIR:-$BASE/src}"
REL_DIR="$BASE/releases"
CURRENT="$BASE/current"
KEEP_RELEASES="${KEEP_RELEASES:-5}"
# Restart command. Needs a sudoers rule for exactly this command (see deploy/README.md).
RESTART_CMD="${RESTART_CMD:-sudo -n /usr/bin/systemctl restart medtablo}"
# Stop command: used only when the FIRST deploy fails (nothing to roll back to). Same sudoers note.
STOP_CMD="${STOP_CMD:-sudo -n /usr/bin/systemctl stop medtablo}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:3000/api/health}"
# URL prefixes of the two SPAs (Vite base, ADR 0027). The board is served at the root. The clinic cabinet
# (apps/admin) is built with ADMIN_BASE; the superadmin (apps/superadmin) has its own base /admin/ and is copied
# to www/admin/. nginx (deploy/nginx-site.conf) has one location per zone.
ADMIN_BASE="${ADMIN_BASE:-/organization/}"
CABINET_DIR="organization"
SUPERADMIN_DIR="admin"
# The cabinet path without the trailing slash, for the player (address on the pairing screen) and the superadmin
# (link "Вхід для закладів"): both read it at build time as VITE_CABINET_BASE_PATH.
VITE_CABINET_BASE_PATH="${ADMIN_BASE%/}"
# The superadmin path without the trailing slash. The player's Service Worker reads both prefixes at build time
# (apps/player/sw-plugin.ts foreignPrefixes()) and never serves its shell for them. Fixed, like SUPERADMIN_DIR.
SUPERADMIN_BASE_PATH="/admin"
VITE_SUPERADMIN_BASE_PATH="$SUPERADMIN_BASE_PATH"

current_id() { if [ -L "$CURRENT" ]; then basename "$(readlink "$CURRENT")"; fi; }

# assert_base INDEX_HTML PREFIX: the built index.html must reference its assets under PREFIX (a build made with a
# wrong Vite base would load nothing in the browser). Dies with a clear message otherwise.
assert_base() {
  grep -q "=\"$2assets/" "$1" || die "збірка $1 не під базовим шляхом $2 (перевірте base у vite.config.ts і ADMIN_BASE)"
}

# switch_to ID: atomically points current at the release and restarts the service.
switch_to() {
  ln -sfn "$REL_DIR/$1" "$CURRENT.new"
  mv -T "$CURRENT.new" "$CURRENT"
  # shellcheck disable=SC2086  # RESTART_CMD is split into words on purpose
  $RESTART_CMD
}

# stop_service: stops the service after a failed first deploy; never fails the caller.
stop_service() {
  # shellcheck disable=SC2086  # STOP_CMD is split into words on purpose
  $STOP_CMD
}

healthy() { "$HERE/healthcheck.sh" --retries "${HEALTH_RETRIES:-15}" --delay "${HEALTH_DELAY:-2}" "$HEALTH_URL" >/dev/null 2>&1; }

# The whole body is a function and the script ends with `exit`: bash has parsed everything before
# running, so replacing this file on disk (git checkout in src) cannot corrupt the running script.
main() {
  local ref="origin/main" mode="deploy" force=0 dry_run=0
  local args=("$@")
  while [ $# -gt 0 ]; do
    case "$1" in
      --ref) ref="${2:?потрібна ревізія}"; shift 2 ;;
      --rollback) mode="rollback"; shift ;;
      --force) force=1; shift ;;
      --dry-run) dry_run=1; shift ;;
      -h|--help) sed -n '2,22p' "$0"; return 0 ;;
      *) die "невідомий аргумент: $1" ;;
    esac
  done

  [ "$(id -u)" -ne 0 ] || die "не запускайте від root: використайте користувача medtablo"
  # Node 22 is required to BUILD and deploy. A rollback only switches the symlink, so it must work on whatever
  # Node the previous release supports (e.g. after returning to Node 20, UPGRADE_PLATFORM.md).
  if [ "$mode" != "rollback" ]; then
    command -v node >/dev/null || die "node не знайдено (потрібен Node.js 22)"
    [ "$(node -p 'process.versions.node.split(".")[0]')" -ge 22 ] || die "потрібен Node.js >= 22"
  fi
  # deploy/nginx-site.conf is bound to /organization/ (location blocks, try_files): another cabinet base would build
  # a site nginx does not serve. Change the fragment and CABINET_DIR together, never ADMIN_BASE alone.
  [ "$mode" = "rollback" ] || [ "$ADMIN_BASE" = "/$CABINET_DIR/" ] \
    || die "ADMIN_BASE має бути /$CABINET_DIR/: фрагмент nginx прив'язаний до цього шляху (див. deploy/README.md)"
  [ -r "$ENV_FILE" ] || die "немає $ENV_FILE (створіть за .env.example, див. deploy/README.md)"

  # Dry run changes nothing: no directories, no lock, no fetch, no checkout.
  if [ "$dry_run" = 1 ]; then
    if [ "$mode" = "rollback" ]; then
      log "dry-run: перемкнув би current на реліз з $BASE/previous і перезапустив; перевірив би health"
    else
      log "dry-run: git fetch + checkout $ref у $SRC_DIR; збірка нового релізу (git archive, npm ci --ignore-scripts, rebuild, build з ADMIN_BASE=$ADMIN_BASE; копіювання player у www/, суперадмінки у www/$SUPERADMIN_DIR/, кабінету у www/$CABINET_DIR/);"
      log "dry-run: backup.sh predeploy; prisma migrate deploy; перемикання current; перезапуск; healthcheck; автовідкат при невдачі"
    fi
    return 0
  fi

  # One deployer at a time. After the re-exec below the lock is inherited (fd 9), not taken again.
  if [ -z "${DEPLOY_REEXEC:-}" ]; then
    mkdir -p "$BASE"
    exec 9>"$BASE/.deploy.lock"
    flock -n 9 || die "інше розгортання вже виконується"
  fi

  if [ "$mode" = "rollback" ]; then
    local cur prev
    cur="$(current_id)"
    prev=""; [ -f "$BASE/previous" ] && prev="$(cat "$BASE/previous")"
    [ -n "$prev" ] && [ -d "$REL_DIR/$prev" ] || die "немає попереднього релізу для відкату"
    log "відкат: ${cur:-<немає>} -> $prev"
    # A release built before ADR 0027 has no www/organization/: its cabinet is under /admin/. The fragment of nginx
    # for the new layout would then show it wrongly; the operator must restore the old fragment (deploy/README.md).
    if [ ! -f "$REL_DIR/$prev/www/$CABINET_DIR/index.html" ]; then
      log "УВАГА: у релізі $prev немає www/$CABINET_DIR/ (збірка до ADR 0027): поверніть і попередній фрагмент nginx та /etc/medtablo/medtablo.env, див. deploy/README.md"
    fi
    switch_to "$prev"
    # The release we left becomes the new "previous": running --rollback twice flips back and forth.
    if [ -n "$cur" ]; then echo "$cur" > "$BASE/previous"; fi
    healthy || die "після відкату healthcheck не пройшов: дивіться journalctl -u medtablo"
    log "відкат виконано, сервіс здоровий"
    return 0
  fi

  [ -d "$SRC_DIR/.git" ] || die "немає клону репозиторію в $SRC_DIR (див. deploy/README.md)"
  git -C "$SRC_DIR" fetch --tags --prune origin
  local sha short
  sha="$(git -C "$SRC_DIR" rev-parse --verify "$ref^{commit}")" || die "ревізію '$ref' не знайдено"
  short="${sha:0:8}"

  # Keep deploy/*.sh and the unit files in src in sync with the release being deployed, then run the
  # updated copy of this script (once; DEPLOY_REEXEC guards against a loop).
  git -C "$SRC_DIR" checkout --quiet --detach "$sha"
  if [ -z "${DEPLOY_REEXEC:-}" ]; then
    log "src оновлено до $short, перезапускаю оновлену версію deploy.sh"
    DEPLOY_REEXEC=1 exec "$SRC_DIR/deploy/deploy.sh" "${args[@]}"
  fi

  # Leftovers of a killed or failed build (we hold the lock, so nobody else is building).
  if [ -d "$REL_DIR" ]; then
    find "$REL_DIR" -mindepth 1 -maxdepth 1 -type d -name '*.building' -prune -exec rm -rf -- {} +
  fi

  local cur
  cur="$(current_id)"
  # Idempotency: skip only if this commit is active AND the service is healthy right now.
  if [ -n "$cur" ] && [[ "$cur" == *"-$short" ]] && [ "$force" != 1 ]; then
    if healthy; then
      log "коміт $short уже розгорнуто ($cur) і сервіс здоровий; для повторного розгортання додайте --force"
      return 0
    fi
    log "коміт $short активний, але сервіс НЕ здоровий: розгортаю заново"
  fi

  local id new
  id="$(date -u +%Y%m%d%H%M%S)-$short"
  new="$REL_DIR/$id"
  building="$new.building"
  log "розгортання $ref ($short) як $id"

  mkdir -p "$REL_DIR"
  # `building` is a global (not `local`): the EXIT trap runs after main's locals are gone.
  trap 'if [ -n "${building:-}" ]; then rm -rf -- "$building"; fi' EXIT
  rm -rf -- "$building"; mkdir -p "$building"

  # 1. Source of exactly this revision, without .git.
  git -C "$SRC_DIR" archive "$sha" | tar -x -C "$building"

  # 2. Dependencies and build. Lifecycle scripts are off for the whole tree (supply-chain hygiene);
  #    only the packages that need an install step are rebuilt explicitly, then the Prisma client is generated.
  #    NODE_ENV is unset: the build needs devDependencies.
  (
    cd "$building"
    env -u NODE_ENV npm ci --ignore-scripts --no-audit --no-fund
    # argon2: its prebuilt binary segfaulted on Node 20.20; node-gyp-build detects a bad binary and compiles
    # from source, so build-essential and python3 are REQUIRED on the server (the smoke test below loads it).
    env -u NODE_ENV npm rebuild argon2 esbuild prisma @prisma/engines
    env -u NODE_ENV node scripts/prisma.mjs generate --no-hints
    env -u NODE_ENV ADMIN_BASE="$ADMIN_BASE" VITE_SUPERADMIN_BASE_PATH="$VITE_SUPERADMIN_BASE_PATH" \
      VITE_CABINET_BASE_PATH="$VITE_CABINET_BASE_PATH" npm run build
    # Smoke test of the built server (loads dist/index.js with a dummy env, no real DB, own port):
    # a broken bundle fails here, before migrations and before the switch.
    env -u NODE_ENV node scripts/check-server-bundle.mjs
  )

  #    devDependencies are deliberately NOT pruned (no `npm prune --omit=dev`): step 5 runs
  #    `prisma migrate deploy` from this release and the Prisma CLI is a devDependency.

  # 3. Static files (ADR 0027): the board at the root of www/, the SUPERADMIN (apps/superadmin) in www/admin/, the clinic
  #    CABINET (apps/admin) in www/organization/ (the FastPanel site root points to www/). The old cabinet used to be in
  #    www/admin/: nothing is copied from an earlier release, every release carries its own full set.
  mkdir -p "$building/www/$SUPERADMIN_DIR" "$building/www/$CABINET_DIR"
  cp -R "$building/apps/player/dist/." "$building/www/"
  # The website widget (ADR 0040): widget.js, widget.html (read by Node) and its hashed assets next to the board's.
  cp -R "$building/apps/player/dist-widget/." "$building/www/"
  cp -R "$building/apps/superadmin/dist/." "$building/www/$SUPERADMIN_DIR/"
  cp -R "$building/apps/admin/dist/." "$building/www/$CABINET_DIR/"
  [ -f "$building/www/index.html" ] && [ -f "$building/www/$SUPERADMIN_DIR/index.html" ] \
    && [ -f "$building/www/$CABINET_DIR/index.html" ] \
    && [ -f "$building/www/widget.js" ] && [ -f "$building/www/widget.html" ] || die "збірка не створила index.html (табло, суперадмінки чи кабінету)"
  assert_base "$building/www/$SUPERADMIN_DIR/index.html" "/$SUPERADMIN_DIR/"
  assert_base "$building/www/$CABINET_DIR/index.html" "$ADMIN_BASE"
  chmod -R go-w "$building/www"
  find "$building/www" -type d -exec chmod 755 {} +
  find "$building/www" -type f -exec chmod 644 {} +
  [ -f "$building/apps/server/dist/index.js" ] || die "збірка сервера не створила apps/server/dist/index.js"

  # 4. DB backup before migrations (there is something to restore if a migration damages data).
  if [ -n "$cur" ]; then
    "$HERE/backup.sh" predeploy
  else
    log "перше розгортання: у базі ще нічого зберігати, бекап пропущено"
  fi

  # 5. Migrations. DATABASE_URL only in the environment of the child process, never in arguments.
  ( cd "$building" && DATABASE_URL="$(env_get DATABASE_URL)" node scripts/prisma.mjs migrate deploy )

  # Was the active release healthy before we touch it? Only a healthy one may become `previous`.
  local cur_ok=0
  if [ -n "$cur" ] && HEALTH_RETRIES=1 healthy; then cur_ok=1; fi

  # 6. Release ready: move it out of .building and switch.
  mv "$building" "$new"
  trap - EXIT
  # 7. Switch + health check. A failed switch (the restart command itself fails after `current`
  #    already points at the new release) takes the same road as a failed health check:
  #    restore the previous release and drop the broken one. `previous` is untouched until
  #    success, so --rollback still points at a good release.
  local switched=0
  if switch_to "$id"; then switched=1; else log "перемикання на $id не вдалося (перезапуск сервісу завершився помилкою)"; fi
  if [ "$switched" = 1 ] && healthy; then
    if [ "$cur_ok" = 1 ]; then echo "$cur" > "$BASE/previous"; fi
    log "розгорнуто: $id, сервіс здоровий"
  else
    if [ "$switched" = 1 ]; then log "healthcheck НЕ пройшов"; fi
    if [ -n "$cur" ] && [ -d "$REL_DIR/$cur" ]; then
      log "автовідкат на $cur"
      if switch_to "$cur" && healthy; then
        log "відкат успішний, сервіс здоровий"
      else
        log "УВАГА: і після відкату сервіс не здоровий: дивіться journalctl -u medtablo"
      fi
    else
      # First deploy: there is no release to go back to. Never leave the service running against
      # a missing `current` (it would look alive while serving a deleted release).
      rm -f "$CURRENT"
      if stop_service; then
        log "ПЕРШЕ розгортання не вдалося: сервіс ЗУПИНЕНО, current прибрано (відкочуватись нікуди)"
      else
        log "УВАГА: ПЕРШЕ розгортання не вдалося, а зупинити сервіс не вдалося: виконайте вручну sudo systemctl stop medtablo"
      fi
    fi
    rm -rf "${new:?}"
    die "розгортання $id не вдалося (міграції БД залишилися застосованими); журнал: journalctl -u medtablo"
  fi

  # 8. Prune old releases (keep the newest $KEEP_RELEASES, plus the active and the previous ones).
  local prev_id ids old
  prev_id=""; [ -f "$BASE/previous" ] && prev_id="$(cat "$BASE/previous")"
  mapfile -t ids < <(find "$REL_DIR" -mindepth 1 -maxdepth 1 -type d -name '[0-9]*-*' ! -name '*.building' -printf '%f\n' | sort -r)
  if [ "${#ids[@]}" -gt "$KEEP_RELEASES" ]; then
    for old in "${ids[@]:$KEEP_RELEASES}"; do
      if [ "$old" != "$id" ] && [ "$old" != "$prev_id" ]; then
        log "видаляю старий реліз $old"
        rm -rf "${REL_DIR:?}/$old"
      fi
    done
  fi
}

main "$@"
exit $?
