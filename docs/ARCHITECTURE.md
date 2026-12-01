# MedTablo architecture (short)

## Modules

| Module            | Role                                                                                                                        | May import |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `packages/shared` | Zod schemas, types, `translit`, `computeLevel`, default UI strings. No Node/DOM deps                                        | nothing    |
| `apps/server`     | Fastify. `routes/` (HTTP, Zod) -> `services/` (logic, no Fastify) -> `repo/` (Prisma). `jobs/`: alerts-poller, queue-poller | shared     |
| `apps/admin`      | React SPA for staff                                                                                                         | shared     |
| `apps/player`     | Light React SPA for screens, Service Worker + IndexedDB                                                                     | shared     |
| `apps/android`    | Kotlin WebView wrapper around the player                                                                                    | -          |

Rules: no imports between apps; no business logic in routes; only `repo/` touches Prisma; no cycles (`npx madge --circular`).

## Data flow

```
admin --REST (cookie session)--> server --> PostgreSQL
                                   |
                                   +--WS /ws/player: "something changed" + type only--> player
player --GET /api/player/state (one JSON, screen token)--> server
pollers (server only): alerts.in.ua every 30 s, queue API every 5-30 s -> in-memory state (+ DB log)
```

- WS carries no data; the player re-fetches `/api/player/state` (<= 50 KB gzip) and caches it in IndexedDB (24 h offline). On WS loss: backoff reconnect plus polling every 30 s.
- Alerts must always show: the poller failing never breaks the schedule; state = "no data".

## Multi-tenancy

Every table has `organizationId`; all queries go through a Prisma extension that injects it from the session or screen token. Isolation test is mandatory. Never accept `organizationId` from request bodies.

## Secrets

`ALERTS_TOKEN`, queue keys, session secret: server `.env` only (or encrypted in DB). Never in `/api/player/state`, admin responses, or logs (pino redaction). Clients never call external APIs.

## Environments

- Dev/tests: embedded PostgreSQL 16 (ADR 0002). Prod (customer meeting 2026-12-01): Cloudflare -> FastPanel reverse proxy on a Contabo VPS (Ubuntu 22.04) -> systemd (or PM2) Node service -> PostgreSQL 16, daily `pg_dump`, 14-day rotation. Client IP comes from `CF-Connecting-IP`, trusted only from Cloudflare ranges (task 3.4a). The player is one bundle for two display modes: a regular desktop browser and an Android TV WebView app.
- See ADR 0001 (tooling), 0002 (database), 0003 (admin app: hash router, fetch client with shared Zod schemas, Vite proxy, folder layout). 0004 (Excel import/export: client-side parse with `read-excel-file`/`write-excel-file`, server gets JSON only, preview + one-transaction commit, merge by default; deviates from SheetJS in CLAUDE.md).

## Cross-tenant references

The tenant extension scopes queries but does not validate foreign keys in payloads. The `repo/` layer must verify that any referenced `floorId` (doctors, screens, Excel import, tasks 1.4/2.x) belongs to the same organization before writing.

## Server runtime and database notes (task 1.3 hardening)

- `NODE_ENV=production` must be set explicitly (systemd unit / `.env`). Without it the server runs in dev mode: random per-process `SESSION_SECRET` (with a WARN), dev DB fallback, no HSTS. In production `DATABASE_URL` and `SESSION_SECRET` (>= 32 chars) are mandatory, `HOST` defaults to `127.0.0.1` (Nginx proxies), `trustProxy` is `loopback` only.
- One `resolveDatabaseUrl()` (`apps/server/src/database-url.ts`) is shared by `db.ts` and `prisma.config.ts`.
- `docker-compose.yml` has no default DB password: set `POSTGRES_PASSWORD` in the environment/`.env` and use the same user/password in `DATABASE_URL` (`postgresql://medtablo:<password>@127.0.0.1:54329/medtablo`). Local dev without Docker uses `npm run db:start` (embedded Postgres, dev-only password, loopback). Still TODO for deploy (9.3): a separate low-privilege app DB role instead of the container superuser.
- Tenant extension: update/updateMany/upsert.update reject `organizationId`/`organization` in data; `Organization` through a scoped client only sees its own row and cannot be created/deleted/upserted (do that with the plain client in seed/admin tooling).

