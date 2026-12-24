# ADR 0052: product `sport`: trainings and sections of a sports club (P4.1, P4.4, P4.5, СФ-9)

Date: 2026-12-23. Status: accepted.
Builds on ADR 0051 (the first sector template: the same layout, access, import, board and budget rules, repeated here only where `sport` differs), 0030 (branches), 0031 (`Floor`/`Doctor` stay the model of `medical`), 0041 (branch access of a user), 0049 (field schemas, own fields).

## Context

The second sector. The board must show "now in the halls" (which sessions are going on), "next", the day of a hall, cancellations and moves on a date and days off; the cabinet must have a form, an Excel import and own fields. `education` and `medical` must not change behaviour. The public write API is stopped by the owner (it will cover every template, not only one): nothing here exposes an external id, but the rows are plain tenant tables with a section, a venue and a session, so a later generic API can address them.

## Decision

### 1. Code layout and what is shared

`packages/shared/src/products/sport/` (`limits`, `schema`, `derive`, `excel`, `player`, `i18n`, `demo`), `apps/server/src/sport/`, `apps/admin/src/features/sport/`, `apps/player/src/sport/` (a lazy chunk). The calendar helpers of education (Europe/Kyiv day without `Intl`, ISO week, the continuous week parity, `minutesOf`, `daysBetween`, `WeekKind`) moved **unchanged** to `products/common/calendar.ts`; education re-exports them under the same names, so its code and tests did not change. `assertEduAccess` became `assertProductAccess(…, productCode, …)` with the old name kept as a wrapper; the cabinet parts (`useRun`, `Card`, `Field`, `TableWrap`, `ConfirmDialog`) and `HolidaysSection`/`FieldsSection` are reused by the sport tab (the last two got optional props with the education behaviour as the default).

### 2. Data (tenant models, `organizationId` + `branchId`, NULL = the first branch, ADR 0030)

- `SportVenue` (a hall, a pitch, a pool): `name` (unique per organization, case-insensitive in the API), `capacity` (optional, 1..10000), `sortOrder`, `translations {lang:{name}}`.
- `SportSection` (a section or a kind of sport with its group): `name` (unique per organization), `ageMin`/`ageMax` (optional integers 0..99, `ageMin <= ageMax`; **an age range, not free text**: it is checkable and translatable by the board, a written remark goes to `level`), `level` (short text: "beginners", "adults"), `sortOrder`, `translations {lang:{name, level}}`.
- **No `SportCoach` table.** The coach is a text on the session (and on a change), as the teacher is on an education lesson: a table would need its own screens, merging, deletion rules and photos (P4.3 is not done). The name is entered with the consent of the club (a hint in the cabinet). A coach table with photos is deferred to P4.3.
- `SportSession`: section (composite FK, Cascade: deleting a section removes its sessions after a confirmation that names the count), venue (composite FK, **Restrict**: a venue with sessions or changes is not deleted, the API answers 409 `venue_in_use`), `weekday` 1..7, **own `startTime`/`endTime` (`HH:MM`, start < end, a session never crosses midnight, the latest end is 23:59)**: unlike a lesson a training has no bell, `coach`, `week` (`all` | `odd` | `even`, as education: the continuous count from the fixed Monday 2025-12-29, the flag `swapParity` turns it over), `note`, `translations {lang:{coach, note}}`, `extra` (own fields `x_…`). Several sessions may overlap in one venue (a big hall holds several groups): the board lists them all, no overlap is refused.
- `SportChange` (one session on one date): unique per (session, date); `cancelled` or an override of `venueId` (composite FK, Restrict), `coach`, `startTime`+`endTime` (both or none, `''` = not overridden), a `note`, translations. It cancels, moves to another venue, replaces the coach or shifts the time. The date must fall on the weekday of the session (the parity is not checked: a change of a week that does not run is never shown).
- `SportHoliday` (`dateFrom..dateTo`, at most 400 days; days off, holidays, a competition day) and `SportSettings` (`swapParity`, one row per organization; a user limited to branches gets 403 `branch_forbidden`, as in education).
- `Screen.template` gets the value `sport` (CHECK widened) and the one new column `Screen.sportVenueId` (composite FK to `SportVenue`, Restrict; CHECK: only with `template = 'sport'`; null = all venues). Deleting a venue unbinds its screens in the same transaction (as groups).
- Limits: 100 venues, 200 sections, 6000 sessions, 3000 changes, 200 holidays, import 6000 rows; names 60, coach 80, note 120, level 40.

### 3. Access, roles, audit

As ADR 0051 item 3 with the product code `sport`: `closed` = 403 `access_closed`, `suspended` read only, a first access that has not started works, a returning client's one is view only, `Entitlement.branchIds`, admin/editor write, viewer reads, a user limited to branches sees and writes only its branches (a screen of such a user is bound to a venue of its branches, never to "all venues"). `GET /api/access` carries `sport: true` for an open access. Every write has an `audit` with entity, id, counts and field names, never texts. The routes are in `SUPPORT_ALLOWED_UNSAFE` like education.

