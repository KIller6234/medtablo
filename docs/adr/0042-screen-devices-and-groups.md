# ADR 0042: Screen devices and screen groups

Date: 2026-12-20. Status: accepted (PLAN-PLATFORM P3.8, P3.9; SPEC-PLATFORM СА-5).

## Device (P3.8)

- The platform is `client` of the heartbeat. The player now derives it from the user agent (`MedTabloTV`, or `?client=android`);
  before this it always sent `browser`, also from the APK.
- The APK version: the Android wrapper adds `MedTabloApp/<versionName>` to its user agent next to the old marker. The player sends
  it as the optional `appVersion` (1-32 characters of `[A-Za-z0-9._+-]`, checked by Zod and by a database CHECK). Old players and
  APKs send nothing and keep working; an old APK shows "Android" without a version. It is display data reported by the device,
  never used for a decision.
- `Screen.clientKind` and `Screen.appVersion` keep the last report, so a server restart does not lose it. They are written with
  `lastSeenAt` (at most once per 120 s), and at once when they change. These writes do not notify the boards.

- Server rollback: the heartbeat schema is strict, so a server from before this ADR answers 400 to every heartbeat that carries
  `appVersion` (APK 0.2.0 and later). The board keeps the schedule and the alarms (they come from state reads and the
  WebSocket, not from the heartbeat). What degrades while the socket is healthy, when the state is read only every 5 minutes:
  the board may show the "Офлайн з HH:MM" mark between those reads, the cabinet may show the screen offline between them, and
  its platform, mode and version stay empty. Deploy the server before the new APK; after a rollback, roll forward.

## Disconnect

The existing "Відв’язати" (token revoked, row kept) is the requirement. Added only the bulk form.

## Groups (P3.9)

- Owner's decision: a group is a name only (no themes or languages per group). It filters the list and is a target of bulk
  actions: move to a floor, change the group, unpair. The SPEC line "assign content to a group" is not built.
- `ScreenGroup` belongs to the organization (composite foreign key from `Screen`, name unique in the organization regardless of case, by an index on `lower(name)`, at most 100).
  A screen is in one group or none. Deleting a group leaves its screens ungrouped.
- Roles: viewer reads; editor and admin manage groups, move and group screens; bulk unpair is admin/owner only, as the single one.
- КК-6 (ADR 0041): a group may hold screens of every branch, so an account limited to branches cannot create, rename or delete
  groups (403). It sees the names and may assign its own screens.
- Bulk actions are all or nothing: one unknown, foreign-organization or foreign-branch id gives 404 and nothing changes.
- Journal: one row per bulk action with the count and the first 60 ids (details are size-capped).
- The group filter is in the browser: the cabinet already loads every screen of the clinic.