## Authentication (task 1.4)

- Cookie session: random 32-byte token in `medtablo_session` (`HttpOnly; SameSite=Lax; Path=/`, `Secure` in production); the DB (`Session`) keeps only its SHA-256. TTL 12 h, sliding: a session with less than half left is extended and the cookie re-issued. Expired rows are deleted on use and by an hourly sweep.
- Sign-in: `login` is lower-cased and **globally unique** (`User.login @unique`, migration `20261201120000_user_login_globally_unique`, plus a CHECK that it is lower case). Decision: the sign-in form has no organization field, so a per-organization unique login made a shared login unusable for both organizations (cross-tenant DoS and an existence oracle). Creating a user with a login taken in another organization fails; the future user CRUD must report that as a plain conflict. Same 401 text for unknown login and wrong password; unknown logins burn a dummy argon2 verification.
- Lockout: 5 failed attempts -> `lockedUntil` +5 min, HTTP **423** `account_locked` (also for the correct password while locked, and for unknown logins via an in-memory counter, so 423 does not reveal that an account exists). The attempt slot is reserved atomically BEFORE the password check (`reserveLoginAttempt` in `unscoped.ts`: one transaction that clears an expired lock and increments only while unlocked and below the limit; the attempt that reaches the limit sets the lock), so a parallel burst cannot exceed 5. After a correct password the lock is re-checked: a lock set by other parallel attempts wins. Success resets the counter.
- Rate limit (`@fastify/rate-limit`, per `req.ip`, trustProxy loopback only in production): 60/min on all `/api/auth/*`, 10/min on login.
- CSRF: no token; every unsafe request (not GET/HEAD/OPTIONS), on any path (no path-prefix filter: Fastify decodes `/%61pi/...`), needs an `Origin` that is exactly in `CORS_ORIGINS`/`PUBLIC_URL`; no `Origin` is accepted only when the request has no session cookie (curl, screens with their own token). Exceptions only by exact route pattern in `CSRF_EXEMPT_ROUTES` (empty). GET handlers must stay side-effect free. `PUBLIC_URL` is required in production. Dev: add the Vite origin to `CORS_ORIGINS`.
- Authorisation: `requireAuth` / `requireRole('admin', ...)` as `preHandler`; data access via `tenantDb(req, db)` = `forOrganization(db, user.organizationId)`. Pre-tenant lookups live only in `auth/unscoped.ts`.
- Audit: `AuthOptions.onEvent` receives `login_success | login_failed | login_locked | logout` (no secrets); consumed by the audit journal below.

## Audit journal (task 1.5)

