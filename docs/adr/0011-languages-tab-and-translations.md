# ADR 0011: "Languages" tab, translations and the folder format (task 4.3)

Status: accepted (task 4.3 design; builds on ADR 0010 and 4.1/4.2)

## Context

4.3 adds the admin tab "Мови": add a language, edit board interface strings, doctor translations (spec, name, note), floor names and shelter texts; an empty translation falls back to Ukrainian; export/import in the `locales/<code>/*.json` folder format. 4.4 (transliteration, "Транслітерувати всіх") follows at once, 5.1 (WebSocket) will push changes, 5.2 caches the state offline.

What exists (verified in the repo, 2026-12-03):
- Prisma already has `Doctor.translations Json` (`{lang:{spec,name,note}}`), `Floor.translations Json` (`{lang:{name,shelter}}`), `Organization.translations Json` (`{lang:{name,subtitle}}`), `Language {code,name,strings,enabled,builtin}` with CHECKs (uk always enabled, only uk/en builtin, code pattern). Nothing writes the entity columns yet: `doctorPatchSchema` is `.strict()` and rejects `translations` on purpose ("own endpoint with the languages task"). **No migration is needed.**
- `packages/shared/src/i18n`: 36 keys in 3 groups (`board`, `system`, `alert`), `resolveStrings` (own > built-in default > uk, placeholder/`locale` checks), `cleanStrings`, `countTranslatedOf`, `localized(translations, lang, field, base)` (blank = missing, falls back to Ukrainian and says so by `lang`), limits in `limits.ts`. Built-in `Language` rows hold only OVERRIDES (ADR 0010).
- `playerStateSchema` has `languages[{code,name,strings}]` and `langRotation`, but no entity translations (comment in `player-state.ts`).
- Rotation: only `admin` writes (`PUT /api/settings/lang-rotation`); roles per SPEC 6.6: admin everything, editor schedule/floors/test alerts, viewer read.
- Patterns to reuse: `tenantDb`, `req.audit = {...}` (`skip: true` for no-ops), Serializable transactions with 409 `write_conflict` (`tx-errors.ts`), Excel guard (`zip-guard.ts`, `fflate-sync.ts`), preview + commit (ADR 0004).

## Decisions

### 1. Where translations live and how they reach the board

- **Storage stays as is**: JSON columns on the entity (`translations[lang] = {field: text}`), strings in `Language.strings`. A separate `Translation` table was rejected: two more joins and a migration for data that is always read with its entity, never queried by field.
- **Fallback is per field**: `localized()` already treats empty/whitespace as missing and returns Ukrainian with `lang: 'uk'`; the board puts `lang` on the element. `uk` is never read from `translations` (the entity columns are the Ukrainian source); a `translations.uk` key is rejected on write and ignored on read.
- **Validation (shared, one schema per entity, `.strict()`)**: a field value is `nfc(string.trim())`, at most the base limit (`DOCTOR_LIMITS.spec/name/note`, `FLOOR_LIMITS.name/shelter` + `shelterLines`, organization name/subtitle limits), `UNSAFE_TEXT_RE` rejected (shelter keeps the existing "newline allowed" rule). A blank value means "delete this translation" (it is removed, an empty `{}` language object is removed too). Language keys of the record must match `LANGUAGE_CODE_PATTERN` (this also blocks `__proto__`/`constructor`). Reading is tolerant: `cleanTranslations(raw)` drops anything that does not fit, so one bad row never breaks `/api/player/state` (same stance as 4.1).
- **Player state (4.3d)**, additive, one JSON (ADR 0010): `doctors[].translations`, `floor.translations` (name + shelter), `organization.translations`, each only for the languages in `languages` (= rotation, bounded), only non-empty fields, omitted when empty. Per-language lazy loading is NOT built now: the screen needs every rotation language within one rotation cycle anyway, and one JSON keeps the cache/offline logic of 5.2 trivial. Budget check, estimated: a doctor with spec 30 / name 28 / note 20 characters costs about 150 bytes of JSON per language (about 40 bytes gzip); 200 doctors x 4 extra languages is about 120 KB raw, about 32 KB gzip, plus about 12 KB for the base state, so about 44 KB: inside 50 KB, but only just. A floor screen shows 10-40 doctors, only the all-floors hall screen is the worst case. 4.3d must add a size test (200 doctors, uk + 4 languages, all three fields filled with realistic Cyrillic/Latin text, gzip <= 50 KB) and the escape hatch if it ever fails is `GET /api/player/translations/:lang` cached per language in IndexedDB (new ADR), not trimming data silently.
- **Language deletion cleanup**: in one Serializable transaction delete the `Language` row, remove `translations[code]` from every doctor/floor/organization row that has it (only rows that have the key are written; at most 2000 + 100 + 1) and remove the code from `Settings.langRotation.langs` (own column only, never empty: the existing `effectiveLangs` rule). The UI shows how many translated fields will be lost. "Disable" (`enabled=false`) is the reversible alternative: translations stay, the board skips the language (`availableLanguages` already filters on `enabled`).

