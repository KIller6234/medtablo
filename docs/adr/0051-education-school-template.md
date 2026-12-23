# ADR 0051: product `education`: the timetable of a school or a university (P3.2, partly P3.3, P3.1a, P3.1b, СФ-9)

Date: 2026-12-23. Status: accepted.
Builds on ADR 0004 (Excel: the browser parses, the server gets JSON), 0030 (branches), 0031 (`Floor`/`Doctor` stay the model of `medical`; a new table is added beside them, not instead), 0041 (branch access of a user), 0045/0046 (board strip), 0049 (field schemas, own fields).

## Context

The first sector after medicine. The board must show "now / next" lesson, the day of a group or of all groups, substitutions on a date and holidays; the cabinet must have a form, an Excel import and own fields (`x_…`). Nothing of this may leak into `medical`: `Floor`, `Doctor`, their routes and their board stay as they are, and the main bundle of the player must not grow.

## Decision

### 1. Code layout

Everything sector-specific is in `packages/shared/src/products/education/` (shared is a single `src` package with no sub-packages, so the `products/<code>/` of the skill lives under `src`): `schema.ts` (limits, Zod bodies, the default field schema of a lesson), `derive.ts` (pure functions on a fixed clock: Europe/Kyiv day, week parity, day of a group, now/next), `excel.ts` (template, rows to records, export with `safeCell`), `i18n.ts` (terms uk/en), `demo.ts` (data of a demo school). The server is `apps/server/src/education/`, the cabinet `apps/admin/src/features/education/`, the board `apps/player/src/education/` (a lazy chunk).

### 2. Data (tenant models, `organizationId` + `branchId` as in ADR 0030)

- `EduGroup` (class or study group): `name` (unique per organization), `sortOrder`, `translations {lang:{name}}`.
- `EduBell` (the bell schedule): `number` 1..14, `startTime`, `endTime`; unique per (organization, branch, number). **A lesson has no times of its own: it has a number, the time comes from the bell.** A school and a university "pair" are the same thing. A lesson whose number has no bell is shown by number and is never "now".
- `EduLesson`: group, `weekday` 1..7 (Mon..Sun), `lessonNumber`, `subject`, `teacher`, `room`, `week` (`all` | `odd` | `even`: every week / numerator / denominator, P3.3), `translations {lang:{subject,teacher}}`, `extra` (own fields `x_…`, validated by `validateRecord`). Several rows in one slot are allowed (subgroups). A group at most 6000 lessons in total per organization.
- `EduSubstitution` (on a date): group, `date`, `lessonNumber`, `cancelled` or the new `subject`/`teacher`/`room`, a `note`. One per (group, date, number); it replaces every lesson of that slot, or adds one if there was none.
- `EduHoliday`: `dateFrom..dateTo` (at most 400 days), `title`, translations. A holiday day shows a message and no lessons.
- `EduSettings`: one row per organization, `swapParity`: the weeks are counted **without a break** from a fixed Monday (2025-12-29, ISO week 1 of 2026): a year with 53 ISO weeks therefore does not put two odd weeks side by side (2026-W53 and 2027-W01 alternate), odd weeks are the numerator, and the flag swaps it (a school that counts from September sets it once). The parity agrees with ISO in 2026 and may differ from it in later years: the flag is the way to fix it. The flag is one setting of the whole clinic: a user limited to branches (ADR 0041) gets 403 `branch_forbidden` when saving it.
- `Screen.template` (`medical` default | `education`, CHECK) and `Screen.eduGroupId` (null = all groups): which board a screen draws. This is the only change in an existing table. The group is a composite foreign key with Restrict; deleting a group first unbinds its screens in the same transaction.
- Corpuses/zones of a university are **branches** (a branch has its own groups, bells, lessons). No `Zone` table.

### 3. Access

Product code `education`; the product row is created `draft` by the migration (the owner turns it `active`). Every route calls `entitlements.check(org, 'education', read|write)`: no access = 403 `product_not_available`, `closed` = 403 `access_closed`, `suspended` = read only; `not_started`: a first access of a new client works before its start date, an access of a client that had an earlier one (`returning`) is read only and writes get 403 `access_not_started` (as the read-only hook of `access-mode.ts`). Binding a screen to the education board (`PATCH /api/screens/:id` with `template` or `eduGroupId`) is a write of this product and needs the access. Roles: admin and editor write, viewer reads (`guard`). A user limited to branches (ADR 0041) sees and writes only rows of those branches. The board reads the same table for any status except `closed` (a suspended access shows the last schedule, as `medical` does); a closed access gets the closed screen already.

### 4. API of the cabinet (`/api/education/...`)

`GET /overview` (groups, bells, settings, the field schema with own fields, limits), CRUD of `groups`, `bells`, `lessons` (list with `groupId` filter), `substitutions` (list from a date), `holidays`, `PUT /settings`. Import `POST /lessons/import/preview` and `/import`: **the browser reads `.xlsx`** (ADR 0004: `read-excel-file` in a lazy chunk, zip guard 2 MiB, nothing from the file is evaluated) and sends the matrix; the server runs `parseExcelRows` with the schema of the lesson (core, СФ-1), maps the group (a new group name creates the group, within the limit) and writes in **one serializable transaction**, mode `replace` (the lessons of the groups named in the file are replaced) or `add`. A bad row is reported by number and field and nothing is written (all-or-nothing). Export is a matrix built by `safeCell` (a leading apostrophe before `= + - @ tab CR`) and written by the browser as string cells. Audit: entity, id, counts, field names, never texts of free fields. Body limits: 2 MiB for an import, 16 KiB for the rest; import rows at most 6000 (`parseExcelRows` got an optional row limit, the default of the core is unchanged).