- Code: `apps/server/src/audit/` (`index.ts` writer + hook, `routes.ts` read API). Table `AuditLog` (migration `20261201150000_audit_log_fields`): `organizationId`, `actor` (login snapshot), `userId` (nullable, no FK so rows outlive the user), `action`, `entity`, `entityId`, `ip`, `details` JSON, `createdAt`. Append-only; always written and read through `forOrganization`.
- Changes: a root `onResponse` hook (so a journal failure can never affect the already sent response) writes one row for every `POST/PUT/PATCH/DELETE` on `/api/*` (except `/api/auth/*`) that finished with status < 400 and has an authenticated user. Decision: 4xx/5xx and unauthenticated requests are NOT recorded (nothing changed; auth failures are covered by auth events). Defaults: `action` = create/update/delete from the method, `entity` = first path segment after `/api`, `entityId` = `params.id`, `details` = `{ method, route (pattern), status }`. The request body is never stored. A handler can enrich via `req.audit = { entity, action, entityId, details }` (details are redacted).
- Auth events: `login_success` -> `login`, `logout`, `login_failed`, `login_locked` (entity `session`). `login` in failed/locked rows is cut to 64 chars. `login_locked` is written once per account per lock window (in-memory map, cap 10 000); a brute force cannot inflate the journal. Decision: sign-in failures for an unknown login have no organization, so they are NOT stored in the DB (organizationId is required, tenant isolation), only a pino `warn` with the IP and without the login text.
- Redaction: keys matching `password|token|secret|authorization|cookie|key` (case-insensitive, any depth) become `[redacted]` on write and again on read.
- Failure handling: write errors are logged (`audit write failed`) and swallowed.
- Read: `GET /api/audit` (admin only), `limit` 1..100 (default 50), `cursor` (id of the last item, from `nextCursor`), filters `userId`, `action`, `from`, `to`; newest first; returns `{ items, nextCursor }` without `organizationId`. IP is included because only admins can call it. Retention (1 year) cleanup is a later cron task.
- Rules (1.5 review fixes): redaction/limits live in `audit/redact.ts` (`SECRET_KEY` matches password/pass/pwd/secret/token/authorization/cookie/credential/bearer/session/pairCode/pin/apiKey/queueKey..., no bare `key`/`code`; strings cut at 200 chars; serialized `details` capped at ~2 KB, else replaced by `{ truncated: '[truncated]', preview }`). In `req.audit.details` put only trusted, short facts, never request bodies or free text from users. `entity` is derived by `entityFromRoute` (first path segment after `/api`); for nested resources whose id param is not `id` (`/floors/:floorId/...`) the handler must set `req.audit.entityId`. The read route is registered with `registerAuditRoutes` after `registerAuth`. `cursor` must be a row of the caller's organization, otherwise 400. `AuditLog` is append-only: `update/updateMany/delete/deleteMany/upsert` throw through the scoped client; retention cleanup must use the plain client explicitly.
- Known limits: 401/403 rejections are deliberately not journaled (deferred decision). The write happens after the response and is not transactional with the change: a process crash can lose a row. Changes without a session (e.g. a future `/api/screens/pair` from the player) are not journaled automatically and need an explicit `audit.write`.

## Doctors API (task 2.2)

- Code: `apps/server/src/doctors/routes.ts`, `floors/routes.ts`; schemas in `packages/shared/src/schemas/{doctor,floor}.ts` (`doctorSchema`, `doctorCreateSchema`, `doctorPatchSchema`, `doctorListQuerySchema`, `doctorReorderSchema`). All access goes through `tenantDb(req, db)`.
- `GET /api/doctors` (any role): `floorId`, `q`; order `sortOrder, id`; no pagination (tens to hundreds per organization). `q` matches spec/name/cabinet in memory with `toLocaleLowerCase('uk')`, so Cyrillic case folding does not depend on the database collation. Response: `{ items }` without `translations` and `organizationId`; `Cache-Control: no-store`.
- `POST`, `PATCH /:id`, `DELETE /:id`, `POST /reorder`: admin/editor only (viewer 403). Bodies are `.strict()`: `translations`, `sortOrder`, `organizationId` are rejected, so a PATCH can never overwrite translations (they get their own endpoint with the languages task). Hours are 5 strings, normalised to `HH:MM–HH:MM` (en dash, start < end) or `""` = no appointments.
- Cross-tenant rules: a `floorId` in a body must belong to the caller's organization (`400 floor_not_found`); an id of another organization is `404` (never 403, no existence oracle), also inside `reorder`.
- Order is per floor: a new doctor (or one moved to another floor via PATCH) goes to the end of that floor (`max(sortOrder)+1`). `reorder` takes `{ floorId, ids }` with the complete list of that floor, runs in one transaction and renumbers `0..n-1`; unknown/foreign id -> 404, id from another floor -> 400, incomplete list -> 409 `reorder_conflict` (the list changed, reload). The admin offers up/down only when one floor is selected and no search is active.
- Audit: handlers set `req.audit = { entity: 'doctor', entityId, details }`; `details` has only field names (`fields`), floor id or counts, never names, notes or hours. Reorder is journaled with `action: 'reorder'`.
- Limits and text safety (2.2 review): `DOCTOR_LIMITS` in `packages/shared` is the single source for the schema and the admin `maxLength`; `spec/name/note/cabinet` reject control characters (`\p{Cc}`) and control (`\p{Cc}`), format (`\p{Cf}`: bidi marks/overrides/isolates, zero-width, BOM, soft hyphen) and line/paragraph separators (`\p{Zl}`, `\p{Zp}`); at most 2000 doctors per organization (`409 doctor_limit`, checked inside the create transaction). Known concurrency limit: `max(sortOrder)+1` is not serialized, so two simultaneous creates/floor moves may share a `sortOrder`; the list order stays deterministic because it falls back to `id`. The 2000-doctor limit is likewise soft: it is counted inside the create transaction without Serializable, so simultaneous POSTs can slightly exceed it. Reorder runs in one transaction with a 15 s timeout.
- `GET /api/floors`: see "Floors API (task 2.4)".

