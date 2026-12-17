# ADR 0021: access modes of the cabinet and the daily status job

Date: 2026-12-09. Status: accepted. Builds on ADR 0017 and 0019; requirements ДП-3, ДП-4, ДП-5, СА-3.

## Modes

| Status | Cabinet | Banner | Boards | Alerts |
| --- | --- | --- | --- | --- |
| none (no access record) | as before (ADR 0017) | none | as before | yes |
| trial, active | full | trial: days left | schedule | yes |
| past_due | full | grace period, date of suspension | schedule | yes |
| suspended | view only | "view only" | last schedule (unchanged) | yes (real alerts) |
| closed | view only (reading and export) | "closed, data kept 90 days" | "Доступ завершено" (see the closed screen) | OFF |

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
session and never pass the hook.
`access-mode.test.ts` drives every unsafe guarded route of the route table through every status.

`GET /api/access` (any signed-in user) answers `{ status, endsAt, readOnly, suspendsAt, options }` and nothing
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
  table test). Real alerts in suspended are shown; in closed they are not (see above).
- DECIDED (R1.3, 2026-12-12): after a closed row, a new access that has not started yet
  (`not_started`) is VIEW-ONLY like a suspended one: the same write hook answers 403
  `access_not_started`, and `GET /api/access` adds `startsAt` (only in this case) so the cabinet shows
  "Доступ почнеться DD.MM". Only a RETURNING client (a closed row of the product exists,
  `entitlements.returning`) is locked: the first access of a new client that starts later leaves the
  cabinet working, so it can be set up before the start. The alerts and the schedule of the boards
  keep working (only `closed` turns the alerts off).
- Support contact (R1.2): `PLATFORM_SUPPORT_EMAIL` / `PLATFORM_SUPPORT_PHONE` (optional, not secrets).
  `GET /api/access` returns `support` and the player state carries `support` for a closed client; the
  texts fall back to "адміністратор платформи" when nothing is configured.
- The exempt list is explicit (`POST /api/auth/logout`, `POST /api/auth/impersonation/end`,
  `POST /api/account/password`), not a prefix; a test requires every guarded unsafe `/api/auth/*`
  route to be on it.
- One schedule object (`graceDays`, `autoCloseAfterDays`) from `accessStatus` options feeds both the
  job and `GET /api/access`.

## Alerts by status (ДП-5, decision of the owner 2026-12-09)

Only `closed` turns the alerts off. The alerts service stays blind to the access (one shared poll for
all clinics; a source-scan test keeps `alerts/**` free of entitlements). The filter is on the way out:
`screens/alert-gate.ts` wraps the `AlertReader` of the player state and answers `NO_ALERT` for a closed
access (status read from the 60 s entitlement cache, no extra query). The state cache is keyed by
version, so every status change bumps it: the platform routes (grant, status, extend) call
`changes.touch(id)` and the daily job passes `onChanged` that does the same; boards drop or regain the
alert without a reload. `access-mode.test.ts` pins the contract (only `closed` in the gate, gate wired
in `app.ts`). The test alert (`PUT /api/settings/alerts`, `POST .../alerts/test`) is a cabinet write
and is blocked in suspended/closed; real alerts (poller or a manual service event) show in suspended.
`screens.limits.test.ts` checks the real path, e2e `alerts-by-status.spec.ts` the whole chain.

Closing an access during an active alert removes the block from the boards at once, WITHOUT an
all-clear notice and without a siren (decision of the owner, ДП-5). FAIL-OPEN: if the gate cannot read
the access (error, timeout), it shows the real alert; only an explicit `closed` turns it off (a
rate-limited warning without details is logged, once a minute). `accessChanged()` (platform routes and
the daily job) bumps the state version and calls `queue.reload(org)`, so the board block and the
polling follow a change at once; the poller's 30 s refresh is the fallback. The queue poller is
fail-open too: if the option cannot be read, polling goes on as before.

## Options (ДП-7)

