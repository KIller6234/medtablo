# Changelog

All notable changes to MedTablo are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
The first release is `0.3-mvp`.

## [Unreleased]

## [1.4.1] — 2026-12-25

Upgrade steps: `docs/UPGRADE_v1.4.1.md`. No migrations (the count stays 35).

### Changed

- The cabinet shows only the tabs of the clinic's own products. Medical: Schedule, Floors, Queue. Education, Sport, Culture and Transport appear only when the product is open. Shared: Screens, View, Languages, Integrations (widget/API options, admin and owner only), Alerts, Users, Journal, Support.
- Widget, API keys, mail templates, offline notifications and help left the menu; they stay reachable at `#/widget`, `#/api`, `#/mailTemplates`, `#/offlineNotify`, `#/help`.
- A clinic with no access records sees the menu as before; if `/api/access` fails, the tabs stay (fail-open). The «Мови» tab is now in the menu of clinics without doctors.
- `GET /api/access` may return one more flag, `medical: false` (only when another product is open and `medical` is not).
- Terms: «Зал/Hall», «ще занять: N», «Змінено», «Scheduled», «Прибуло» (en «Arrived»).

### Fixed

- Sport, culture and transport boards: the outline of the «Зараз» row is not clipped, transport columns, the route name takes up to two lines, the «до кінця N хв» bar is visible in the «Контраст» theme.

### Known limits

- The «Arrived» screen is not built (needs a migration). Long route and stop names are cut to two lines on the board (full text in the cabinet).

## [1.4.0] — 2026-12-25

Upgrade steps: `docs/UPGRADE_v1.4.0.md`. Automatic translation is not part of this release.

### Added

- Board template «Education» for a school or a college: groups, bells, lessons, substitutions, holidays, Excel import and export (ADR 0051).
- Higher education mode: a pair of several bells, a day grid by corpus, the «All corpuses» screen, the clinic type switch in the cabinet (admin only) (ADR 0056).
- Board template «Sport» (training schedule), «Culture» (events and shows with a status word and an age badge) and «Transport» (departures by weekday or date, a state in words, real-time minutes), each with a cabinet tab and Excel import (ADR 0052, 0053, 0054).
- Screen template picker: the «Екрани» tab chooses the board template and its target per screen, with a preview on demo data in a new tab that writes nothing (ADR 0055).
- Teacher names on the English board are transliterated per Cabinet of Ministers resolution No. 55 when there is no manual translation; education terms for uk and en are aligned.
- Development demo commands `education-demo`, `sport-demo`, `culture-demo`, `transport-demo` (refuse in production), and a server hardening guide `docs/OPS_HARDENING.md`.

### Changed

- Closed access is read by the product of the screen template: a clinic whose product is closed sees «Доступ завершено» without alerts (ADR 0021, 0056). The medical template behaves as before.
- Replace-imports of sport, culture and transport require the confirmed number of removed records (`expectedRemoved`).
- All sector boards share one padding under the clock strip; the cached part of the player grew (limit 160 KB, main file 116 KB).
- Product tabs no longer have their own screen binding tables: they link to the «Екрани» tab.

### Fixed

- Board grid of education: paging for long words and many bells, fonts not smaller than 1.6 % of the screen width, merged empty cells, fair share of corpuses when cut.
- The cabinet: table wrapping, an overlap error next to the field, an aria-disabled clinic type control for non-admins, pair number for screen readers.

### Migrations

Five new migrations. All are additive (new tables and columns, a wider CHECK on `Screen.template`); the old code ignores them, so rolling the application back is safe.

1. `20261230100000_education_school`
2. `20261231100000_sport_training`
3. `20261231110000_culture_events` (changed before the release; it was never applied on production)
4. `20261231120000_transport_departures`
5. `20270101100000_education_higher`

No new environment variables, no new Cloudflare rules, and no nginx changes. The Android app needs no update (it opens the board page).

## [1.3.0] — 2026-12-23