### 4. Cabinet API (`/api/sport/...`)

`GET /overview`; CRUD of `venues`, `sections`, `sessions` (list filters `sectionId`, `venueId`); `GET/POST/DELETE /changes` (POST is an upsert by session and date); `GET/POST/DELETE /holidays`; `PUT /settings`; `POST /sessions/import/preview` and `/import`.

**Import** is the education one: the browser reads `.xlsx` (ADR 0004), sends the matrix; the server checks it with the schema of the session (`parseExcelRows` of the core, columns: section, venue, weekday, start, end, coach, week, note, optional age from/to and level, own fields), creates unknown sections and venues (within the limits), and writes in one serializable transaction, mode `replace` (the sessions of the **sections** named in the file are replaced) or `add`; a bad row is reported by number and field and nothing is written. The age and the level of a section named in the file are written to the section when the cell is not empty (two rows of one section with different values are the error `section_conflict`); an empty cell leaves the stored value. A venue or a section of another branch is the error `section_other_branch` / `venue_other_branch`. A time cell that Excel stored as a time is read by the browser as `HH:MM`. Export goes through `safeCell`.

### 5. The board

`PlayerState.sport` (optional, `null` = no access, absent for a medical or education screen, never for a closed access) is built only for `template = sport`. Compact arrays by index: `venues`, `sections`, `sessions` (section and venue as indexes), `changes` (session as an index; substitutions from two days back to 60 days ahead), `holidays`, `swap`, `own` (the venue of the screen or `null`). A venue screen carries only the sessions of its venue and those moved to it by a change in the window; an all-venues screen carries all the sessions of its branch. Placement of the branch is the education rule (a venue screen follows its venue, NULL is the first branch, `Entitlement.branchIds`, a returning client's access that has not started). The cache key got a `S<floor>:<venue>:<branch>` form; the board computes "now" itself from the server time and the corrected clock.

Layouts: a venue screen shows "Now in the hall" (every running session: section, age, level, coach, time, minutes left), "Next" (every session of the earliest next start) and the list of the day with marks; an all-venues screen is a paged table `hall | now | next`. A cancelled session is struck through and labelled, a moved session is labelled "Moved" in the old hall and "Changed" in the new one (with the old hall named), a shifted time or coach is a "Changed" mark: **always a word, never colour alone**. A holiday or an empty day shows a message; the alert, closed, offline, language rotation and cache are the shared ones. Only texts in `uk` and `en` exist (other languages show Ukrainian, the board rule); the cabinet is Ukrainian.

The "by sections" view of the day is **deferred** (the all-venues table and the venue list cover "by halls").

### 6. Player bundle budget

The sport board is the second lazy chunk (`SportBoard-*.js`); the wiring in `App.tsx` was generalized (one `SectorBoardLoader` for both sectors, behaviour of education unchanged). What the boards share (frame, pager, `useMoment`, `useFitRows`, the CSS skeleton) is one more lazy chunk, never part of the entry (markers `sector-measure`, `sector-area` and a chunk check in the script). **Measured 2026-12-23 after the shared chunk: main 112.9 KB (limit 116 KB, unchanged), the whole dist 126.5 KB; the whole-dist limit is raised from 128 KB to 134 KB** (ADR 0051 item 7 allowed raising it for the next sectors; the two boards, the shared chunk and fitting by measured height are the cause; culture and transport will reuse the shared chunk). `scripts/check-player-bundle.mjs` got sport markers and the chunk check. Measured numbers are in `docs/PROGRESS.md`; the whole-dist limit was raised again to 142 KB by ADR 0054; the main budget is kept at 116 KB, the total is raised only if the measurement needs it (recorded there).

### 7. Demo club

`npm run sport-demo` (needs `--force-dev` or `SEED_ALLOW=1`, refuses production, never adds an access to an organization that has one) fills an existing organization with 4 venues, 6 sections and a week of sessions.

### 8. The common core of the sector products (owner order 2026-12-23: sport, culture, transport, then the layout choice in the builder, then school/university)

`packages/shared/src/products/common/` is the part a next sector (culture: exhibitions and events; transport: departures and arrivals) plugs into with little code. `education` moved onto the common calendar (unchanged behaviour); its schemas and derivations stay its own and are **not** rewritten (a later, mechanical step covered by its tests). On the server the same rules live in `apps/server/src/sectors/` (`access-check.ts` access rules, `placement.ts` the entitlement and branch of a screen, `translations.ts` `trOf`, `custom-fields.ts`), used by education and sport alike; on the player in `apps/player/src/sector/` (`SectorFrame`, `SectorPager`, `useMoment`, `useFitRows`, `sector.css`), in the cabinet `features/education/ScreenBindingTable.tsx`.

| Piece | Where | Shared (culture, transport reuse it as is) | Specific to sport |
|---|---|---|---|
| Kyiv day, ISO week, continuous week parity, `minutesOf`, `addDays`, `daysBetween` | `common/calendar.ts` (moved from education unchanged) | all | none |
| Text, id, date, `HH:MM`, translations `{lang:{field}}` builders, holiday and settings bodies, truncation helper | `common/schema.ts`, `common/limits.ts` | all | the limits (names 60, coach 80, ...) and the bodies of venue, section, session, change |
| "now / next" of timed entries (several at once, start/end, statuses to skip) | `common/timeline.ts` (`nowNextMany`) | culture (events of the day), transport (departures: start only is a later extension) | which statuses are skipped (`cancelled`, `moved`), the day assembly with changes (`sport/derive.ts`) |
| Holiday lookup | `common/timeline.ts` (`holidayIn`) | all | none |
| Access check, entitlement and branch placement of a screen | `server/sectors/access-check.ts` `assertProductAccess`, `sectors/placement.ts` `resolveSectorPlacement` | all | the product code, the row the screen binds to |
| Excel by field schema, all or nothing, `safeCell` | `fields/excel.ts` (core) | all | the column schema `SPORT_SESSION_SCHEMA`, creation of sections and venues by name |
| Screen template + target id, cache key, lazy board loader `SectorBoardLoader` | `screens/`, `player/App.tsx` | the loader and the cache key shape; a new template adds a value and a column | `Screen.sportVenueId` |
| Board frame (Header, ticker, footer, pager, row fitting by measured height, themes, uppercase mode, the CSS skeleton) | `player/sector/*` (one lazy chunk shared by the boards) | all | the layouts of `SportBoard` and its own rules in `sport.css` |
| Cabinet parts, CSS module, the screen binding table | `admin/features/education/parts.tsx`, `Education.module.css`, `ScreenBindingTable.tsx` | all | the sections of the tab |

Rules for a new sector: its own tables with `organizationId` + `branchId` and composite foreign keys, its own product row, its own lazy chunk with markers in `scripts/check-player-bundle.mjs`, the public API (when it is built, for every template at once) addresses these tables and needs no change here.

### 9. Rules fixed after the review (2026-12-23)

- **Replace import keeps what stays.** A session is identified by its slot (section, venue, weekday, start, end, week). A replace keeps an old session that the file has again (its coach, note and own fields are updated) together with its changes of a date, deletes the rest and creates new ones. The report has `removed` (deleted sessions) and `removedChanges` (changes that go with them); the preview shows both and the cabinet asks for a confirmation when either is above zero. Mode `add` skips a slot that is already there and counts it in `duplicates`.
- **Changing the weekday of a session** deletes its changes (they pointed at a date of the old weekday); the audit entry has `droppedChanges`.
- **Not found = not yours.** An id of the body (section, venue, session) that does not exist or belongs to another client or another branch answers the same `404 section_not_found` / `venue_not_found` / `session_not_found` (education still answers 400 for its group: the difference is kept to not change its contract).
- **Names.** Section and venue names are unique per organization (case-insensitive). A rename runs in a serializable transaction with a retry and a unique violation becomes `409 venue_exists` / `section_exists`. The 409 does not say in which branch the name is; that a user limited to a branch can learn that a name exists in the organization is accepted (the unique index is organization-wide, ADR 0030).
- **Translations of a change.** A change that sets a coach or a note drops the old translations of that field in every language; the change's own translations are added per language and field.
- **A day with every session cancelled** says "all sessions are cancelled today", not "no sessions".
- **Demo seed** (`sport-demo`) fills an empty organization only (no users, no accesses, no education groups, no venues); `--force-dev` and `SEED_ALLOW` do not lift this; a run is written to the audit log.
- **Fitting.** The lists of the board (the day of a venue, the all-venues table) take as many rows as the measured height holds and turn pages; a card with many running sessions shows a few compact entries and "N more". Nothing is cut, nothing scrolls. No pager is drawn for one page.
- **Own fields of the product** are set through the common route `PUT /api/field-schemas/sport/custom-fields` (the same as education; the platform needs no code for a product that has a catalogue row).

## Deferred

A coach table with photos and free places (P4.1 remainder, needs P4.3), the by-sections view, an extra one-off session (a competition as a new row instead of a holiday), overlap warnings, drag-and-drop, public write API for all templates, the closed-access screen for a `sport`-only client (the gate of ADR 0021 reads `medical` only, as for education), other board languages (P4.5/P3.7).

## Consequences

One migration `20261231100000_sport_training`: six tables (`SportVenue`, `SportSection`, `SportSession`, `SportChange`, `SportHoliday`, `SportSettings`), **one** `Screen` column (`sportVenueId`), a widened CHECK, one `Product` row. Rollback is written in the header of the migration (drop the product row, the two `Screen` CHECKs, the column, the six tables). Extra CHECKs: `translations` is a JSON object on the five tables that have it, a cancelled change carries no venue, coach or time. That a session's `branchId` follows its section and venue needs a join: the code keeps it (accepted, not a CHECK). New tenant models in `TENANT_MODELS`, `RELATIONS`, `REALTIME_MODELS`.
