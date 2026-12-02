# ADR 0006: Player session, board and bundle budget

Status: accepted (retroactive, tasks 3.1-3.2; reviewed at Milestone day 3)

## Context
`apps/player` must run in a desktop browser and in the Android WebView, start fast on a Mi Box S, survive network loss and (days 4-6) gain languages, WebSocket, Service Worker + IndexedDB and the alert screen.

## Decision
- State machine in `session/session.ts` (framework-free, injected `api`, `store`, `now`): `loading -> pairing -> board`. Token (`st_...`) lives in `localStorage` (`TokenStore`, in-memory fallback). It is cleared ONLY by `401 invalid_screen_token` or pair status `unknown`, never by network errors, 429 or 5xx. Each async step checks a generation counter, so `stop()`/restart cancels in-flight work. 429 on heartbeat triggers `GET /api/player/pair/status` (ADR 0005 amendment 14).
- Data contract is `playerStateSchema` in `packages/shared` (explicit allow-list: no ids of other floors/screens, no `organizationId`). Server builds it in `screens/player-state.ts` through `forOrganization`; player validates responses with the same schema. Floor filtering (3.2) is done on the SERVER (`where floorId`), never in the player.
- Board (`board/`): pure paging/day logic in `schedule.ts`/`usePage.ts`; presentation separate.
- Bundle budget: player first load <= 100 KB gzip JS (now 239 KB raw / ~74 KB gzip: React + zod). `scripts/check-player-bundle.mjs` forbids Excel libs; a size budget check is added with 5.2. Zod runs with `jitless` (strict CSP, no `new Function`). Player imports only `@medtablo/shared` root (it is `sideEffects:false`; keep Excel code out of anything the player reaches).

## Alternatives
Filtering by floor in the player (leaks other floors, rejected); IndexedDB token store (async, no gain); dropping zod in the player (revisit only if the budget is exceeded).

## Consequences
Days 4-6 extend `PlayerState` additively (`languages`, `translations` per doctor/floor, `alert`, `queue`) and add `session` inputs (WS event, cached state) without changing the state machine's token rules. Offline cache (5.2) wraps `api.state()`, it does not replace the session.
