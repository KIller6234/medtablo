# ADR 0004: Excel import and export of the doctors schedule (task 2.3)

Status: accepted (task 2.3). Deviates from the CLAUDE.md stack line "SheetJS (`xlsx`)", see decision 2.

## Context

The customer fills the schedule in Excel (`reference/schedule-template.xlsx`) and the spec asks for import by that template, "Copy for Excel" and export back (SPEC 3.3, 1.2). The prototype (`reference/prototype/public/index.html`, handler `#xf`, line ~212) parses the file in the browser with SheetJS and REPLACES all doctors.

Facts verified on the real template (unzipped as data, nothing executed) and on the registry on 2026-12-01:

- Template: 3 sheets (`Лист1..3`), data only on the first one. Header row 1 is **Russian**: `Врач | ФИО | № каб. | Понедельник..Пятница | Примечание` (no `Поверх` column). 13 doctor rows. Cells contain line breaks (`"Уварова\nОксана Алексеевна"`, `"Хирург - \nортопед"`, `"Зав. \nотделением"`), the cabinet is a number (`28`) or text (`"28 а"`), **every** hours cell and even the note cell are `"00:00 - 00:00"` (= no appointments; spaces around the hyphen). No formulas, merges or hyperlinks. The sheet `dimension` is `A1:I1048576`: styled empty rows up to the 1M-th row.
- That last fact is a real trap. SheetJS 0.20.3 `sheet_to_json(ws, { header: 1, defval: '' })` (the prototype's call) returns **1,048,576 rows in 7.5 s** for this very file. `read-excel-file` 9.3.20 returns 14 rows in 0.3 s. A naive port of the prototype would freeze the admin tab on the customer's own template.
- `npm view xlsx`: the registry still has only `0.18.5` (`npm audit`: 1 high; prototype pollution CVE-2023-30533 and ReDoS CVE-2024-22363, no fix on npm). SheetJS publishes newer builds on its own CDN (`https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz`, sha256 `8dc73fc3b00203e72d176e85b50938627c7b086e607c682e8d3c22c02bb99fe8`; `npm audit` clean; `xlsx-latest/` path is 404, so the version must be chosen by hand). `exceljs` 4.4.0: last release 2024-12, 21 MB unpacked, `npm audit`: 2 moderate (`uuid`), pulls `archiver`/`tmp`/`jszip`. `read-excel-file` 9.3.20 (MIT, released 2026-11-19, 0 vulnerabilities, 5.5 MB with deps, `fflate` + `saxen`) and `write-excel-file` 4.1.1 (MIT, 2026-06, 0 vulnerabilities, only `fflate`) are `.xlsx`-only.
- Constraints: 14 days one developer; VPS 2 GB; CSP `script-src 'self'` (ADR 0003); the player bundle must stay small; ARCHITECTURE: no business logic in routes, tenant wrapper, audit hook writes every successful POST; body limit 1 MB; 2000 doctors per organization; hours are 5 strings normalised by `dayHoursSchema`; text fields reject `UNSAFE_TEXT_RE`.

## Decisions

### 1. Where to parse: in the admin (browser), the server receives JSON only

- The admin reads the file, a lazy chunk with the Excel library turns it into a plain row list (`ImportRow[]`), and the server gets JSON. **The server never receives, stores or parses a binary file**: no `@fastify/multipart`, no zip/XML on the 2 GB VPS, no temp files, no memory spike, a zip bomb can only hang the uploader's own tab.
- The server still treats the JSON as hostile: it re-validates every row with the same shared schemas (`UNSAFE_TEXT_RE`, hours, lengths), re-derives the plan itself, and never trusts counts or ids from the client. The client never sends `organizationId`, doctor ids or floor ids; floors are referenced by **number** and resolved inside `tenantDb`.
- Roles: `admin` and `editor` only (`requireRole('admin','editor')`, viewer 403), same as the other doctor writes. CSRF: existing exact-Origin check (JSON + cookie, no new surface).
- Bundle: the library is imported only via dynamic `import()` from `apps/admin/src/features/schedule/excel/` (own chunk, loaded on the first click on "Імпорт"/"Експорт"; ADR 0003 section 4). `packages/shared` and `apps/player` never import it. The pure parts (cell cleaning, row building, export matrix) live in `packages/shared` without any Excel dependency, so they are unit-testable in Node and cost the player nothing (player imports only what it needs). Check: after `npm run build` the player `dist` must not contain `fflate`/`saxen` strings (a small test/script).
- CSP and Web Workers (corrected after review and a browser run under the production CSP): `fflate`'s browser build creates a `new Worker(blob:...)` for the async `unzip` (an entry of 512 KiB+ unpacked, e.g. a sheet of ~1900 rows) and the async `zip` (160 KB+; `write-excel-file` calls `zip()`), and the production CSP `default-src 'self'` has no `worker-src`, so this would break big files in production only. Decision, **without loosening the CSP**: `fflate` is aliased (Vite `resolve.alias` in `apps/admin/vite.config.ts`, the same alias plus `server.deps.inline` of both libraries in the root `vitest.config.ts`, so the tests run the same code) to `apps/admin/src/features/schedule/excel/fflate-sync.ts`. It re-exports `fflate/browser` and replaces only the callback `unzip`/`zip` with versions that run `unzipSync`/`zipSync` on the main thread (same signature, nothing in the libraries is patched). Inputs are capped (below), so the block is a few ms. The shim also enforces the entry limits inside `unzipSync`'s `filter`, before the buffer of the declared `originalSize` is allocated. Checks: the built admin chunks contain no `new Worker(` (`npm run check:bundles` fails otherwise), unit tests stub `globalThis.Worker` to throw while reading a 1900-row sheet and writing 1700 doctors, and Playwright under `default-src 'self'` imported 1800 rows, exported 1813 doctors (sheet 617 KB) and re-imported them with no Worker and no CSP violation. The one `script-src eval` report in the console comes from zod's `new Function('')` probe inside try/catch (existing, harmless). The export download uses a `Blob` + `<a download>`.
- Client-side guards before parsing (UX and own-tab protection, not a security boundary): extension `.xlsx` and magic bytes `PK\x03\x04`; size <= 2 MiB; a zip central-directory pre-check (`zip-guard.ts`) that reads the directory exactly like fflate (entry count at EOCD+8 must equal the one at +10, no zip64 locator or 0xFFFF/0xFFFFFFFF markers, disk numbers 0, the directory must end exactly at the EOCD), then limits: <= 200 entries, total declared uncompressed <= **8 MiB** (was 50 MiB: a 2000-row sheet is ~1 MB), one entry <= **3 MiB**, and an entry above 256 KiB may not inflate more than **100x**. The same limits run again per inflated entry in the `fflate` shim (second line, covers whatever the pre-check cannot see). A 2 MB file with a 30 MiB / 450k-row sheet is refused in ~40 ms without inflating (before: 15.9 s); the worst sheet that passes the limits (~3 MiB of near-empty rows) parses in ~0.4 s. The 5000-row check in `parseScheduleMatrix` runs first on the raw matrix, but the library has no row cap, so the real protection against a huge sheet is the byte limits above; only the first sheet is read; each cell string <= 1000 chars (longer: row error `cell_too_long`, no regex runs on it). Highly repetitive huge cells (1 MB of one character) now hit the ratio limit (`zip_unsafe`) first.

Rejected: server-side multipart parse (extra dependency, DoS surface on the VPS, ranges of limits and temp handling for no gain: all data is still validated on the server anyway); a mixed mode (more code).

### 2. Library: `read-excel-file` + `write-excel-file`, `.xlsx` only (deviation from CLAUDE.md)

| Option | Verdict |
|---|---|
| `xlsx` 0.18.5 from npm | no: known high CVEs, abandoned on npm |
| SheetJS 0.20.3 from the CDN tarball (pinned URL + lockfile integrity) | works and reads `.xls/.csv`, but: dependency outside the registry (deploy/`npm ci` depends on a third-party CDN), manual version discovery, 280 KB (mini) to 950 KB (full) chunk, and the prototype call pattern explodes on the real template (see Context). Kept as the fallback if a customer file needs `.xls` |
| `exceljs` 4.4.0 | heavy (21 MB, streaming/Node oriented), 2 moderate advisories, last release a year ago |
| `read-excel-file` + `write-excel-file` | chosen: MIT, registry, 0 advisories, small, reads only values (no formula evaluation), returns trimmed rows, active in 2026 |
| own zip + XML | no (shared strings, styles, dates, inline strings: needless risk in 14 days) |

- Pin **exact** versions (no caret): `read-excel-file@9.3.20`, `write-excel-file@4.1.1`, in `apps/admin` dependencies only. Use the `read-excel-file/universal` entry (no Worker of its own), never `node` (pulls `unzipper-esm`) and not `browser`. Their API changed between majors: the developer must check the installed README, not memory (v9: default export returns `[{ sheet, data }]`, v4: `writeExcelFile(sheetData).toBlob()`).
- Formats: **`.xlsx` only**. `.xls` (BIFF) and `.csv` (cp1251 vs UTF-8, `;` vs `,`) are dropped: the customer's template is `.xlsx`, a locked-in `.xls` parser is the main historic source of CVEs, and the "Copy for Excel" TSV covers quick pasting. A rejected extension gets the message "Підтримується лише файл .xlsx. Збережіть таблицю як «Книга Excel (.xlsx)»". Reconsider only on a customer complaint (then SheetJS from the CDN, new ADR).
- Records: update the CLAUDE.md stack line (pointer to this ADR) and add a line to `docs/PROGRESS.md` (project rule: stack change with a reason). Licences (MIT) are fine; the prototype README mentions SheetJS only for the prototype.

### 3. Import mode: preview, confirm, one transaction; merge by default

Two server calls, both stateless (the same rows are sent twice; no uploaded-file state on the server):

1. `POST /api/doctors/import/preview` — dry run, writes nothing.
2. `POST /api/doctors/import` — commit, one `$transaction` (Serializable, timeout 30 s; any serialization failure (adapter 40001, `P2034`, see `tx-errors.ts`) -> 409 `import_stale`).

Admin flow: choose file -> parse -> preview dialog "буде додано N, оновлено M, без змін U, видалено K, помилок E" (+ first 100 errors with row numbers, + the list of up to 50 doctors that would be deleted) -> "Імпортувати" (disabled while `errors > 0`) -> commit -> reload the table, announce the result in the live region.

**Matching** of file rows to existing doctors (inside the organization only):
- key = normalised ПІБ (NFC, lower-case with `toLocaleLowerCase('uk')`, all whitespace collapsed) ;
- pass 1: pair by (ПІБ, normalised spec); pass 2: among still unpaired rows, pair by ПІБ alone when exactly one file row and one existing doctor remain with that ПІБ (so a changed specialty is an update, not add+delete); several equal pairs are matched one to one in `sortOrder` order;
- two file rows with the same (ПІБ, spec) are a blocking error `duplicate_row` (rows N and M);
- cabinet is NOT part of the key (doctors move rooms).

**What an update changes**: `spec`, `name`, `cabinet`, `hours`, `note`, and `floorId` only when the file has a floor value for that row. **Never touched**: `id`, `translations`, `sortOrder` (on the same floor), `isOff` (except the marker below). Moving to another floor puts the doctor at the end of it (same rule as PATCH in 2.2). A row identical to the stored doctor counts as `unchanged` and is not written.
- New doctors: `translations = {}` (the English ПІБ is produced by `translit` at render time, not stored; the import never writes translations), `isOff = false`, appended in **file order** after `max(sortOrder)+1` of their floor (so the first fill preserves the Excel order).
- Doctors absent from the file: **kept** by default (merge). The checkbox "Видалити лікарів, яких немає у файлі" (`deleteMissing: true`, default off, shown with the exact count and names in the preview, plus a confirm dialog) turns the import into the prototype's "replace" semantics. Deleted doctors lose their translations: stated in the dialog text.
- `isOff`: a note that starts with `немає прийому` (case-insensitive, optionally followed by `. ` or `; ` and the real note) sets `isOff = true` and the rest becomes the note; export writes the same form, so the round trip is lossless. A file without the marker never switches `isOff` off (un-doing is done in the table).

**Floors.** The `Поверх` column is optional (SPEC 3.3).
- Column present: it must be at index 3 (right after `№ каб.`; the prototype shifted the weekday columns by one whenever it saw a floor header, so we make that explicit). The value is an integer (`^-?\d{1,6}$` after cleaning and then the range `IMPORT_LIMITS.floorMin..floorMax` = -99..999, one constant used by the client cleaner and the request schema, so `-100` is a row error `floor_invalid`, never a 400 for the whole request; "2", `2` and "2 поверх" -> error, not silent `1` as in the prototype). It is matched with `Floor.number` of the organization. An unknown number is a row error `floor_unknown` ("Поверх 7 не існує: додайте його в розділі «Поверхи»"); **the import never creates floors** (a floor needs a shelter address, CRUD is task 2.4). Empty cell in a present column = "no value".
- No value (column absent or empty cell): matched doctors keep their floor; new doctors go to floor number `1` if it exists, else the lowest-numbered floor (message in the preview: "Нових лікарів без поверху: N: їх буде додано на поверх X"). If the organization has no floors at all: commit and preview return 409 `no_floors`.

**Limits** (shared constants `IMPORT_LIMITS`): file 2 MiB; <= 5000 scanned rows; <= 2000 non-blank doctor rows in the file; the **resulting** count (existing + add - remove) <= `DOCTOR_LIMITS.perOrganization` (2000), else 409 `doctor_limit` (preview reports it in `summary.limitExceeded`); raw cell <= 1000 chars on the client and the server; field limits and `UNSAFE_TEXT_RE` from `DOCTOR_LIMITS`/the doctor schema, applied on the server per row.

Rejected: "replace everything" as the only mode (destroys translations, order, `isOff`); a server-stored import session with a file id (state to clean, no benefit); creating missing floors automatically (invented shelter data).

### 4. Column parsing rules (ported from the prototype, made strict)

Implemented once in `packages/shared/src/excel/` (pure functions over `unknown[][]`, used by the admin; the server re-validates the result):

- Header row: the first row among the first 30 with a cell matching `/піб|фио/i` (Cyrillic, case-insensitive; the template has `ФИО`, the export has `ПІБ`). Not found -> file error `header_not_found`: "Не знайдено рядок заголовка: потрібні колонки Лікар, ПІБ, № каб., (Поверх), Пн–Пт, Примітка".
- Layout is positional like the prototype: `0` Лікар (spec), `1` ПІБ, `2` № каб., `[3` Поверх if the header cell matches `/поверх|этаж/i`], then 5 weekday columns, then Примітка. Weekday headers are not interpreted (the template has full Russian names, the export short Ukrainian ones).
- Cleaning `cl()`: `String(v)`, `\s*-\s*\n\s*` -> `-` (hyphenated words broken by a line break: "Хирург - \nортопед" -> "Хирург-ортопед"), all `\s+` -> one space, trim. Numbers and floats are stringified (`28` -> "28"); a Date/boolean cell is an `invalid_cell` row error.
- Hours: `cl()`, then the first `\s*-\s*` -> en dash `–`; `0?0:00–0?0:00` -> `""` (no appointments); otherwise `normalizeDayHours` from the shared doctor schema (so "8:00 - 14:00" -> "08:00–14:00"); a value that does not normalise is a row error `hours_invalid` naming the weekday, e.g. "Рядок 5, Вт: «8-14» не схоже на години ГГ:ХХ–ГГ:ХХ". (The prototype passed garbage through; the board must not show it.)
- Note: `cl()`, then the same `00:00 - 00:00` -> `""` rule (the real template has it in the note column), then the `немає прийому` marker rule above.
- Rows: a row where all cells are empty is skipped silently; a row with content but an empty ПІБ is skipped with a **warning** `name_missing` (non-blocking, shown in the preview); an empty `Лікар` (spec) is an error `spec_missing` because the shared schema requires it; text that fails `UNSAFE_TEXT_RE` or a length limit is an error `field_invalid`. The sheet `Лист2/Лист3` are ignored; a file with zero valid rows is `empty_file`.
- **Errors do not crash the parse and do not partially import**: all row problems are collected (messages in Ukrainian with the 1-based **sheet** row number and column) and shown together; the commit is **all or nothing** and is refused while any error exists. Reason: with `deleteMissing` a skipped bad row would silently delete a real doctor, and partial imports are hard to reason about for the clinic staff; they fix the file and pick it again (they must do the same on the first fill anyway).
- Warnings (`name_missing`, "нових лікарів без поверху") never block.
- Expected result on the real template (becomes a test): header row 1, 13 rows, spec "Хирург-ортопед" / "Зав. отделением" / "Оторино-ларинголог", name "Уварова Оксана Алексеевна", cabinets "28", "28 а", all hours `""`, note `""`, floor `null`. The template is Russian: values are imported as written (no translation; that is the customer's content), only the structure is parsed.

### 5. Export in the same format

- Generated **in the admin** from data already loaded by `GET /api/doctors` and `GET /api/floors` (no new endpoint, no server load, same lazy chunk). The data goes through one pure `buildExportMatrix(doctors, floors)` in `packages/shared` (header + rows) used for both `.xlsx` and clipboard TSV.
- Columns: `Лікар | ПІБ | № каб. | Поверх | Пн | Вт | Ср | Чт | Пт | Примітка` (Ukrainian short headers as in the prototype's TSV; the floor column is always included so the file imports back with floors). Hours as stored (`08:00–14:00`), no appointments = empty cell. `isOff` is encoded in the note as `немає прийому[. <note>]` (decision 3). Translations are not exported. Order: floor number, then `sortOrder`.
- Formula injection: in `.xlsx` every value is written as an explicit **string-typed cell** (`type: String`; never `Formula`), which spreadsheet apps do not evaluate; the test inspects the produced zip and asserts no `<f>` and that cells are string-typed, and that `=1+1` or `@SUM(A1)` come back as text. The clipboard TSV is different (Excel parses pasted text): any cell starting with `=`, `+`, `-`, `@`, TAB or CR gets a leading `'` there, tabs/newlines inside values are replaced by a space. (No apostrophe in the `.xlsx`: it would be a visible character and break round trips of notes like `+380...`.)
- File name: `medtablo-schedule-YYYY-MM-DD.xlsx` (browser local date; no organization name, no personal data). Sheet name `Розклад`. Column widths and bold header are nice-to-have.
- Export is a read of data the user already sees: not journaled (same as `GET /api/doctors`).

### 6. API contract, schemas, errors, audit

Schemas in `packages/shared/src/schemas/doctor-import.ts` (one file, no side effects), types by `z.infer`. Shape (informative; the developer finalises names):

```ts
// request, shared by preview and commit
importRowSchema = z.object({
  row: z.number().int().min(1).max(1_048_576),          // sheet row number, for messages only
  spec: z.string().max(1000), name: z.string().max(1000), cabinet: z.string().max(1000),
  floor: z.number().int().min(-99).max(999).nullable(),  // null = no value
  hours: z.array(z.string().max(1000)).length(5),         // cleaned, may be invalid: the server reports it per row
  note: z.string().max(1000),
  isOff: z.boolean().nullable(),                          // marker found = true; null = not stated
}).strict();
doctorImportRequestSchema = z.object({
  rows: z.array(importRowSchema).min(1).max(IMPORT_LIMITS.rows),   // 2000
  deleteMissing: z.boolean().default(false),
  previewToken: z.string().length(64).optional(),                  // required by commit only
}).strict();

importIssueSchema = z.object({ row: z.number().int().nullable(), field: z.string().optional(),
  code: z.enum([...]), message: z.string() });                      // message: Ukrainian
importSummarySchema = z.object({ total, add, update, unchanged, remove, errors, warnings: z.number().int(),
  limitExceeded: z.boolean() });
doctorImportPreviewResponseSchema = z.object({ previewToken: z.string(), summary: importSummarySchema,
  errors: z.array(importIssueSchema).max(100), warnings: z.array(importIssueSchema).max(100),
  issuesTruncated: z.boolean(), removed: z.array(z.object({ id: z.string(), name: z.string(), spec: z.string() })).max(50) });
doctorImportResultSchema = z.object({ add, update, unchanged, remove: z.number().int() });  // commit, 200
```

- Per-row problems are **not** a 400 for the whole body: the body is validated structurally (strict, caps), each row then goes through the shared doctor field rules and becomes an `importIssue`. Preview is always 200 with the issues; commit with issues is 409 `import_has_errors`.
- `previewToken` = SHA-256 of the sorted `id:updatedAt` list of the organization's doctors plus floor `id:number`. Commit recomputes it inside the transaction; mismatch (someone edited meanwhile) -> 409 `import_stale` ("Розклад змінився, повторіть імпорт"). The commit re-derives the whole plan from `rows`; the token only guards staleness. It is deliberately a function of the database state only, not of the uploaded rows or `deleteMissing`: a stale or foreign token can only fail with 409, it cannot make the commit apply anything other than the plan re-derived from the rows the same request carries, and the actor has the same authority as `DELETE /api/doctors/:id`. After `import_stale` the client re-previews; if deletions were confirmed and the number of doctors to delete changed, the confirmation is asked again.
- Error codes (uniform `{ error: { code, message } }`): 400 `validation_error` (structure/caps), 401, 403, 409 `import_has_errors`, `import_stale`, `doctor_limit`, `no_floors`, 413 `payload_too_large` (route `bodyLimit` raised to 2 MiB for these two routes only, global stays 1 MiB; `requireRole` runs in `onRequest`, i.e. before the body is read, so an anonymous caller gets 401 for a 3 MiB body without it being parsed; the per-user limiter needs the user, so it stays in `preHandler`), 429 `too_many_requests`. Row/file issue codes: `header_not_found`, `empty_file`, `cell_too_long`, `invalid_cell`, `name_missing`, `spec_missing`, `field_invalid`, `hours_invalid`, `floor_invalid`, `floor_unknown`, `duplicate_row`. A row with `isOff: false` is a 400 `validation_error` (the field is `true | null`; the client never sends `false`). Issue messages are built in one place (`issue()` in `messages.ts`: "Рядок N: <text>"), and `hours_invalid` never echoes the cell value (bidi/control characters).
- Layers: `routes` (HTTP + Zod only) -> `apps/server/src/doctors/import-service.ts` (matching, plan, token, no Fastify) -> `repo` calls through `tenantDb`. The service takes the scoped client; it reads only the caller's doctors and floors, so another organization's data can never be matched.
- Rate limit: `@fastify/rate-limit` registered for the import routes only, **10 per minute per user id** (`keyGenerator: req.auth.user.id`), 429 text as in auth.
- Audit (counters only, never names/notes/cells): preview `{ entity: 'doctor-import', action: 'import-preview', details: { total, add, update, unchanged, remove, errors, deleteMissing } }`; commit `action: 'import'` with the same counters. The generic hook would otherwise record the preview as a `create`, so both handlers always set `req.audit`.
- Routes are static (`/api/doctors/import...`) and are registered before `/api/doctors/:id`-style routes as `reorder` is (there is no POST `:id`, so no clash).
- Secrets/PII: the request holds doctors' names (already workplace data, not patients). They are not logged: pino already drops bodies; do not add request-body logging.

### 7. Tests (what "done" means)

Shared (Node, Vitest): `cl`/hours/note/floor/header detection with table-driven cases; the real template through the library to `ImportRow[]` (the 13 expectations in section 4, first-sheet only, 1M-row `dimension` finishes in < 2 s and yields 13 rows); the template's `00:00 - 00:00` in hours and in note; header in Ukrainian and Russian; floor column present/absent/at the wrong index/non-integer; `buildExportMatrix` then export then re-parse equals the original (round trip incl. `isOff`, en dash hours, floor); TSV escaping of `= + - @ \t`.
Evil files (generated in the test with `fflate`, `fflate` added as an explicit devDependency): not a zip, empty file, `.xlsx` extension with `.xls`/`.csv` content, 0-byte, > 2 MiB, zip bomb (about 1 GB of zeros compressed) rejected by `zip-guard` without inflating, a sheet with 100k filled rows (`too many rows`), a cell with 1 MB text (`cell_too_long`, no hang), formulas/`=cmd|...` cell values and hyperlinks (read as plain text, never evaluated, stored as text), macro file `.xlsm` renamed (rejected or parsed as data only; no execution is possible), cells with bidi/zero-width characters (`field_invalid`), a Date cell. Each: file-level error, no crash, UI stays usable.
Server integration (real test DB): preview vs commit counters equal; merge keeps `translations`, `isOff`, `sortOrder`, ids; `deleteMissing` deletes; changed spec still matches by ПІБ; duplicate rows -> `duplicate_row`; unknown floor -> issue and commit 409 `import_has_errors` with nothing written (rollback checked); no-floors -> 409; 2000 limit counted on the result (existing + add - remove); stale token -> 409 `import_stale` after a concurrent PATCH; viewer 403, anonymous 401, wrong Origin 403; rate limit 429 on the 11th call; oversize body 413; **isolation**: two organizations, the same ПІБ in both, importing into A never reads/changes B (also floor numbers resolved only in A), a floor number that exists only in B is `floor_unknown` for A; audit rows contain counters only (assert that no row text appears in `AuditLog.details`).
Admin (jsdom): import dialog states (parse error, preview with errors disables the button, success announces counts, `deleteMissing` confirm dialog), export button creates a download, keyboard and focus order; lazy chunk not loaded on the schedule tab until the click.
E2E (Playwright, with the Day 2/3 milestone): import the real template, see 13 doctors, export, re-import the exported file and see `0 added, 0 updated, 13 unchanged`.

## Consequences

- No new server dependency, no file handling on the server; the server load of an import is one JSON body of up to 2 MiB and one transaction. Cost: the parser lives in the browser, so the server cannot distinguish a real Excel file from hand-made JSON; this is fine because all data is validated server-side anyway and only authenticated admin/editor can call it.
- The admin gets two new dependencies (~100-300 KB min in a lazy chunk, to measure) pinned exactly; deviation from CLAUDE.md recorded. `.xls` and `.csv` are not accepted (prototype accepted them).
- Matching by ПІБ is a heuristic: a doctor renamed in the file (marriage, typo fix) becomes add (+ remove only with `deleteMissing`); translations of the old record are kept unless it is removed. Accepted and documented in the dialog hint.
- Translations are never imported or exported; the English name relies on `translit` at render time (to be confirmed by the board tasks 4.x: if the player state needs stored `translations.en.name`, a post-import fill belongs to the translations endpoint, not here).
- The customer's template is Russian (headers and data). The board and admin are Ukrainian: a question for the customer is whether they will provide a Ukrainian schedule (QUESTIONS candidate, non-blocking).

## Risks

- `read-excel-file` is a one-maintainer library with an API that changed across majors: pin exactly, keep the library behind one adapter (`excel/readSheet.ts`, `excel/writeSheet.ts`) so swapping to SheetJS-from-CDN is a one-file change.
- Excel files saved by other tools (shared strings with rich text, inline strings, number-formatted hours that turn into dates/serials): the real template is covered, other variants only by the generated fixtures; a time-typed cell is reported as `invalid_cell`, not guessed.
- The preview token does not protect against two simultaneous commits with identical state; Serializable + the token check inside the transaction does (one of them gets `import_stale`).
- Main-thread parsing of the largest allowed file (2 MiB, 2000 rows) may stall a weak admin PC for a moment; measure in the e2e, move to a worker only if it exceeds ~1 s (would need `worker-src` in CSP, so avoid; with the byte limits the worst allowed sheet parses in ~0.4 s in Node).
- `createMany` through the tenant extension must be checked for `organizationId` injection; if not covered, create rows one by one inside the transaction (<= 2000).

## Implementation checklist (developer; ui-designer for the dialog; database-engineer not needed, no schema change)

1. `packages/shared`: `IMPORT_LIMITS`, `schemas/doctor-import.ts`, `src/excel/` (`cleanCell`, `parseScheduleMatrix(matrix) -> { rows, issues }`, `buildExportMatrix`, `toTsv`), exports in `index.ts`, unit tests incl. table-driven cleaning cases (tests first). No Excel library here.
2. Install exact versions in `apps/admin`: `read-excel-file@9.3.20`, `write-excel-file@4.1.1`; `fflate` as devDependency for fixtures; `npm audit --omit=dev` stays clean; note the deviation in `docs/PROGRESS.md` and the CLAUDE.md stack line (done with this ADR).
3. `apps/admin/src/features/schedule/excel/`: `zip-guard.ts`, `readSheet.ts` (adapter, dynamic import, first sheet only), `writeSheet.ts` (string-typed cells, Blob download, file name), `clipboard.ts`; real-template test; evil-file tests.
4. Server: `apps/server/src/doctors/import-service.ts` (match, plan, token, commit in Serializable transaction, floor resolution by number via `tenantDb`), `import-routes.ts` (two POST routes, `requireRole('admin','editor')`, route `bodyLimit` 2 MiB, per-user rate limit, `req.audit`), register next to `doctors/routes.ts`; integration tests incl. isolation and rollback.
5. `apps/admin`: `api/doctorImport.ts` (shared schemas), `ImportDialog` (steps: choose file, preview with counts/issues/removal list, confirm; focus trap, live region, `role="alert"` for errors; `deleteMissing` checkbox with its own confirm), buttons "Імпорт з Excel", "Експорт", "Копіювати для Excel" in the schedule toolbar (hidden for viewer), strings in `i18n/uk.ts`.
6. Player bundle check (no `fflate`/`saxen` in `apps/player/dist`), `npx madge --circular`, `npm run check`, `npm run build`, browser check of import/export under the production CSP.
7. Docs: add a short "Excel import (task 2.3)" paragraph to `docs/ARCHITECTURE.md` after implementation (API, limits), and a SECURITY note (client-side parse, server re-validation, formula-injection rule). Reviews: `code-reviewer`, `test-engineer`, `security-auditor` (file handling, injection), `accessibility-auditor` (dialog).

## Review fixes (task 2.3, after code-review / security / accessibility review)

- Workers and limits: see Decisions (CSP bullet, client guards). Deviation from the first version of this ADR: "no Web Workers" was wrong; fixed by the `fflate` alias, not by `worker-src`.
- Player bundle: `packages/shared/package.json` has `"sideEffects": false`; the player build went from 229.38 kB (71.48 kB gzip) to 140.39 kB (45.72 kB gzip) because unused schemas are no longer retained. The `excel/` code stays out of the player; `npm run check:bundles` (now also run on `apps/admin/dist` for `new Worker(`) is the barrier.
- Dialog behaviour: one `useFocusTrap` hook (Tab / Shift+Tab also from the dialog container, Esc, `inert` on everything outside the dialog's DOM branch, focus restore) is shared by `ImportDialog` and `ConfirmDialog`. When nothing would be deleted ("delete missing" with 0 doctors to remove) there is no confirmation, only a calm note.
- `planImport` is split into `loadState`, `collectItems`, `matchItems`, `buildChanges`; `parseScheduleMatrix` into `findHeader`, `readRow`, `buildRow`, `summarize`. Behaviour and tests unchanged.

**Update (2.3 final review): P2028.** Prisma P2028 covers a closed transaction, an exceeded `timeout` and an exceeded `maxWait`. They are distinguished by the error message (the only reliable discriminator; `meta` is empty for `maxWait` and closed). Closed transaction -> 409 (a conflict aftermath); `timeout` and `maxWait` -> 503 `busy` + `Retry-After` like P2024, because retrying later is the right client action and a 409 would hide overload. If a future Prisma changes the wording, an unrecognised P2028 falls back to 409 (safe: the client re-reads and retries).
