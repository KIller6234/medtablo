# ADR 0039: the air-raid alert state is kept in the database

Date: 2026-12-17. Status: accepted. Task: R2.2 (owner's decision 2026-12-11, `docs/QUESTIONS.md` item 33).
Builds on ADR 0013 and 0015 (the one poller, the per-organization state in memory), ADR 0021 (access `closed` turns the alerts
off on the way out). Number 0029 is reserved for the iframe ADR (R3.1).

## Problem

The state of every alert lived only in the memory of the server process. A restart (an update, a crash) during an alert forgot
it: until the first successful poll (seconds, minutes after a 429 or a provider outage) a board that asked for its state got
"no alert", i.e. the schedule instead of the warning, and an alert that ended while the server was down never produced "ВІДБІЙ".

## Decisions

1. **One row per provider REGION, not per clinic.** Table `AlertState` (`regionId` primary key: the provider id of an oblast, a
   district or a community; `status` R / Y / P; `startedAt`; `startedSource` `provider` | `detected`; `lastConfirmedAt`;
   `updatedAt`). There is no `organizationId`.
   Why not per organization: the poller serves ALL clinics from one answer (ADR 0015), the clinics of one oblast would store the
   same row N times, and what differs between them (selected district, `partialAsYellow`) is a setting, not state. After a restart
   each clinic's level is computed from the stored statuses by the same `computeLevel` the live answer uses (a district below an
   alerted oblast shares its alert; an unknown district falls back to the oblast), so a setting changed during the downtime is
   honoured. A row exists only while the region is in alert; "no row" = no alert, so a quiet country writes nothing at all.
   Only regions that some clinic watches (its oblast, its selected district or community) are stored.
2. **Platform-only table.** No organization id means nothing can be scoped, so `AlertState` is in `PLATFORM_ONLY_MODELS`
   (refused by the tenant client), in `REALTIME_IGNORED_MODELS` and has no relations. Only `alerts/state-store.ts` touches it, with
   the plain client, like `alerts/unscoped.ts`. Nothing of it reaches a client: a restored alert reaches the boards through the
   same `PlayerAlert` block as a live one (no organization id, no region ids).
3. **What is stored is the REAL alert only.** The test mode of 6.6 lives in the entry's `test` field and is never written; a real
   alert hidden beneath a test is stored like any other. The access status (ADR 0021) is not stored either: the gate in
   `screens/alert-gate.ts` filters on the way out, so a `closed` clinic shows no alert after a restore exactly as before it.
4. **When it is written** (`alerts/state-keeper.ts`, pure logic, tested with a fake clock and an in-memory store):
   a start, a change of status or of the start time and an end are written at once; the same unchanged state is a confirmation
   (`lastConfirmedAt`) written at most every 120 s (not every 30 s poll); on shutdown the last confirmation is written. A row ends
   after two quiet polls in a row (the rule the alerts themselves follow); a restored row after the first one. One writer at a
   time; a failure is retried with the next poll.
5. **Restore, before the first poll.** `start()` reads the rows (never throws), then creates the entries. A row confirmed within
   30 minutes of the start is restored; the entry gets its level, source `api`, `since`, and the key of its settings DIRECTLY: no
   journal row, no announcement (it is the same alert, not a new one). Nothing is restored without a provider key: nothing could
   confirm it.
6. **Trust window: 30 minutes.** A restored alert is shown without a confirmation for at most 30 minutes after the start (a timer
   closes the window even when polling is stalled); then it ends with the journal reason `stale`. It is also shown only if its last
   confirmation was at most 30 minutes before the start, so the longest an alert nobody confirmed can stay is 30 minutes of
   downtime plus 30 minutes of running: a longer outage means a stored alert is too old to be believed. While the window is
   open the map says "no data" (`data:false`), the warning stays.
7. **The first poll decides.** If it still has the alert, nothing is announced, no second journal start. If it has none, the alert
   ends AT ONCE (the usual second quiet poll is not awaited): "ВІДБІЙ" for 60 s counted from that poll (`clearedAt` = the poll
   time, not the time the alert really ended, which nobody knows). If the level differs, one `alert_change`. A stored alert too old
   to show is closed in the journal once (`alert_end`, `reason: stale`) without any board effect (no false "ВІДБІЙ" after a long
   outage) and its row is deleted.
   An alert dropped for lack of confirmation (the window closed, or the 2-hour hold) ends QUIETLY: reason `stale`, no `clearedAt`,
   so no "ВІДБІЙ" screen for something nobody refuted. A first answer that was only partly read (`skipped > 0`) is not taken as
   "no alert": the restored alert waits for the next clean poll (a fully empty `[]` cannot be told from the truth; accepted).
   The window is closed by its own timer (`restored = null`), not by comparing with the system clock, which may jump back.
8. **The start time** (`since`, "Оголошено о HH:MM") is the provider's own time (the earliest `createdAt` of the alert's levels,
   else its `lastUpdate`; `Derived.startOf` takes the earliest among the alerts that make the status of the region), cut to "not
   later than now". Without a provider time it is the first detection, kept in `startedAt` so a restart never replaces it with the
   time of the restart. This replaces "first seen by the server" of the earlier behaviour (QUESTIONS item 30) for live alerts too.
9. **The database is not required.** A failing store is logged (a warning at most every 5 minutes, only the error class, never its
   text, which can carry a connection string) and retried; the poller, the boards and the journal work from memory. A database
   that was down at the start restores nothing; the stale rows are cleaned when it is back.
10. **Tests do not share rows.** Persistence is off by default in `createAlertsService` and in `registerAlerts` under
    `NODE_ENV=test`, because every test of the server shares one database; the tests of this feature switch it on.

11. **Review fixes (2026-12-17).** A stored start time is cut to "now" (clock set back); the provider's start time only moves
    back (a later one is never written); a provider time without a zone is refused; nothing is observed before the clinics' settings
    are known (an empty list would erase every row); `health().stateStorageFailing` is a flag, never an error text, and is not part
    of a clinic's status (showing it in the monitoring is a follow-up, `docs/QUESTIONS.md`). Pure helpers live in `alerts/restore.ts`.

## Migration

`20261217100000_alert_state`: one new table with `CHECK`s on region id, status and source and one index on `lastConfirmedAt`.
Additive, no data read or changed, safe to rehearse in a single transaction (`UPGRADE_PLATFORM.md`, step 5). Old code ignores the
table, so rolling the application back is safe.

## Known limits

- A restart between the first and the second quiet poll of an alert loses nothing: the row is still stored (rows go after TWO
  quiet polls), so the alert is restored and ends at the first poll after the restart.
- An alert that began during the downtime is seen at the first poll (a few seconds after the start, or later after a 429); the
  boards show the schedule until then. The start time shown is the provider's.
- Changing the region settings of a clinic during the 30-minute window before the first poll drops its restored alert (the same
  rule as for any held alert); the first poll brings it back if it is still on.
- One process only (QUESTIONS item 34-36): two processes would each poll and each write the same rows.
