# Changelog

All notable changes to MedTablo are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
The first release is `0.3-mvp`.

## [Unreleased]

## [0.5] — 2026-12-08

### Fixed

- A board showing a real alert no longer returns to the schedule when the server restarts during that alert. The warning stays until the server has new data, at most 30 minutes after the last confirmation. A screen that was not yet showing the alert still shows the schedule until the server's first successful poll.
- After a server outage, changes and alerts no longer wait up to 30 seconds for the board's retry pause.
- After an outage the board restores its live connection as soon as the server answers again; a board reloaded without a network retries at least every 30 seconds.

## [0.4] - 2026-12-07

Changes since `v0.3-mvp`: several languages, live and offline boards, air raid alerts, the queue system, the Android TV app and user management.

### Breaking changes

- **The alert source is now Ukraine Alarm instead of alerts.in.ua.** In the production env file remove `ALERTS_TOKEN` (and `ALERTS_API_BASE*`) and add `UKRAINEALARM_TOKEN`. The old key does not work with the new service. Without the new key the schedule works and the map shows «Немає даних».
- The community chosen under the old source is removed by a migration: on the «Тривоги» tab check the oblast and choose the district or community again.
- Upgrading from `v0.3-mvp`: follow «Оновлення з версії v0.3» in `deploy/README.md` (new `QUEUE_KEY_SECRET`, systemd unit, nginx fragment, reload of open boards).

### Added

- Languages: the board rotates the chosen languages (10-60 s); «Мови» tab with a translation editor; import and export of `locales/<code>/` folders; transliteration of doctor names (KMU resolution No. 55).
- Real time and offline: changes reach the board over WebSocket; without a network the board shows the last schedule with the «Офлайн з HH:MM» mark.
- Air raid alerts: red and yellow full-screen warning with the shelter address and a map of Ukraine, district or community selection, siren with adjustable length (10-60 s, default 30 s), «ВІДБІЙ» screen with a short all-clear sound, test mode.
- Queue system: «Запрошуємо: талон → кабінет» on the board, settings and «Перевірити зараз» in the admin panel.
- Users: «Користувачі» tab (add, change role, set password, delete), «Журнал» tab, «Змінити пароль» button, and a `reset-password` command for the server owner when no administrator can sign in.
- Organization logo upload, shown on the board.
- Player: «На весь екран» button (browser only), automatic recovery after errors or a frozen page, screen wake lock.
- Android TV app: full-screen wrapper with autostart; settings open by holding OK or by 7 quick presses.
- Documentation: `docs/SCREENS_SETUP.md` (connecting screens), `docs/DEPLOY_DISPLAY.md` (deployment on Ubuntu 24.04).

### Changed

- The editor role may now start and stop test alerts.
- An alert that has not been confirmed by the server for 30 minutes is removed from the screen, on a running board too. No «ВІДБІЙ» is shown in that case.

### Fixed

- The board clock and the «today» column use server time, not the device clock.
- Board layout: the offline mark no longer covers the page number; long specialities and names shrink or break at a syllable.
- Admin panel: keyboard focus after «Відбій» and logo actions; status panels on narrow phone screens.
- Deployment: Ubuntu 24.04 support, `argon2` built from source, `NODE_ENV` from the template no longer applies to production, corrected update, rollback and PM2 instructions.

### Not verified yet

- The live Ukraine Alarm service with a real key.
- Deployment on the production server.
- Android: the «no connection» screen after clearing app data.

## [0.3-mvp] - 2026-12-02

MVP: a hospital can import its schedule from Excel, pair screens by a 6-digit code and show each floor's schedule on its own screen. Covers plan days 1-3.

### Added

Admin panel (Ukrainian interface):

- Sign-in page and an app shell with tabs that depend on the user role (admin, editor, viewer); skip link and keyboard focus handling.
- "Розклад" tab: add, edit, delete and reorder doctors, search, floor filter, "Прийому немає" mark; read-only for the viewer role.
- Excel: import with a preview and confirmation before anything is written, export to `.xlsx`, copy as a table to the clipboard. The real customer template (13 doctors) imports without manual edits. Malformed files give clear messages and nothing is imported.
- Floors tab: floors and the address of the nearest shelter. A floor that still has doctors or screens cannot be deleted; the dialog shows how many.
- "Екрани" tab: connect a screen by entering its 6-digit code and choosing a floor (or all floors), rename, change floor, disconnect. Status online / offline / never connected, refreshed every 20 s.
- "Вигляд" tab: three themes (blue, green, contrast) with a preview, the "Великі літери" switch, organization name and subtitle. Only admin can change them; other roles see read-only text.

Player (the board, opened as a web page):

