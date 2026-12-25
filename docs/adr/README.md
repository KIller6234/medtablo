# Журнал архітектурних рішень (ADR)

Рішення записані англійською: одне рішення на файл. Нумерація наскрізна. Нове рішення отримує наступний вільний номер; номери не використовують повторно.

**Зарезервовано, файлу ще немає:** `0029` для блоку iframe у вигляді табло (R3.1, СФ-8). Ні номер, ні сам блок не починають без окремого підтвердження власника (`docs/QUESTIONS.md`, питання про iframe). ADR 0028 і 0030 на це посилаються.

| Файл | Тема |
|---|---|
| [0001](0001-monorepo-and-tooling.md) | Monorepo and tooling |
| [0002](0002-local-database.md) | Local database for development and tests |
| [0003](0003-admin-app.md) | Admin app (`apps/admin`) structure |
| [0004](0004-excel-import-export.md) | Excel import and export of the doctors schedule (task 2.3) |
| [0005](0005-screens-pairing.md) | Screens, pairing by code, screen token, heartbeat (task 2.5) |
| [0006](0006-player-session-and-board.md) | Player session, board and bundle budget |
| [0007](0007-appearance.md) | Board appearance (themes, large text) |
| [0008](0008-cloudflare-and-deploy.md) | Cloudflare client IP trust and FastPanel deployment |
| [0009](0009-e2e-harness.md) | E2E harness |
| [0010](0010-realtime-and-i18n-extension-points.md) | Extension points for days 4-6 (languages, WebSocket, alerts) |
| [0011](0011-languages-tab-and-translations.md) | "Languages" tab, translations and the folder format (task 4.3) |
| [0012](0012-realtime-and-offline.md) | Realtime channel (5.1) and offline mode (5.2) |
| [0013](0013-alerts-service.md) | Alerts service (task 6.1) |
| [0014](0014-queue-integration.md) | Queue system integration (tasks 7.1-7.3) |
| [0015](0015-ukrainealarm-source.md) | Alert source replaced by Ukraine Alarm (API v3) |
| [0016](0016-organization-logo.md) | Organization logo (task A.1) |
| [0017](0017-platform-mvp.md) | platform superadmin MVP |
| [0018](0018-client-sign-in.md) | client sign-in, clinic address and the owner role |
| [0019](0019-platform-suoq-part-a.md) | impersonation, limits, extension and branding (part А) |
| [0020](0020-logo-normalization.md) | Logo normalisation: decode and re-encode with sharp |
| [0021](0021-access-modes.md) | access modes of the cabinet and the daily status job |
| [0022](0022-invitations-and-reset.md) | invitations, "forgot password" and the mail transport |
| [0023](0023-create-superadmin-cli.md) | the first superadmin is created by a command on the server |
| [0024](0024-monitoring-notifications-allowlist.md) | platform monitoring, Telegram notifications and the superadmin IP allowlist |
| [0025](0025-android-ota-apk.md) | Android OTA updates (APK releases) |
| [0026](0026-board-ticker.md) | moving line (ticker) at the bottom of the board |
| [0027](0027-single-origin-paths.md) | one origin, separate paths for the superadmin and the clinic cabinet |
| [0028](0028-email-verification.md) | confirming the e-mail of a user |
| [0029](0029-iframe-block-on-board.md) | iframe block on the board: static `frame-src https:`, allowlist checked by server and player, no migration |
| [0030](0030-branch-scoped-floors-doctors.md) | floors and doctors belong to a branch |
| [0031](0031-data-model-floor-doctor-stay.md) | Floor and Doctor stay the model of the `medical` product; Zone and ScheduleItem are deferred |
| [0032](0032-queue-provider-seam.md) | QueueProvider, the seam between the queue poller and a clinic's queue system (SuoQ adapter) |
| [0033](0033-platform-screen-unpair.md) | unpairing a screen from the superadmin |
| [0034](0034-migrate-existing-org-cli.md) | `migrate-existing-org`, moving a pre-platform clinic into the platform model |
| [0035](0035-server-module-boundaries.md) | server module boundaries, tenant clients and raw SQL |
| [0036](0036-board-settings-nightly-reload-clock.md) | board settings in `Settings.langRotation`, the nightly reload and the server clock offset |
| [0037](0037-offsite-backup-and-host-checks.md) | off-site backup and host checks in the application |
| [0038](0038-step-up-totp.md) | step-up TOTP for the sensitive actions of the platform, idle timeout, sign-in counters |
| [0039](0039-alert-state-in-db.md) | alert state stored in the database per provider region; trusted for 30 minutes after a restart |
| [0040](0040-schedule-widget-for-clinic-site.md) | schedule widget for the clinic's website: `widget.js`, `/widget/<publicKey>`, `frame-ancestors` per key, table `WidgetKey` (accepted 2026-12-19) |
| [0041](0041-user-branch-access.md) | rights of an editor or viewer to separate branches (КК-6) |
| [0043](0043-public-api-read-only-key.md) | read-only API key of an organization: `/api/public/v1/schedule`, table `ApiKey` (hash only), rotation, limits (P6.7) |
| [0044](0044-editable-mail-templates.md) | own texts of the invitation, reset and confirmation mails per clinic, uk/en, whitelist placeholders, table `MailTemplate` (P2.13) |
| [0045](0045-board-brand-background-footer.md) | full branding of the board: background colour or picture (veil kept AA by computation) and a plain-text footer; `branding` option enforced for the new routes (P2.14) |
| [0046](0046-offline-screen-notices.md) | letters about an offline screen (КК-5): opt-in per clinic, mail only, one letter per episode and pass, recovery letter, hourly cap, tables `OfflineNotifySettings` and `ScreenOfflineNotice` |
| [0047](0047-support-and-knowledge-base.md) | support requests of a clinic (КК-7) and their queue in the superadmin (СА-8): statuses, answers, internal notes, strict attachments in the database, anti-spam limits, mail about an answer, knowledge base with a safe renderer, tables `SupportTicket`, `SupportMessage`, `SupportAttachment`, `SupportNote`, `KbArticle` |
| [0048](0048-platform-settings-and-secrets.md) | settings of the platform in the superadmin (СА-12): registry of keys, AES-256-GCM secrets with `PLATFORM_SECRETS_KEY` (key id, nonce, name as associated data), rotation, owner-only changes with step-up, journal without values, live SMTP and Ukraine Alarm key with the environment as fallback, table `PlatformSetting` |
| [0049](0049-field-schemas-and-template-editor.md) | field schemas in the core (7 field types, `validateRecord`, own fields of a clinic, Excel by schema) and the schema editor of the superadmin (СФ-1, СА-9): versions with a kept history, type change forbidden, tables `FieldSchema`, `FieldSchemaRevision`, `CustomField` |
| [0050](0050-partners.md) | partners (СА-10, ДП-10): role `partner` in the superadmin with TOTP and a deny-by-default guard `partnerScope`, quota with a row lock, plan-based grants, `Organization.partnerId`, accrual journal in whole kopiykas (manual base, percentage, half-up), tables `Partner`, `PartnerAccrual` |
| [0051](0051-education-school-template.md) | product `education`: school/university timetable (bells, groups, lessons with week parity, substitutions, holidays), board template as a lazy player chunk, screen template and group binding, Excel by field schema, own fields tab, new bundle budget (P3.2, P3.3 partly, P3.1a/b) |
| [0052](0052-sport-training-template.md) | product `sport`: venues, sections with age ranges, weekly sessions with own times, cancellations/moves on a date, days off, lazy board chunk, Excel import; the common core of the sector products (`products/common`) for culture and transport (P4.1, P4.4, P4.5, СФ-9) |
| [0053](0053-culture-events-template.md) | product `culture`: halls, events and dated shows with a status word (no tickets, cancelled, moved, free entry) and an age limit badge, poster of 1–7 days, lazy board chunk on the shared sector chunk, Excel import by slot (replace from the first date of the file, status kept), demo club (P4.2, P4.4, P4.5, СФ-9) |
| [0054](0054-transport-departures-template.md) | product `transport`: stops, routes, departures by weekday mask or date, changes of a date, a state in words (boarding, delayed +N min, cancelled, departed), list of the next departures with real-time minutes (`kyivWallToMs`), grouping by platform, Excel import with a replace window per route and `removedChanges`, lazy board chunk, player budget raised to 142 KB, proposal to precache only the chunk of the screen's product (P5.1, P5.3 partly, P4.4, P4.5, СФ-9) |
| [0055](0055-screen-template-picker.md) | screen template picker (СФ-9): one "screen constructor" in the common "Екрани" tab chooses template then target (floor, group, venue, hall, stop) from the products the clinic has open; same PATCH, no migration; static demo preview in a new tab (`/?preview=`), no write; product tabs lose their binding tables |
| [0056](0056-education-higher.md) | education `higher` mode (a pair of several bells, day grid by corpus, all-corpuses screen), closed access read by the product of the screen, audit leftovers of the school (P3.3, P3.4, P3.2) |
| [0057](0057-local-llm-auto-translation.md) | automatic translation of free text by a local language model (llama.cpp service, sweeper worker, marker table, benchmark-chosen model) |
