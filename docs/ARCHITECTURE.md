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

- Dev/tests: embedded PostgreSQL 16 (ADR 0002). Prod: Nginx -> systemd Node service -> PostgreSQL 16, daily `pg_dump`, 14-day rotation.
- See ADR 0001 (tooling), 0002 (database).

## Cross-tenant references

The tenant extension scopes queries but does not validate foreign keys in payloads. The `repo/` layer must verify that any referenced `floorId` (doctors, screens, Excel import, tasks 1.4/2.x) belongs to the same organization before writing.

## Server runtime and database notes (task 1.3 hardening)

- `NODE_ENV=production` must be set explicitly (systemd unit / `.env`). Without it the server runs in dev mode: random per-process `SESSION_SECRET` (with a WARN), dev DB fallback, no HSTS. In production `DATABASE_URL` and `SESSION_SECRET` (>= 32 chars) are mandatory, `HOST` defaults to `127.0.0.1` (Nginx proxies), `trustProxy` is `loopback` only.
- One `resolveDatabaseUrl()` (`apps/server/src/database-url.ts`) is shared by `db.ts` and `prisma.config.ts`.
- `docker-compose.yml` has no default DB password: set `POSTGRES_PASSWORD` in the environment/`.env` and use the same user/password in `DATABASE_URL` (`postgresql://medtablo:<password>@127.0.0.1:54329/medtablo`). Local dev without Docker uses `npm run db:start` (embedded Postgres, dev-only password, loopback). Still TODO for deploy (9.3): a separate low-privilege app DB role instead of the container superuser.
- Tenant extension: update/updateMany/upsert.update reject `organizationId`/`organization` in data; `Organization` through a scoped client only sees its own row and cannot be created/deleted/upserted (do that with the plain client in seed/admin tooling).