- Pairing screen with a large 6-digit code; the pairing survives a page reload, and disconnecting in the admin gives a new code.
- Schedule board: header with logo, organization name, floor and Kyiv time; Mon-Fri table, today's column highlighted (colour, arrow and frame), 7 rows per page, paging every 10 s with "Сторінка N з M". Rows are fitted by measured height. The picture is the same at Full HD and 4K.
- Floor zones: a screen bound to a floor shows only that floor's doctors; a screen without a floor shows all doctors with a "Пов." column. A change of mode is picked up without a reload.
- Themes and "Великі літери" from the admin are applied to the board; screens pick up changes within 30 s.

Server:

- Session sign-in (argon2id), roles admin / editor / viewer, role checks on every route.
- Audit journal of all changes made through the admin and of sign-in events; `GET /api/audit` for admin.
- Endpoints for doctors, floors, screens, appearance, organization, Excel import preview and commit, and the player state.
- Demo seed: 13 doctors on 3 floors, Ukrainian and English languages, one admin.

Deploy and tooling:

- `deploy/`: instructions for the customer (Contabo + FastPanel), `deploy.sh` with release directories, a backup before each deploy, migrations, health check and automatic rollback (and `--rollback`), `backup.sh` (daily `pg_dump`, 14 copies kept), `restore.sh`, systemd unit and timer, PM2 config, nginx fragment.
- `deploy/cloudflare.md`: Cloudflare settings (SSL mode, cache rules, disabling features that inject scripts, origin firewall) and `curl -sI` checks.
- Monorepo (`apps/server`, `apps/admin`, `apps/player`, `packages/shared`), local embedded PostgreSQL for development, Playwright end-to-end tests, ADR 0001-0010 and screenshots in `docs/screenshots/`.

### Changed

- Excel libraries: `read-excel-file` and `write-excel-file` replace SheetJS `xlsx` (a known vulnerability in the npm version; see `docs/adr/0004-excel-import-export.md`).
- Deleting a floor with doctors or screens is now refused instead of silently detaching them (migration `floor_fk_restrict`).
- User login is globally unique and lower case.
- Hosting plan changed after the customer meeting: Contabo + FastPanel behind Cloudflare; the player is a browser page on a PC and, later, an Android TV app.
- Board fonts raised for reading from a distance (not smaller than 1.6% of the board width, about 31 px at 1080p); hours wrap after the dash.

### Fixed

- Board: rows and the footer no longer run off the screen; free-text hours and long names no longer clip a day cell.
- Server answers 409 (not 500) on parallel-write conflicts and unique or foreign-key violations; 503 when the connection pool is exhausted.
- Creating a doctor for a floor deleted a moment earlier returned 500; it now returns 400.
- Admin accessibility: name for the pairing code, focus after sign-in, page title on the sign-in page, 44 px action buttons on narrow screens, focus returning to "Імпорт з Excel" after the dialog closes.
- Deploy: a restart or health-check failure rolls back instead of leaving a half-switched release; the restore script refuses foreign dumps and system database names.

### Security

- Every database query is scoped to the organization; tests check isolation between organizations.
- Sessions: `HttpOnly`, `SameSite=Lax` cookie (`Secure` in production), only a hash of the token is stored, 12 h sliding lifetime.
- Lock for 5 minutes after 5 failed sign-ins (also for unknown logins); rate limit on `/api/auth/*`; CSRF protection by checking the request origin.
- Screen tokens are stored as hashes; pairing codes expire after 15 minutes and are rate limited.
- The real client IP is taken from `CF-Connecting-IP` only when the request comes from Cloudflare ranges and `CLOUDFLARE_MODE=true`; `/api/*` is never cached.
- All text input is validated by Zod, normalised to NFC; control, bidirectional and private-use characters are rejected. Excel files are checked for size and compression ratio.
- Secrets are redacted in logs; the audit journal stores field names and counters, not content.

### Known limitations

- Deploy (tasks 3.4 and 3.4a) was **not verified on a real server**. The scripts were tested locally with stubs; real `pg_dump`/`pg_restore`, systemd, FastPanel, nginx, Let's Encrypt and Cloudflare were not run. The server is expected the morning after this release. The acceptance item "the board opens over HTTPS" is therefore unverified.
- Logo upload is not built: it waits for the customer's answer. Name and subtitle are editable.
- "Великі літери" only switches text to upper case (as in the prototype); it does not scale the text.
- Not built yet: languages and language rotation, WebSocket updates (changes reach screens within 30 s), offline cache, air-raid alerts and the siren, the queue system integration.
- Open before a public deploy: a global rate limit on `/api/*` and retention (cleanup) of `AuditLog`.
- Rows per page (7) and the paging period (10 s) are fixed and not configurable.
- The end-to-end tests run against development servers: the production build, Service Worker and IndexedDB are not covered.
