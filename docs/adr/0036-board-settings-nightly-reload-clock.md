# ADR 0036: board settings in `Settings.langRotation`, the nightly reload and the server clock offset

Date: 2026-12-15. Status: accepted (R1.7, R1.8b, in the code). Extends ADR 0012 (daily reload, update strategy) and ADR 0026 (ticker storage).

## Decisions

1. **One JSON column as a bag of board settings.** `Settings.langRotation` holds `{ langs, seconds }` and, as optional keys, `ticker` (ADR 0026),
   `boardView { rowsPerPage 3..15, pageSeconds 5..60 }` ("Вигляд") and `nightReload` (only `false` is stored, absent = on). Every writer
   (`settings/board-view.ts`, `night-reload.ts`, `ticker-routes.ts`, rotation) reads and rewrites the whole object keeping foreign keys, in a
   SERIALIZABLE transaction with conflict retry, and writes nothing when the value is unchanged. In the player state the keys are optional with
   `.catch(undefined)`: an old or malformed value never breaks the schedule. The name of the column is historical; renaming it is not worth a
   migration. If a fourth setting or a per-product setting appears, move the bag to a `Settings.board` JSON column in one migration (the API keeps its paths).
2. **Nightly reload.** Every board reloads once between 03:00 and 05:00 Kyiv time (random moment, jitter), never during an alert or the clear
   screen, at most once per 20 h (`localStorage`), retried every 10 min until 07:00 when not quiet or offline, then waits for the next night. The admin
   can switch it off (`nightReload: false`); a clinic that wants it off accepts that a leaking weak box is not freed.
3. **Server clock offset.** The player state carries `serverTime` (spliced into the cached body, ADR 0012). The session stores
   `serverTime - Date.now()` in `serverClock.ts` on every fresh answer; offline the last offset is kept and the clock runs on the device clock.
   `serverNow()` drives the night window, the quiet-moment check and the siren, so a wrong TV clock does not move them. It is a module variable, not
   React state, because the service-worker-side code and the siren use it too.
4. **Shelters list.** A screen bound to no floor gets `shelters: [{ number, name?, shelter, tr? }]` (ordered by floor number, absent when the
   access is closed), and the alert screen lists them; a floor screen gets only its own `floor.shelter` (CLAUDE.md alert text). Under branches
   (ADR 0030) an all-floors screen lists the shelters of every branch of the clinic.