Changes since `v0.5` up to `v1.3.0`: the platform superadmin, access modes, branches, one domain with separate paths, and many board and operations improvements. The update is described step by step in `docs/UPGRADE_PLATFORM.md` and `docs/UPGRADE_v1.3.0.md`.

### v1.3.0 (since v1.2.0)

Upgrade steps: `docs/UPGRADE_v1.3.0.md`.

- Added: partners (role, quotas, partner cabinet, manual accruals), field schemas and template editor, platform settings with encrypted secrets, support tickets and knowledge base, offline notices, board brand, API key, mail templates, screens and groups.
- Changed: nginx request body limits; new environment variable `PLATFORM_SECRETS_KEY`.

### Breaking changes

- **ATTENTION for clinic staff (reception): the address of the cabinet changes.** The cabinet moves from `…/admin/` to `…/organization/login` (the clinic's own page is `…/organization/<clinic id>`). There is **no automatic redirect**, because `/admin/` now belongs to the superadmin. Bookmarks and old invitation or password-reset links stop working (ask the platform team to send new ones), and **everyone has to sign in again once** (same login and password). The boards on the screens are not affected. A ready text for the clinic is in `docs/UPGRADE_PLATFORM.md`.
- Session cookies are now `SameSite=Strict`, with separate cookies for the cabinet and for the superadmin (ADR 0027).
- Node.js 22 LTS is required on the server (`engines` is `>=22`); the server needs `build-essential` and `python3` to build `argon2`.
- New environment variables for the superadmin and operations (`PLATFORM_KEY_SECRET`, `PLATFORM_ORIGINS`, `CABINET_ORIGIN`, `SUPERADMIN_BASE_PATH`, `CABINET_BASE_PATH`, `APK_STORAGE_DIR` and optional ones for support contacts, Telegram, disk and backup checks). The full table is in `docs/UPGRADE_PLATFORM.md`; see also `.env.example`. The server does not start with invalid values.
- The nginx fragment (`deploy/nginx-site.conf`) and the new `deploy/nginx-zones.conf` must be updated; the systemd unit gets `ReadWritePaths` for the APK directory.

### Added

- **Superadmin** at `/admin/` (sign-in with password and a one-time code, TOTP is mandatory): dashboard, clients with owner invitation and branding, issuing, changing and extending access (also for several clients at once, trial clients are skipped unless chosen), signing in to a client's cabinet «as the client» (support session of 30 minutes, red bar, journal), list of screens with unpairing, Android OTA updates (APK releases with rollout percent and revoke), monitoring page, and the platform journal with CSV export. A fresh one-time code is asked again for the sensitive actions (closing access, bulk extend, support sign-in, owner change, APK releases, unpairing a screen); a platform session ends after 45 minutes of inactivity.
- **Access modes** for a clinic: trial, active, past due, `suspended` (cabinet is view-only, real alerts still shown), `closed` (final: cabinet is view-only, the board shows «Доступ завершено» and no alerts, only the platform owner may close access, with the clinic name typed), and `not_started` (access begins later; the cabinet is view-only and a banner shows the start date). A daily job moves access between statuses. Banners and the «Доступ завершено» screen in the cabinet and on the board; support contacts for a closed clinic.
- **One domain, separate paths:** superadmin on `/admin/`, cabinet on `/organization/`, board on `/`. Cookies, rate limits and security headers are separate for each part.
- **Branches:** floors and doctors belong to a branch; the product and branch switcher in the cabinet filters floors, doctors and Excel import by the chosen branch. The switcher is hidden in the production build until the owner decides on the open points (rights per branch, floor numbers per branch).
- **Board view settings** («Вигляд» tab): rows per page (3-15), page period (5-60 s) and an optional subtitle of the clinic; `editor` and `viewer` only read them.
- **Shelters:** the all-floors alert screen lists the shelter of each floor; the cabinet shows who changed a shelter address last and warns about an empty address when screens exist.
- **Moving line (ticker)** at the bottom of the board: text, languages, speed, floors and a period (Kyiv time); hidden during an alert (ADR 0026).
- **Nightly reload of the board** once a day between 03:00 and 05:00 Kyiv time, never during an alert; on by default, can be turned off in «Вигляд» (admin only).
- **Queue system SuoQ:** an adapter between the queue poller and the clinic's system (works on mock data for now); the board shows «Черга недоступна» when the queue cannot be reached, the schedule keeps working.
- **E-mail verification:** a verification page and an «unverified» badge in the cabinet. The requirement to confirm the address for sign-in is behind the flag `REQUIRE_VERIFIED_EMAIL` and is off by default; existing users count as confirmed.
- **Invitations and password reset by e-mail** (a one-time link; the mail transport is a stub until SMTP is configured), the `create-superadmin` command, `create-organization` (an empty clinic with an owner invitation) and `migrate-existing-org` (moves a clinic that existed before the platform into the platform model: first branch, access `medical` without a subscription; `--dry-run`, one transaction, not run on production yet). Commands are described in `docs/CLI.md`.
- **Clinic branding:** logo, colour and display name on the sign-in page; uploaded logos are re-encoded (up to 512 px, 1 MiB limit).
- **Operations:** monitoring of free disk space and the age of the last backup with optional Telegram alerts; an encrypted off-site backup script for a Hetzner Storage Box (not connected: no credentials yet); backups also keep the APK directory.
- **Android:** OTA update of the TV app from the superadmin (the installation is never silent: a person confirms it on the TV), see `docs/ANDROID.md`.
- Documentation: `docs/UPGRADE_PLATFORM.md` (updating the running server), `docs/CLI.md`, a section for a Windows mini PC in `docs/USER_GUIDE.md`, `docs/adr/README.md`.

### Changed

- The board clock follows the server time and always shows Europe/Kyiv.
- The board's content security policy is as strict as the cabinet's (no inline styles or scripts); the board service worker never answers for `/admin/` or `/organization/`.
- Tests: end-to-end tests for the new paths, the security headers of each zone and the isolation of cookies on one origin.
- Board text is larger and easier to read from a distance (body of the schedule and the alert at least 1.6 % of the screen width).

### Fixed

- Two equal bulk-extend requests no longer run at the same time (a row lock).
- The sign-in links «as the client» no longer put the ticket in the address sent to servers (it is in the URL fragment).
- Keyboard focus, contrast of disabled controls and the mobile menu in the admin applications.

### Migrations

Nine new migrations (18 in total; 9 are already in production). All are additive: no column or table is dropped or renamed, the old code ignores the new columns, so rolling the application back is safe.

1. `20261208120000_platform_data_model`
2. `20261208130000_role_owner`
3. `20261208130100_platform_suoq_part_a`
4. `20261209100000_invitations_and_reset`
5. `20261209140000_apk_release`
6. `20261215100000_user_email_verified`
7. `20261215120000_floor_doctor_branch`
8. `20261215120100_floor_doctor_branch_backfill`
9. `20261215150000_auditlog_impersonated_index`

What each one does and how it was rehearsed: `docs/UPGRADE_PLATFORM.md`, chapter 5.

### Not ready yet / waiting for the customer

- SMTP settings (mail on the ukraine.com.ua hosting): without them invitation and password-reset links are not sent, the e-mail verification flag stays off, and the letters about the end of access are not written.
- The date and the time window of the production update.
- Credentials of the Hetzner Storage Box for off-site backups.
- The SuoQ API collection (the adapter works on mock data; the real endpoints and fields are not added yet).
- The signing key of the Android app for OTA updates; the update on a real TV is not tested.
- The alert state is still kept in the server memory only (a restart during an alert can show the schedule until the first poll).
- «Reload the player» and the APK version of a screen in the superadmin, the screen «Team» (platform users are managed by commands), rights per branch and billing are planned for later stages.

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
