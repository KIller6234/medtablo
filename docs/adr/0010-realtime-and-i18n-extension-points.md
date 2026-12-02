# ADR 0010: Extension points for days 4-6 (languages, WebSocket, alerts)

Status: proposed (architecture check, Milestone day 3)

## Context
Days 4-6 add languages, `/ws`, Service Worker/IndexedDB and alerts. This fixes where they plug in so the current structure is not reworked.

## Decision
- `PlayerState` grows additively and stays ONE JSON (<= 50 KB gzip): `languages: [{code, strings}]`, `langRotation`, per-entity `translations` (doctor, floor incl. shelter), `alert: {level, test, region, since} | null`, `queue`. Every addition is a field in `packages/shared/src/schemas/player-state.ts`; the server builds them in `screens/player-state.ts` (split by section when it grows). Missing translation -> `uk` fallback is applied in the player from shared helpers.
- Alert state is global per process, but delivered per organization: the poller (`jobs/`, no Fastify) keeps `Map<regionKey, AlertSnapshot>`; `buildPlayerState` reads the snapshot for the organization's `Settings.alerts` (test mode is per-organization state in memory + `AuditLog`). The poller failing yields `alert: null` + "no data"; it can never make `/api/player/state` fail.
- WebSocket: `GET /ws/player?token=` is wrong (token in URL is logged); use first-message auth or `Sec-WebSocket-Protocol` bearer. A registry `Map<organizationId, Set<socket+screenId>>` in `apps/server/src/realtime/`; message `{type:"changed", scope}` only (no data). Hooks: a single `publish(orgId, scope)` called from route handlers via the audit/`onResponse` path or services (doctors, floors, languages, appearance, screens, alert changes); `closeScreen(screenId)` on `DELETE /api/screens/:id` (5.1). Ping <= 30 s. Player falls back to polling every 30 s. `app.ts` already has the registration slot.
- Locales: files `locales/<code>/*.json` in `packages/shared` (defaults `uk`, `en`), DB `Language.strings` overrides; import/export is a server service, not in the player bundle.
- Service Worker caches only static assets and the shell; state is cached by the player in IndexedDB (not by the SW), so `/api/*` stays uncacheable (ADR 0008).

## Consequences
No structural change is needed; the risks are the player bundle budget (ADR 0006) and the WS auth choice.
