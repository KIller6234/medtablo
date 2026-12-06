# ADR 0009: E2E harness

Status: accepted (retroactive, task 3.5)

## Context
The Milestone needs an end-to-end proof (login -> Excel import -> two paired screens -> floor isolation) that never touches the developer's DB or `.env`.

## Decision
- `playwright.config.ts` + `e2e/global-setup.ts` start a temporary stack (`e2e/support/stack.ts`): embedded PostgreSQL 16 (ADR 0002) in a temp dir, API server, admin and player Vite dev servers on free loopback ports; teardown stops processes and deletes the DB. URLs are passed to workers through `E2E_ADMIN_URL`/`E2E_PLAYER_URL`. The dev proxy origin is overridden by `MEDTABLO_API_ORIGIN` (vite configs). One worker, no retries, chromium only; axe-core for accessibility checks.
- Specs drive the UI only; data setup uses the public API/Excel fixture (`e2e/support/schedule-xlsx.ts`), not the database.
- Runs against Vite dev servers, not the production build: it does not prove CSP, Service Worker, Cloudflare headers.

## Alternatives
docker-compose stack (needs Docker on every machine); shared dev DB (flaky, unsafe).

## Consequences
Days 5-6 specs (WS <= 5 s, offline, alert) need a production-like player (`vite build` + preview) because the Service Worker does not run under the dev server: add a second Playwright project then. Time-dependent scenarios (alert 60 s clear) need the injectable clock/mock endpoint, not sleeps.

## Amendment (task 5.3): the `player-prod` project
`playwright.config.ts` has two projects. `chromium` runs everything on the Vite dev servers. `player-prod` runs `*.prod.spec.ts` and `player-sw.spec.ts` against the PRODUCTION build of the player (the worker registers only there): `e2e/support/prod-board.ts` builds it once per run (`vite build` into a temp folder, removed by the global teardown) and serves it from a small static server that proxies `/api` and `/ws` to an API server, as nginx does (it puts the API's own public origin in `Origin`, because the browser sends the board's random port). The proxy can be pointed at nothing (502, refused upgrades) to emulate an outage.

- `realtime.prod.spec.ts`: a cabinet edited in the admin UI is on the board within 5 s of the save, over the socket (a `changed` frame, then exactly one conditional state read answered 200, no polling); a screen disconnected in the admin UI returns to a new pairing code and drops its saved copy.
- `offline.prod.spec.ts`: `context.setOffline`, the "Офлайн з HH:MM" badge after the 2-minute threshold (page clock `fastForward`, not waiting), cold start offline from the worker + IndexedDB, sync of a change made meanwhile; saved copy older than 24 h not shown, another token's copy not shown, worker update while online.
- `restart.prod.spec.ts`: the spec starts its OWN API process on the stack's database and stops/kills/starts it (graceful and SIGKILL) while a board is open.
- `nightly.prod.spec.ts`: the nightly reload (mocked API, page clock set to 02:50 Kyiv) does not fire during an alert and fires after it.

Run: `LD_LIBRARY_PATH=<chromium libs> npx playwright test --project=player-prod` (about 2.5 min), or one file: `npx playwright test --project=player-prod e2e/offline.prod.spec.ts`. `npm run test:e2e` runs both projects. Rules: no fixed sleeps (`expect.poll`, `waitForResponse`), admin sign-in through `loginGate()`, data through the hooked admin API (`e2e/support/admin-api.ts`; writes straight into the DB do not invalidate the server's state cache).
