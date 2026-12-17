# ADR 0033: unpairing a screen from the superadmin

Date: 2026-12-15. Status: accepted (task P1.13, in the code: `platform/screens/service.ts#unpairScreen`). Builds on ADR 0005 (pairing), 0017 (platform).

## Decision

- `POST /api/platform/screens/:id/unpair`, role owner only, body `{ reason }` (like every platform change). The row, its name, floor and
  branch stay; only `tokenHash` is cleared. The screen shows a new connection code at its next request, as after "Відключити" in the cabinet.
- One guarded statement locks the row, reads the old hash and clears it (`UPDATE ... FROM (SELECT ... FOR UPDATE) RETURNING`), so of parallel
  calls exactly one changes and journals; a repeat is a quiet success (`changed: false`). This is a reviewed raw-SQL exception on the UNSCOPED
  platform client (see ADR 0035, item 3); the organization id is read from the row, never from the request.
- After the commit the route tells the in-memory `known-tokens` set to forget the hash (`screenControl.revoked`), so the "unknown token"
  throttle treats the old token as unknown at once. A failure there never turns the done change into an error. The authoritative proof of a
  token stays the database row.
- Journal: platform row `screen.unpair` with names and a yes/no, never the hash. A screen of a deleted client does not exist for the platform.
- Open point: a board that is already open keeps its WebSocket until it reconnects (a socket close only reconnects). Closing the socket on
  unpair waits for P3.8; the nightly reload (ADR 0036) is the upper bound.