## Excel import (task 2.3, ADR 0004)

- The browser parses the file (lazy chunks `readSheet`/`writeSheet` with `read-excel-file@9.3.20`/`write-excel-file@4.1.1`, `universal` entries, no Web Workers: `fflate` is aliased to a synchronous shim, ADR 0004 section 1) into `ImportRow[]`; the server receives JSON only and re-validates every row with the same shared rules (`validateImportRow`). Pure logic (cleaning, row building, export matrix, TSV) is in `packages/shared/src/excel/` without any Excel library.
- `POST /api/doctors/import/preview` (writes nothing) and `POST /api/doctors/import` (commit): roles admin/editor, own body limit 2 MiB (global stays 1 MiB), 10 requests/min per user (in-process counter after authentication), 2000 rows, cell <= 1000 characters, result <= 2000 doctors per organization (`doctor_limit`).
- Plan (`import-service.ts`, no Fastify): match by normalised name + specialty, then by name alone when unambiguous; update only spec/name/cabinet/hours/note, `floorId` when the file states a floor number (moved doctor goes to the end of that floor), `isOff` only to `true` (marker `немає прийому`); `id`, `translations`, `sortOrder` are never touched. New doctors: file order after the floor's last `sortOrder`, floor 1 (or the lowest) when unstated. Floors are referenced by number and never created (`floor_unknown`); no floors -> 409 `no_floors`. Any error row blocks the commit (`import_has_errors`); `deleteMissing` (default off) deletes unmatched doctors.
- Commit runs one Serializable transaction (30 s), recomputes the plan inside it and compares the preview token (SHA-256 of doctor `id:updatedAt` and floor `id:number`): mismatch or `P2034` -> 409 `import_stale`. `createMany` through the tenant extension fills `organizationId` (covered by a test).
- Audit: `entity: 'doctor-import'`, actions `import-preview` / `import`, counters only (never names, notes or cabinets).
- Export is built in the admin from `GET /api/doctors` + `GET /api/floors` (all doctors, ignoring table filters): `.xlsx` with string-typed cells only (no formulas), TSV for the clipboard with a leading `'` for cells starting with `= + - @ TAB CR`.
- `npm run check:bundles` (after `npm run build`) fails if the Excel libraries appear in `apps/player/dist`.
- Concurrent-write conflicts (`apps/server/src/tx-errors.ts`): with the pg driver adapter a Postgres 40001/40P01 is a `DriverAdapterError` (no `.code`; `cause.originalCode`), not P2034. Any such conflict, P2034 or a P2028 "Transaction already closed" maps to 409 (`import_stale` on import commit, `write_conflict` globally, logged as a `warn` with the route URL). Prisma P2028 is ambiguous and is told apart by `message` (checked against Prisma 7 + adapter-pg; `meta` is empty for two of the three): "Unable to start a transaction in the given time" (`maxWait`, pool overload) and "...expired transaction. The timeout for this transaction was N ms" (`timeout`) are overload, like P2024 (pool timeout): 503 `busy` + `Retry-After`, logged as `error`. No automatic retry (ADR 0004).

### Known limitations (task 2.3)

- `POST /api/doctors/reorder` runs on READ COMMITTED and compares the list with a snapshot taken before the row locks. Parallel reorders of arbitrary lists of one floor can therefore interleave and leave a mixed order. The order is always deterministic (falls back to `id`) and nothing is duplicated or lost; the admin reloads the list after each action.

