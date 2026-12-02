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
