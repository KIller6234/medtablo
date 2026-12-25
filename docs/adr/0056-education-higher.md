# ADR 0056: education, the university mode, the closed access of a sector product and the audit leftovers (P3.3, P3.4, P3.2)

Date: 2026-12-24. Status: accepted (the defaults below are the agent's, the owner may change them).
Builds on ADR 0021 (closed access), 0030 (branches, NULL = the first branch), 0041 (branch access of a user), 0051 (education), 0052/0053/0054 (sector products), 0055 (screen template picker).

## Context

ADR 0051 built the school timetable and left open: the university (a pair that takes several bells, a day grid by corpus, own words), the "access ended" screen and the switch-off of the alerts for a client that has only a sector product (the gate read the product `medical` only), and the leftovers of the audit of the school (the parity setting under a branch tariff, error codes, an unordered read, a silent cut of long lists, translations of groups and lessons in the cabinet).

## Decision

### 1. One product, two modes (default of the agent)

There is **one** product `education`. A clinic chooses its kind in `EduSettings.mode`: `school` (default) or `higher`. Products `education-school` and `education-higher` are not made: one access, one tab, one board chunk; the mode only changes terms, the form of a lesson and the all-groups view. Every existing clinic stays `school` (column default); nothing of its data or board changes. Changing the mode never touches the data (a lesson with `span > 1` of a school simply keeps its bells); it is an administrator's action with a confirmation, audited, refused for an account limited by branches or by a branch tariff (see 5).

### 2. The pair of a university (P3.3)

- `EduLesson.span` 1..4 (`CHECK`, default 1): a pair takes `span` bells in a row. The lesson keeps the number of its first bell. Start = start of the first bell, end = end of the last bell (`lessonNumber + span - 1`); the break between the bells is inside the pair, so the pair is "now" for the whole time. A missing bell of the range gives no time ("time not set", as a lesson without a bell).
- Rules on write (cabinet and import): `lessonNumber + span - 1 <= 14` (a bell out of the range is a 400 `validation_error`); two lessons of one group and weekday whose weeks can meet (`all` meets everything, `odd` and `even` do not meet) must either occupy **the same** bells (subgroups, as before) or not intersect; a partial intersection is a 409 `lesson_overlap` (import: the row error `lesson_overlap`). Existing rows (span 1) are not affected.
- A substitution is matched by the number of the **first** bell of the lesson. A substitution on another bell of a pair does nothing (nothing to replace there); the cabinet form says "first bell of the pair".
- Corpus = **branch** (ADR 0030/0051): groups, bells, lessons of a corpus belong to its branch. There is no `Zone` table.
- Week parity (numerator/denominator): the count is continuous from a fixed Monday (ADR 0051), so a year of 53 ISO weeks does not put two odd weeks side by side; tests are added for the boundaries (2026-W53/2027-W01, 2027-W52/2028-W01, a leap year). **An explicit semester calendar is Deferred**: the flag `swapParity` is the way to start the count on the right week; a university that restarts the count each semester sets it twice a year.
- Board, mode `higher`:
  - a **group** screen is the same as in a school (now / next / the day list), with the words "pair", "lecturer", "room", and the pair's span shown as "1–2" (time of the whole pair);
  - an **all-groups** screen shows the **day grid**: a row per group, a column per bell number that someone has today, a cell per pair (colspan = span), the current pair marked, groups under the title of their corpus; a page never mixes corpuses and **the title of the corpus is on every page** (it is in the head of the table). Pages come from measuring the real rows (`useFitRows`), never from a fixed count;
  - a screen of the new kind **"all corpuses"** (`Screen.eduAllBranches`, only with the education template, no group, only in `higher`): shows the groups of every branch the access of the product covers (`Entitlement.branchIds`; empty = all), each corpus with its own bells (`corps[i].b`). A limited account (ADR 0041) never binds it. A normal all-groups screen of a university shows the corpus of its own branch (NULL = the first branch).
- Terms (uk, en) for the university are in `products/education/i18n.ts` (the board) and the cabinet strings: pair, lecturer, corpus, auditorium, group/stream. Another language falls back to Ukrainian.
- Excel (`higher`): the template and the export get two more columns: `span` ("Пар (дзвінків)", 1–4, empty = 1) and `corpus` (the name of the branch). On import the corpus, if given, must be the active branch (the cabinet's branch switcher chooses the corpus to write); another name is the row error `corpus_other_branch`; an empty cell is the active branch. In the `school` mode the file has no such columns (an unknown column is reported as before).

### 3. Closed access of a sector product (ADR 0021 applied to every template)

The exception of the owner of 2026-12-09 stands: the status `closed` turns the alerts off and shows "Доступ завершено"; `trial`, `active`, `past_due`, `suspended` and not started keep the alerts. What changes is **which product the screen reads**: `productOfTemplate(template)` (`medical`, `education`, `sport`, `culture`, `transport`) is asked, not the constant `medical`. `GatedAlertReader.accessClosed(org, product)` and `playerAlert(org, product)` take the product; without it they read `medical` (compatible). A client with `education` closed and `medical` open sees alerts on its medical screens and "access ended" on its education screens; a screen of the template `medical` of a client that has no `medical` access at all keeps today's behaviour (not closed). A board of a product the clinic never had (no access row, status none) is closed when `medical` is closed: a clinic whose base access ended gets no alert on any board. The state cache already keys by the template (`E…`, `S…`, `C…`, `T…`), and a status change bumps the version of the organization. FAIL-OPEN is kept (a read error shows the real alert).

### 4. Audit leftovers

- Missing group: the API of education answers **404 `group_not_found`** everywhere (it was 400 in the lesson and substitution routes and 404 on screens). `sport`/`culture`/`transport` keep their own codes (not changed).
- `buildEduBlock`: `findFirst` of the settings is ordered; the state carries `cut: true` when the lessons or the substitutions reached their limit (the board says the timetable is not full).
- The binding of a screen to a group passes the branch of the group to the access check (it did; a test now keeps it).
- Translations of groups and lessons in the cabinet: see Deferred.
- The import of lessons needs `expectedRemoved` for `replace` (the number the cabinet showed in the preview; a mismatch is a 409 `import_changed`), as in the other sector products; `add` needs none.

### 5. Settings of the whole clinic and the branch tariff

`PUT /api/education/settings` (parity and mode) is refused with 403 `branch_forbidden` for an account limited by branches (ADR 0041) **and** when the access to the product covers only some branches (`Entitlement.branchIds` not empty): such a clinic cannot change what is shared by branches it does not own. The mode needs an administrator or the owner of the clinic (`isAdminRole`; an editor gets 403). The board of a clinic whose tariff covers only some branches shows the covered corpuses only (filter by `covered`); the write of the mode or the parity is blocked by `assertWholeClinic`.

## Migration

One additive migration `20270101100000_education_higher`: `EduSettings.mode` (default `school`, CHECK), `EduLesson.span` (default 1, CHECK 1..4), `Screen.eduAllBranches` (default false, CHECK: only with the education template and no group). Rollback is in the header of the file.

## Player budget

The higher board lives in the education chunk (a day grid component and its texts); the entry gains nothing but the optional fields of the compact state. Main limit stays 116 KB (measured 114.1 KB). The precached part was 143.6 of 144 KB (0.4 KB of room): the limit `PLAYER_TOTAL_BUDGET` is raised to 160 KB by the decision of the owner (the budget may grow when a sector needs it, no 30 KB limit); measured after the review fixes: main 114.1 KB, precached 143.8 KB (limit 160 KB). The chunks of templates that a screen does not use are not taken out of the precache: it would make the first show of a changed template wait for the network, which an offline board must not do.

## Review fixes (2026-12-24)

- Closed access and the strip: one rule in `sector.css` for the bottom room of `.bbody.edu-body`, `.sport-body`, `.culture-body`, `.transport-body` (`var(--strip-room, 3.5cqw)`, as `.bbody`), the doubled class keeps it over the order of the CSS chunks; `useFitRows` counts the two spacings of a table (above the head and below it). The e2e of the preview banner checks the whole `.strip`.
- A school keeps a pair of several bells that came from a university: the school export adds the column "Пар (дзвінків)" when such a pair exists, the school import reads it, overlaps are checked in both kinds of institution (file and `add`); the overview gives `multiBellLessons` and the confirmation of a switch back names it; the switch back clears `Screen.eduAllBranches`.
- A substitution is matched by the first bell of a pair: one on a later bell is refused by the route (409 `substitution_inside_pair`) and ignored by `dayEntries`. `PUT /bells` answers with `orphanLessons` (lessons and pairs on a bell that is gone), the cabinet says it.
- Lists over the limit: groups are cut with one row of proof (`cut`), an all-corpuses board gives each corpus its share; lessons over the limit are read again weekday by weekday with an equal share.
- The cache key of an all-corpuses board does not contain the branch of the screen. The corpus index `c` of the compact state is limited by `EDU_LIMITS.corps - 1`.
- The demo: the access and the data are one transaction; the target check also counts halls, stops and a second branch.
- The migration keeps its name `20270101100000_...`: names order the migrations, and this one must come after `20261231120000_transport_departures`; the header explains that 14 is `EDU_LIMITS.bells`.
- The grid: fonts of the secondary text at least 1.6cqw, long words break (`hyphens: auto`), the free bells in a row are one cell with one spoken text, the corpus title names its language and the measured copy carries the longest title; the measured copy has no clock (no live badge, a reserved one) and is built only when the data change. A sector board does not show the subtitle or the cross of a clinic.
- Not done (Deferred): paging of the columns of a grid with very many bells and very long words (a single row taller than a page is clipped; the demo and the e2e with 8 bells and long names fit), a separate `lang` of every user text.

## Deferred

An explicit semester calendar; bells of a corpus edited from another corpus; drag-and-drop editing of pairs; subgroup labels; translations of groups and lessons in the cabinet form (API and board support them; the form needs the language editor of the cabinet, not a small change); products split by kind of institution; a pair across midnight.

## Consequences

Old clinics and boards are unchanged. A clinic that switches to `higher` and back loses nothing. Risk: a day grid of a very big university (200 groups) is measured once per page in the browser (the same cost as the school table).
