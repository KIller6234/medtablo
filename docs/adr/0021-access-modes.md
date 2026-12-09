# ADR 0021: access modes of the cabinet and the daily status job

Date: 2026-12-09. Status: accepted. Builds on ADR 0017 and 0019; requirements ДП-3, ДП-4, ДП-5, СА-3.

## Modes

| Status | Cabinet | Banner | Boards | Alerts |
| --- | --- | --- | --- | --- |
| none (no access record) | as before (ADR 0017) | none | as before | yes |
| trial, active | full | trial: days left | schedule | yes |
| past_due | full | grace period, date of suspension | schedule | yes |
| suspended | view only | "view only" | last schedule (unchanged) | yes |
| closed | view only (reading and export) | "closed, data kept 90 days" | unchanged for now (P1.16 later) | not changed here |

Closed is FINAL (decision of the owner, 2026-12-09): no manual status change or extension reopens it
(409 `entitlement_closed_final`, «створіть новий доступ»). A returning client gets a NEW `Entitlement`
row (the partial unique index "Entitlement_open_key" allows it); the closed row stays as history.
Only `past_due` and `suspended` can be reopened.

## One hook, closed by default

`apps/server/src/access-mode.ts` registers ONE `preParsing` hook. It runs after the route's own
`guard()` (so the session is known) and before the body is read. For a signed-in client request with an
unsafe method (POST, PUT, PATCH, DELETE) it calls `entitlements.check(org, 'medical', 'write')`; the
reasons `suspended` and `closed` become 403 `access_suspended` / `access_closed`. Nothing else reads
the status. A new route is therefore closed by default; to stay open it must be added to
`READ_ONLY_EXEMPT` (today only `POST /api/account/password`; the whole `/api/auth/` prefix is exempt:
sign-in, sign-out, ending a support session). Safe methods are never refused, so every read and export
works. A support session is view-only too. Screens, the player and the WebSocket have no cabinet
session and never pass the hook; alerts do not import the entitlements at all (source-scan test).
`access-mode.test.ts` drives every unsafe guarded route of the route table through every status.

`GET /api/access` (any signed-in user) answers `{ status, endsAt, readOnly, suspendsAt }` and nothing
else (no prices, limits, notes). `suspendsAt` is when a lapsing access becomes suspended.
`auth/me` is untouched on purpose.

## Daily status job (`jobs/access-status.ts`)

Rules (`platform/status/transitions.ts`, pure, Kyiv days):
- trial | active -> past_due right after the last day (`endsAt` is the last instant of a Kyiv day);
- past_due -> suspended after `graceDays` (default 7) full Kyiv days; a job that was down for weeks
  jumps straight to the right status in one journal row;
- suspended -> closed only when `autoCloseAfterDays` is configured (default: off). SPEC lists closed
  among the automatic steps, but ARCHITECTURE and the `product-access` skill make it manual and the
  retention is 90 days; the conservative default is manual. Open question in QUESTIONS.md.

Safety: each move is an `updateMany` conditioned on the status and `endsAt` that were read, in one
transaction with its journal row (`actorType system`, `entitlement.status_auto`, before/after,
reason). A second process, a repeated run or a manual change in between makes it a no-op (counted as
`skipped`); no advisory lock is needed. Rows are read in pages (200) and at most 1000 are moved per run
(`more` -> next run in a minute). The entitlement cache is dropped after each commit. Schedule: a run
a minute after the start and then daily at 00:05 Europe/Kyiv (`createLoop`, one chain, unref'ed
timer); off in `NODE_ENV=test` (`accessStatus.autoStart`). `runAccessStatusJob()` is the function to
call from a test or a script (`organizationIds` limits it to some clients).

## Superadmin

`GET /api/platform/clients/:id/access-schedule` (owner, manager): per access the next automatic step
(`next`) and the last change made by the system (`last`); the card shows both under the status badge.
A closed row has no actions and says "видайте новий".

A manual status change back to a status the job would undo at once (the end date is past: e.g.
`active` on an expired access) is refused with 409 `end_in_past` («спочатку продовжте строк»); the
status dialog explains it. Going to `suspended` or `closed`, or to `past_due` inside the grace period,
is allowed.

## Monitoring

The job records `lastRunAt` and `lastSuccessAt` in memory (per process, no database); `GET /api/health`
adds `accessStatusJob { enabled, lastRunAt, lastSuccessAt, stale }`. `stale` = enabled and no success
for 26 hours (counted from the process start when it never ran). A run with a failed row is not a
success.

## Known limits (decided or open)

- Cache invalidation (`invalidateEntitlements`) reaches only the process that made the change; the
  deployment is one process and the TTL is 60 s, so another process would lag by at most a minute.
- The alert test endpoints (`PUT /api/settings/alerts`, `POST /api/settings/alerts/test`) are unsafe
  client routes, so they are blocked in suspended/closed like any other write (covered by the route
  table test). Showing real alerts on the boards is not affected.
- Open question (QUESTIONS.md): after a closed row, a new access that has not started yet (`not_started`)
  leaves the cabinet fully working, because only `suspended` and `closed` make it view-only. This is
  the current behaviour and is pinned by a test; the owner decides whether the gap should be read-only.
- The exempt list is explicit (`POST /api/auth/logout`, `POST /api/auth/impersonation/end`,
  `POST /api/account/password`), not a prefix; a test requires every guarded unsafe `/api/auth/*`
  route to be on it.
- One schedule object (`graceDays`, `autoCloseAfterDays`) from `accessStatus` options feeds both the
  job and `GET /api/access`.

## Not done / follow-ups

Mails 14/7/1 days before the end and on a status change (ДП-9) need the mailer (P1.17). The player
screen «Доступ завершено» for closed and the frozen-schedule marker for suspended are part of P1.16.