### 2. Admin API (`apps/server/src/languages/`, `routes.ts` + `service.ts` without Fastify)

All through `tenantDb`; responses `Cache-Control: no-store`; `organizationId` never in bodies.

| Route | Roles | Notes |
|---|---|---|
| `GET /api/languages` | any | `{items:[{code,name,enabled,builtin,inRotation,strings:{done,total},doctors:{done,total},floors:{done,total}}]}`, uk first, then by `createdAt`. `done/total` counts non-empty Ukrainian base fields that have a non-empty translation (strings: `countTranslatedOf`) |
| `POST /api/languages` `{code,name}` | admin | `code` canonicalised by `Intl.getCanonicalLocales` (`pt-br` -> `pt-BR`), then `LANGUAGE_CODE_PATTERN`/`MAX_LANGUAGE_CODE`; `name` NFC, trimmed, `MAX_LANGUAGE_NAME`, `UNSAFE_TEXT_RE`. 409 `language_exists` (unique `[organizationId, code]` catches the race), 409 `language_limit` (`MAX_PLAYER_LANGUAGES`, 30). Creates `strings: {}`, `enabled: true`, `builtin: false`. Does NOT join the rotation (decision 4) |
| `PATCH /api/languages/:code` `{name?, enabled?}` | admin | built-ins: name fixed (400 `language_builtin`); `uk` cannot be disabled (409 `language_required`); **`en` may be disabled** (a hospital may want Ukrainian only; SPEC only says it is built in). Code is immutable |
| `DELETE /api/languages/:code` | admin | built-ins 409 `language_builtin`; cleanup as in decision 1; 204 |
| `GET /api/languages/:code/strings` | any | `{code,name,builtin,own,base}`: `own` = overrides, `base` = effective Ukrainian (so the editor shows the organization's real source). Defaults and placeholders come from shared in the admin bundle |
| `PATCH /api/languages/:code/strings` `{strings:{key:text}}` | admin | **PATCH with per-key merge**, not a full PUT: two admins editing different keys never overwrite each other. `""` removes the override. Only known keys (`isStringKey`); length `MAX_LANGUAGE_STRING` with per-key caps added to shared (`day1..day5` <= 12 characters, which closes the 4.2 "German day names overflow" note; the editor also hints "Mo, Di, Mi"); NFC; `UNSAFE_TEXT_RE`; placeholders must equal the key's set (`{p}`/`{n}`, `placeholdersOf`); `locale` must pass `Intl.getCanonicalLocales`. A value equal to the built-in default is stored as "no override" (so later edits of the repo files still reach the database). Any bad key -> 400 `invalid_strings` with `details: [{key, reason}]` and nothing saved (all-or-nothing, the editor marks the rows) |
| `GET /api/languages/:code/translations` | any | `{doctors:[{id,floorNumber,base:{spec,name,note},own:{...}}], floors:[{id,number,base:{name,shelter},own}], organization:{base,own}}`; one response per language, no pagination (<= 2000 doctors, about 300 bytes each) |
| `PATCH /api/languages/:code/translations` `{doctors?:[{id,spec?,name?,note?}], floors?:[{id,name?,shelter?}], organization?:{name?,subtitle?}}` | `doctors`, `floors`: admin + editor; `organization`: admin | **One request per language** with only the changed rows (the editor sends a diff; the whole 200-doctor table is one request and one transaction). Max 2000 doctors / 100 floors per request, body limit 1 MiB. Unknown or foreign ids -> 404 (never 403), nothing saved. `code = uk` -> 400. Per-row merge of the given fields only |

Rules common to the writes:
- Roles: SPEC 6.6 gives the editor "schedule, floors", and doctor/floor translations are schedule data, so admin + editor write them; interface strings, language CRUD, import and the organization name are settings, so admin only (like rotation). viewer reads. Open question for the customer in `docs/QUESTIONS.md`.
- Concurrency: no ETag. Writes merge per key/field inside a **Serializable** transaction (two editors on different languages of one doctor would otherwise lose an update on the shared JSON column); a conflict is the existing 409 `write_conflict` and the editor says "reload and repeat". Two editors on the very same field: last write wins, documented.
- No-op saves: the service compares with the stored value; an unchanged request answers 200 `{changed: 0}`, writes nothing and sets `req.audit = { skip: true }` (as `appearance`). It also avoids a pointless realtime push.
- Audit: `entity: 'language'` (`'language-strings'`, `'language-translations'` for the PATCHes), `entityId = code`, `details` = counters and field names only (`{ keys: n }`, `{ doctors: n, floors: n }`), never the texts.
- Realtime (5.1): every successful write calls the single `publish(orgId, 'languages')` that 5.1 introduces; until then the service has one `notifyChanged` seam (a no-op function injected like `onEvent`), so 5.1 changes one line.
- Rate limits: reads and saves are covered by the global authenticated-API limit added with 4.3a (`apps/server/src/rate-limit.ts`: key = session user, fallback IP bucket for requests without a valid session, 300 reads / 60 writes per minute per user, `/api/health`, `/api/player/*` and `/api/auth/*` excluded, 429 with `Retry-After`); import preview/commit use the in-process 10/min per user counter of the Excel import.

### 3. Export / import in the folder format

- **Scope**: the folder format carries **interface strings only** (`board.json`, `system.json`, `alert.json`, same grouping as `packages/shared/locales/<code>/`, plus an optional `language.json` `{code,name}` because the built-in files have no name). Doctor/floor/organization translations are per-organization data (private, tied to ids), not shareable locale files; they are protected by the `pg_dump` backups and by the future Excel round trip, and are not exported here. Said explicitly so nobody expects them in the zip.
- **The repo folder stays for `uk` and `en` only** (`BUILTIN_CODES`, typed, CHECK `builtin IN ('uk','en')`). The server never scans the disk at runtime: "a new language = a new folder" means a folder or zip in this format imported through the admin; the admin writes to the DB.
- **Zip is built and read in the browser**, like the Excel files (ADR 0004): the server only sends/receives JSON, no multipart, no zip parsing on the 2 GB VPS. `fflate` is already a pinned admin dependency (0.8.3) behind the synchronous shim (no Workers under the CSP); the player never imports it (`check:bundles` already fails if it appears there). Browser-side zip is only a convenience: import also accepts several selected `*.json` files or a chosen folder (`<input webkitdirectory>`), so zip is not required.
  - `GET /api/languages/:code/export` (any role) -> `{code,name,files:{board,system,alert}}` with the **effective** strings (defaults + overrides, so a folder is a complete set); the admin zips them as `locales/<code>/*.json` + `language.json` and downloads `<code>.zip` via `Blob` + `<a download>`.
  - Import = two stateless server calls, like ADR 0004: `POST /api/languages/import/preview` (writes nothing) and `POST /api/languages/import` (one Serializable transaction), admin only, body <= 128 KiB, same 10/min counter. Body `{code, name?, files:{board?,system?,alert?}, mode:'merge'|'replace'}`; the server re-validates every key exactly as the strings PATCH does (the client is hostile, counts are recomputed).
  - Preview answer: `added`, `changed`, `unchanged`, `cleared` (replace only), `ignoredKeys` (unknown keys: a warning, not an error, so a folder from a newer version still imports), `errors[{file,key,reason}]` (bad placeholders, too long, unsafe text, invalid `locale`). The commit button is disabled while `errors > 0`.
  - **Conflicts**: the code is taken from the zip path (`locales/<code>/` or `<code>/`) or chosen in the dialog for loose files; exactly one language per import (`multiple_languages` otherwise). If the language exists: default `merge` (only keys present in the files change), optional `replace` (keys missing in the files lose their override, with the exact count and a confirm dialog). If it does not exist: it is created (needs `name` from `language.json` or the dialog; `language_limit` applies). Importing into `uk`/`en` works the same way and stores only differences from the built-in defaults.
  - **Guard** (generalised from the Excel `zip-guard`: move it to `apps/admin/src/lib/zip/` and pass limits in, so features do not import each other): `.zip` magic bytes, <= 12 entries, entry <= 64 KiB, total <= 256 KiB, ratio <= 100x; the same limits again in the shim per inflated entry. Only the four allow-listed file names are read; any other entry is ignored with a warning; entry names are matched, never used as paths; `JSON.parse` output goes through the shared allow-list (`cleanStrings`-style), so `__proto__` or nested objects cannot reach the database.

### 4. Joining the rotation, and a language with nothing translated

- **Re-decided: a new language does NOT join the rotation automatically** (the 4.2 decision stands; the prototype did join). A half-translated language flashing on every screen is worse than a missing one, and rotation is a staff decision (admin only). After creating a language the editor shows "Мову додано. Щоб показувати її на табло, увімкніть її в блоці «Мови на табло»" with a link to the rotation panel. The rotation PUT is unchanged (no extra server guard).
- **0 translated strings is allowed** and not skipped: the board shows Ukrainian everywhere (strings resolved per key to uk, entity fields through `localized()` marked `lang="uk"`), and the slot still takes its seconds. The admin warns instead: the languages table shows a "Немає перекладів" badge and the rotation panel marks such a language ("показується українською"), because silently dropping a language the admin ticked would break his picture of the board. A language also has `locale` untranslated until set: dates stay Ukrainian; the editor lists `locale` first with a hint (for example `de-DE`).

### 5. Admin UI (`apps/admin/src/features/languages/`)

- Route `#/languages`: (a) rotation panel (exists), (b) languages table (code, name, enabled, in rotation, `34 з 36` strings, doctors/floors `done/total` as text plus a `<progress>`; actions "Редагувати", "Експорт", "Вимкнути/Увімкнути", "Видалити"), (c) "Додати мову" dialog (code + name, live validation with the shared schema, the error tied by `aria-describedby`), (d) "Імпорт" dialog (file/folder picker, preview as in the Excel import). Route `#/languages/:code`: the editor.
- Editor = ARIA tabs (arrow keys, roving tabindex) "Рядки табло" / "Лікарі" / "Поверхи і заклад". Every table is a real `<table>` with `<th scope>`; the Ukrainian source column is read-only text (`lang="uk"`), the input column is `lang="<code>"` and `dir="auto"`; each input is labelled through `aria-labelledby` (row name + column). Filters: "тільки неперекладені" checkbox, group/floor select, search; the result count is a polite live region. One form per tab, Enter saves, Esc leaves the cell, a sticky save bar says "Зберегти (N змін)", unsaved changes are guarded on leaving, every error is bound to its field, per-row maxlength comes from shared limits (a counter appears near the limit). Rows render in pages of 100 ("Показати ще") so 2000 doctors stay light. No table/grid library, no rich text: plain inputs/textareas.
- State: per tab a `Map<id, draft>` of changed fields only; Save sends the diff (decision 2), reload on `write_conflict`.
- Roles in the UI mirror the server: viewer sees everything disabled with a note; editor sees the Doctors and Floors tabs editable, the strings tab and the language actions read-only; the organization block is admin only.
- **4.4 plugs in without a new endpoint**: "Транслітерувати всіх" is a button on the Doctors tab of any non-Ukrainian language. It fills the empty `name` drafts with the shared `translit()` (KMU No. 55), shows "заповнено N, пропущено M (вже перекладено)", an optional "Перезаписати наявні" checkbox needs a confirm; the editor then saves through the same `PATCH .../translations`. Nothing is written until Save, so the result can be reviewed and edited. `translit` and its tests are 4.4's; 4.3b only leaves the toolbar slot and the `fillDrafts(patch)` function in the editor state.
- **Later machine fill** uses the same seam: a provider `(items:{key,field,text}[]) => Promise<Record<string,string>>` that only fills drafts. Sending text to an external service is a privacy decision (names of doctors) that needs its own ADR and the customer's consent; not in 4.3.
- XSS: every translated value is rendered as React text; no `dangerouslySetInnerHTML`; `shelter` is split by `\n`/`white-space: pre-line`; the CSP stays `script-src 'self'`.

### 6. Steps, tests, risks

| Step | Content | Tests |
|---|---|---|
| **4.3a** shared + server | shared: `languageCreateSchema`, `stringsPatchSchema`, per-key limits, `entityTranslationsSchema`(s), `cleanTranslations`, `applyTranslationPatch` (merge, blank = delete), `countTranslatedFields`; server `languages/` (routes, service, cleanup on delete, notify seam). No migration | shared unit tests (fallback, NFC, unsafe chars, `__proto__`, placeholders, default-equal = no override); server integration through `app.inject`: CRUD, uk/en rules, roles (admin/editor/viewer/401), 404 for foreign ids, **tenant isolation** (organization B cannot read or write A), cleanup on delete (doctor/floor/org/rotation), no-op = no audit row, `write_conflict` with two parallel PATCHes on one doctor/different languages (no lost update), audit has no texts |
| **4.3b** admin editor | list, create dialog, tabs, drafts, filters, roles, link to rotation; the toolbar slot for 4.4 | component tests (draft diff, filter untranslated, dirty guard, 409 message), keyboard-only e2e (add language, translate three strings and one doctor, save), `@axe-core/playwright` 0 serious/critical on the tab and the editor, 200% zoom |
| **4.3d** player | state fields, `localized()` for spec/name/note/floor/shelter/organization, `lang` attribute on mixed text, budget test | size test (<= 50 KB gzip), player tests for per-field fallback, e2e: translate a doctor in the admin, the board shows it in turn; `check:bundles` unchanged |
| **4.3c** export/import | `lib/zip` (generalised guard), export download, import dialog, server preview/commit | guard unit tests (bomb, ratio, entry limits, foreign names, zip64), service tests (merge/replace, unknown keys, placeholder error, `uk` import stores diffs only), round trip export -> import is a no-op, e2e |

Recommended order: 4.3a, 4.3b, 4.3d, 4.3c (the feature is visible on the board before the interchange format; 4.3c is self-contained and cheapest to cut if the day runs short).

Risks:
- **State size** (decision 1): measured by a test, not trusted; escape hatch named.
- **Append-only migrations**: none planned; if a `Language.updatedAt`-based ETag is ever needed it is a new migration file, never an edit of an applied one.
- **Lost updates on JSON columns**: Serializable plus 409 (decision 2); the cost is rare retries.
- **Stored text on the board**: React text only, `UNSAFE_TEXT_RE` on write, tolerant reads.
- **Customer-supplied translations are not machine-checked**: wrong placeholders are the only technical error we catch; quality review is the customer's.
- **Day-name width** in narrow columns: 12-character cap plus the hint; the board keeps its font floor (4.2).

## Amendments (4.3a, after review)

Deviations of the implementation from the text above, all deliberate:
1. `POST` and `PATCH /api/languages[/:code]` answer with the language list item (with counters), produced by the service.
2. `PATCH .../strings` answers `{changed, own}`; `PATCH .../translations` answers `{changed, doctors, floors, organization}` (`changed` = rows that really changed).
3. A missing `uk` row is created (built in, enabled) by a strings PATCH; a missing `en` row is 404. `GET /api/languages` shows a synthetic `uk` row when none is stored. Counters of `uk` are always complete (done = total).
4. String length is counted in code points after NFC; the shape schema allows up to 1000 raw characters per value, so longer input is a plain 400 `validation_error`, not `invalid_strings`. Unknown keys are echoed in `invalid_strings` only when they match `/^[A-Za-z0-9_.]{1,64}$/` (otherwise `?`).
5. The `language_limit` of 30 counts stored rows.
6. `PATCH .../translations` rewrites only the target language; other languages of the row stay byte for byte, damaged ones included.
7. Deleting a language uses one tenant-scoped SQL statement per table (`translations - code`, only rows that are JSON objects holding the key, `organizationId` in the WHERE, parameterised) inside the Serializable transaction, not one write per row.
8. Global API rate limit (see "Rate limits" above): added because the ADR relied on a global limit that did not exist.
8a. Rate-limit details (security review): `keyGenerator` runs before `allowList`, so excluded URLs return a constant key without any lookup. The session lookup is read-only (`peekUserId`), cached 60 s for a session and 15 s for "no session" (negative cache), FIFO-bounded at 5000 entries (never `clear()`), so a random cookie costs one query per value per window. Skipping the lookup when the IP bucket is already over its limit was not done (the key must be computed first). `isExcluded` relies on Fastify's case-sensitive routing.
8b. Early authentication: the language routes (and the import routes) check session and role in `onRequest`, before the body is read and parsed; an anonymous client gets 401 and a viewer 403 without the server buffering up to 4 MiB. The mixed rule "editor sending `organization` -> 403" needs the parsed body and stays after parsing.
9. Explicit body limits: translations PATCH 4 MiB (worst case 2000 rows with every field at its limit and 3-byte characters is about 3.0 MB, computed and tested), strings PATCH 1 MiB (about 0.62 MB worst case), language create/update 16 KiB. The row cap stays 2000.
10. The server does not retry a `write_conflict`: the admin UI (4.3b) must show "reload and repeat".

## Rejected alternatives

- A `Translation(entityType, entityId, lang, field)` table: more queries and a migration, no query that needs it.
- Per-language lazy translation loading now: more cache states for 5.2, only worth it if the size test fails.
- Server-side zip (`multipart` + zip): the exact surface ADR 0004 removed.
- PUT of the whole strings object: lost updates between two admins; per-key PATCH costs nothing more.
- Auto-joining new languages and skipping untranslated ones on the board: hidden behaviour, hard to explain to staff.
- Export of doctor/floor translations in the folder format: private per-organization data in a public-looking locale format.

## Consequences

Four small steps, no schema change, no new dependency. `localized()` stays the single fallback rule for the player and the admin preview. 4.4 adds one pure function and one button; 5.1 adds one `publish` call in one service. The `Languages` tab grows to the largest admin feature: keep the editor split by tab (strings, doctors, floors) in separate files.