`Entitlement.options` names the switched-on options. `entitlements.options(org, product)` returns them
whatever the status (a suspended access keeps its options; a closed one has none; no access record
returns null = nothing restricted). `access-mode-options.ts` registers ONE `preParsing` hook after the
read-only hook: a route under a prefix of `OPTION_PREFIXES` (today `/api/settings/queue`) answers 403
`option_disabled` when the option is off, for every method and before the body is read. A new queue
route is covered by the prefix. The queue poller gets an `allowed(org)` callback (same rule) and
neither polls nor shows the block for a clinic without the option. `GET /api/access` also returns
`options: string[]` (names only). The cabinet hides the «Черга» tab and shows «Опцію вимкнено» at its
address (an unknown access keeps the tab; the server decides). Not enforced yet, no server API exists:
`widget` (СФ-5), `api` (public API), `branding` (listed in `OPTIONS_NOT_ENFORCED`, pinned by a test).

## Not done / follow-ups

Mails 14/7/1 days before the end and on a status change (ДП-9) need the mailer (P1.17). The
frozen-schedule marker for suspended is part of P1.16 (the closed screen is done, see below).

## The closed screen (2026-12-09, ДП-4, ДП-5)

Board: the player state gets `closed: true` (shared `playerStateSchema`, only ever the literal `true`;
absent = open). `alert-gate.ts` exposes `accessClosed(org)` next to `playerAlert(org)`: one cached access
read, same fail-open (an unreadable access is NOT closed). `buildPlayerStateBody` sends no doctors and no
queue block for a closed client, so the board gets nothing to show but the notice (no schedule data on
the wire). Status changes bump the state version, so a board follows within seconds. The player shows
`ClosedScreen` (static Ukrainian and English, neutral text, role main, white on the theme header colour)
with priority over everything, and passes no alert to the siren and the alert view when `closed`: after
the alert is switched off by closing, the 60 s "all clear" screen is never shown (the open risk of
ДП-5 is closed). The state of a board is stored in the offline cache like any other.

Cabinet: a closed access shows a large notice in the access region (title, end date, view and export
only, 90 days, what the boards show) instead of the thin bar; the cabinet itself stays as it was
(view-only, export open, sign-out and password change work). There is no source of a support contact in
the platform configuration, so the text sends the client to "the administrator of the platform".
Suspended: the banner is unchanged. Open: a returning client gets a new access (see above).

Fail-open and the state cache: if the access cannot be read for a moment, the state is built as OPEN
(with the schedule) and that state is cached per version, so a closed client can look open for up to the
cache lifetime (10 minutes) or until the next change bumps the version. Accepted: a missed siren costs
more than a short delay of the closed notice.

## Addendum: the product and branch switcher (P1.16, КК-3)

`GET /api/switcher` (any signed-in role, also in a suspended or closed cabinet, which stays view-only
by the one read-only hook) lists the products with an open access (trial, active, past due,
suspended; closed ones are history) and the branches of the own organization only, narrowed by
`Entitlement.branchIds` of the selected product (empty = all). An organization without any access
record sees the clinic product, as before. The browser keeps its choice in `localStorage` per user as
a hint (`?product=&branch=`); the server answers with the choice it accepts, so a stale, foreign or
hand-edited value falls back and never reaches data. The switcher is hidden when there is nothing to
choose. Accepted limit: for now the choice filters nothing in the cabinet (see `docs/QUESTIONS.md`).

Review round (P1.16): the switcher is on in dev and e2e and OFF in a production build (`VITE_SWITCHER`,
`features/switcher/flag.ts`), because it filters nothing yet and would mislead; the follow-up is
P1.16b. The product select lists only products that have a cabinet (`CABINET_PRODUCTS`, now
`medical`). Records exist but all are closed: `products: []`, `branches: []`, `selected.productCode:
null` (no fallback to the clinic product and no full branch list). The branch list is bounded by
`MAX_BRANCHES` (200) and the answer says `truncated`. The choice lives in `sessionStorage` (per tab,
per user id), so it does not outlive the sign-in; an older answer of a changed choice is aborted and
dropped.

## Addendum: bulk extension and trial (R1.1, 2026-12-12)

`POST /api/platform/entitlements/bulk-extend` takes `includeTrial` (strict boolean, default false). A
closed access is always skipped (`entitlement_closed_final`); a trial is skipped with `trial_skipped`
unless `includeTrial` is true. An included trial STAYS a trial (only `endsAt` moves; making it paid is a
separate status change); `past_due` and `suspended` become `active` as before.

## Update 2026-12-15 (Milestone "Етап 1")

The exempt list is explicit (see "Known limits"), not the whole `/api/auth/` prefix as the first section says; the explicit list wins. `access-mode.ts` is the one hook and stays so (ADR 0035).