### 5. The board

`PlayerState.edu` (optional, dropped when malformed, absent for a closed access) is built only for `template = education` screens: groups, bells, lessons (compact arrays), substitutions from two days back to 60 days ahead and holidays that did not end yet, the parity flag, and translations only for the rotation languages. A group screen gets its group alone and the bells, holidays of the branch of that group; an all-groups screen gets all groups of the branch of the screen. **A NULL branch means the first (oldest) branch of the organization, never "every branch"** (ADR 0030, the same rule as `branchWhere` in the cabinet); rows with `branchId` NULL belong to the first branch. The board shows nothing when the access of the product does not cover that branch (`Entitlement.branchIds`), or when a returning client's access has not started; a screen of the education template that gets no block says "timetable unavailable" (the key `edu` is `null`, not absent). A limited account (ADR 0041) binds a screen only to a group of its branches and never to "all groups"; a group of a foreign branch is `group_not_found` (404). Nothing depends on the clock, so the body stays cacheable: **the cache key got a scope part** (`F<floor>`, or for an education screen `E<floor>:<group>:<branch>`, with `-` and `*` for none), and the board computes "now" itself from server time. The player picks the layout by `state.edu`: `EduBoard` is loaded with a dynamic `import()` (own chunk, precached by the service worker like every hashed asset). The alert screen, the closed screen, the offline badge, the language rotation (Ukrainian fallback for a missing translation) and the IndexedDB cache are the shared ones.

Layouts: a group screen shows "Зараз" and "Далі" cards and the list of the day (current lesson marked, substituted lessons marked, cancelled struck through and labelled); an all-groups screen shows a paged table `group | now | next` with the same auto paging as the doctors table. A holiday or a day without lessons shows a message instead.

### 6. Own fields and Excel (P3.1a, P3.1b)

The "Fields" tab of the cabinet lists the own fields of product `education` (up to 10, `PUT /api/field-schemas/education/custom-fields`, ADR 0049) in a minimal form. The lesson form and the import use them: values are validated against the platform schema plus the own fields and stored in `EduLesson.extra`. A column of the Excel template per field. The platform default document of the lesson is the constant in shared (a stored `FieldSchema` row for `education` is not read yet).

### 7. Player bundle budget (owner decision)

The "+30 KB" limit is lifted; the check stays and now has two numbers (`scripts/check-player-bundle.mjs`):

- **Main budget 116 KB gzip** (was 112 KB): the static closure of `index.html` (entry, statically imported chunks, linked CSS, `index.html`, `sw.js` files). Measured **112.7 KB**. The wiring of the lazy chunk (the `edu` field of the state, the `lazy()` import and a Suspense fallback) added about 1.1 KB over the previous 111.5 KB; the 4 KB of headroom is for the next template, not for education code.
- **Total budget 128 KB gzip**: the whole `dist` (the service worker precaches every hashed asset, the lazy chunks included). Measured **118.8 KB**; the education chunk `EduBoard-*.js` is about 4.8 KB gzip plus about 1 KB of CSS.
- A marker check proves that education code (`edu-subject`, `lessonsOver`, the Ukrainian board texts) is not statically reachable from the entry, and that the `EduBoard-*.js` chunk exists.

The cabinet tab is shown only when `GET /api/access` carries `education: true` (an open, not closed, access to the product); the server enforces the access on every call anyway.

### 8. Decisions of the review (2026-12-23)

- A big school: lists are cut at the limits (6000 lessons, 5000 substitutions) and the cabinet answers `truncated: true` and says so; the board of a cut timetable shows what it got (the limits are far above a real school: 150 groups and 6000 lessons are about 31 KB gzip, measured). Only the visible page of an all-groups board is worked out (the lessons are indexed by group once per timetable).
- Group names are unique without regard to case (the import matches them that way; the create and rename routes check it).
- Free text `note` (substitution) and `title` (holiday) are written by the clinic and are not moderated: the support of the platform sees them only inside a support session. Names of teachers are entered with the consent of the clinic (a hint is shown in the cabinet), as for doctors.
- The demo school (`npm run education-demo`) needs `--force-dev` or `SEED_ALLOW=1`, refuses `NODE_ENV=production` and never adds an access to an organization that already has one.
- **Open:** an organization with the product `education` alone and a `closed` access still gets the alerts (the closed gate of ADR 0021 reads the product `medical` only): the "Доступ завершено" screen for an education-only client needs the gate to know the product of the screen. Recorded in PLAN-PLATFORM P3.2.

## Deferred

Weeks other than ISO parity (an explicit semester calendar), a lesson spanning several bells, per-branch bell templates copy, drag-and-drop editing, images of teachers, the `FieldSchema` row of `education` read from the platform, a branch-limited user managing education screens (a screen without a floor is outside its list, ADR 0041), 4K screenshots of every theme in CI, the university-specific board (a day grid by corpus), SMS/announcements (СФ-2).

## Consequences

One additive migration `20261230100000_education_school`: six tables, two columns of `Screen`, CHECKs, product row. Rollback: drop the tables and the two columns. New tenant models in `TENANT_MODELS`, `RELATIONS`, `REALTIME_MODELS` (a write notifies boards). Risk: all-groups boards of a big university carry up to a few thousand lessons; a size warning of the state cache already exists (40 KB gzip).

## Update 2026-12-23 (ADR 0052)

The whole-dist limit of the player is raised from 128 KB to 134 KB for the second sector product and the shared sector chunk (`apps/player/src/sector/`), see ADR 0052 item 6. The main limit stays 116 KB.