## Floors API (task 2.4)

- Code: `apps/server/src/floors/routes.ts`; schemas and limits in `packages/shared/src/schemas/floor.ts` (`floorSchema`, `floorCreateSchema`, `floorPatchSchema`, `FLOOR_LIMITS`); admin `apps/admin/src/features/floors/`.
- `GET /api/floors` (any role): `{ items: [{ id, number, name, shelter, doctors, screens }] }` sorted by number; `doctors`/`screens` are the references that block deletion (relation `_count`). `POST /api/floors`, `PATCH /api/floors/:id`, `DELETE /api/floors/:id`: admin/editor only (viewer 403, no session 401), CSRF/Origin like every write, a floor of another organization is `404`. The responses of POST/PATCH have the same shape as a list item.
- Fields: `number` (integer, `FLOOR_LIMITS.floorMin..floorMax` = -99..999 (the Excel import uses the same range), unique per organization), `name` (<= 80, single line), `shelter` (<= 500 characters, <= 6 lines; this text is shown on the air-raid screen). Text is trimmed and rejected when it holds control/format/bidi/line-separator characters (`UNSAFE_TEXT_RE`); `shelter` is the only field that may contain line feeds (CRLF -> LF). Bodies are `.strict()`: `translations`, `organizationId`, `id` are rejected; a PATCH never touches `translations` (4.3).
- Unique number: `409 floor_number_taken` (POST and PATCH). Limit of 100 floors per organization: `409 floor_limit` (counted inside the create transaction on READ COMMITTED, so simultaneous POSTs may slightly exceed it, like the doctor limit).
- Delete: counts doctors and screens of the floor in a transaction; any reference -> `409 floor_in_use` with `details: { doctors, screens }`, nothing is detached or cascaded; an empty floor -> 204. Changed in 2.4 (migration `20261201180000_floor_fk_restrict`): `Doctor.floorId` and `Screen.floorId` are `ON DELETE RESTRICT` instead of `SET NULL`, so a doctor/screen added between the check and the delete makes the DELETE fail with a foreign-key violation (mapped to `floor_in_use` again) rather than being silently detached. Symmetric: a doctor created on a floor deleted a moment earlier gets `400 floor_not_found`, an import that loses a floor like that gets `409 import_stale`.
- Floor number change with doctors is allowed (doctors reference the floor by id); the Excel import resolves floors by the current number at planning time and the preview token includes `id:number` of every floor, so a rename between preview and commit gives `import_stale`.
- Constraint errors: with the pg driver adapter (Prisma 7) a unique/FK violation is a `DriverAdapterError` with `cause.originalCode` `23505`/`23503`, not P2002/P2003. `isUniqueViolation` / `isForeignKeyViolation` in `tx-errors.ts` recognise both shapes (verified by a real race in `floors.test.ts`: 5 parallel POSTs of one number -> one 201 and four 409, no 500; the old `code === 'P2003'` check in `doctors/routes.ts` never fired and was replaced).
- Audit: `entity: 'floor'`, `entityId`, `details` = `{ number }` on create, `{ fields }` (names of the fields that really changed) on update, nothing on delete. The name and the shelter text are never journaled; a changed shelter adds `shelterHash: { from, to }` (first 16 hex chars of sha256) and `shelterLen: { from, to }`, computed against the value read in the same transaction (a shelter sent with its current value is not listed). A DELETE or PATCH that lost a race to a concurrent DELETE gets `404` and writes no audit row (`deleteMany`/`updateMany` return `count 0`).
- Consumers of `shelter` (alert screen 6.4, Android WebView, future export): the value is LF-separated text of up to 6 lines. Keep the line breaks (`white-space: pre-line` or `split('\n')`), never insert it as HTML, wrap a long unbroken line (`overflow-wrap: anywhere`) and show a fallback text when it is empty.
- Admin: the Schedule tab reloads `GET /api/floors` every time it is opened (tabs are lazy and unmount on navigation), so new/renamed floors appear without a page reload.
