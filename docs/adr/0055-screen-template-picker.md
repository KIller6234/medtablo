# ADR 0055: screen template picker in the constructor (СФ-9)

Date: 2026-12-24. Status: accepted (2026-12-24; the two open questions of `docs/QUESTIONS.md`, section "Вибір шаблону екрана", are built with the recommended answers: alerts stay tied to the access of `medical`, the preview is also open for a product without access; the owner may still change either).
Builds on ADR 0051-0054 (sector templates, `Screen.template` and its four target columns), 0030/0041 (branches, branch-limited users), 0021 (access modes), 0035 (module boundaries).

## Context

СФ-9 and the clarification of 2026-12-11 say that education, sport, culture and transport are **additional board templates in the constructor**, not separate modules. The data side already works that way: one `Screen` row, `template` (`medical | education | sport | culture | transport`) and one nullable target per template (`floorId`, `eduGroupId`, `sportVenueId`, `cultureVenueId`, `transportStopId`), DB CHECKs, one `PATCH /api/screens/:id` (`screenPatchSchema` takes all of them, every field optional), `screen-service.ts` with a chain of four patchers that check the target (own organization, own branch for a limited user КК-6), clear the targets of the other templates and keep the target when the same template is saved again; `routes.ts` asks `assertProductAccess(..., 'write')` for the product named by `template` or by a target.

The cabinet side does not: the common tab "Екрани" (`features/screens`, `ScreenEditRow`: name + floor) knows only the medical board. To bind a screen to a template the operator has to open the tab of each product and use a shared `ScreenBindingTable` there, and each table shows a screen of another sector as a disabled "other board". A clinic that has two products sees two tables for the same screens; a screen that was bound by mistake is found only by opening the tabs one by one; there is no way to see how a template looks before binding it.

Constraints: one developer, no migration if avoidable, the player and the alert path must not change, the roles and the branch rules stay on the server.

## Options

**A. One "screen constructor" in the common tab "Екрани"** (the template, then its target). The product tabs lose their binding tables. Options of the template list come from `GET /api/access` (`education|sport|culture|transport: true`; medical is the base product). Server: no change of the contract.
**B. Keep the four product tabs** and add only a shared read-only column "Вигляд" in "Екрани". Cheapest, but it keeps four places to change one thing, and the new column would be a second source of the truth about what a screen shows. Fifth sector = a fifth table again.
**C. A new top-level tab "Конструктор"** with a visual editor of the layout. The owner's text says "вибір шаблону вигляду", not a layout editor; the layouts are fixed per template (ADR 0051-0054). It is a different, bigger feature (blocks, drag-and-drop are listed as deferred).

## Decision: A

### 1. The place and the flow

`ScreenEditRow` (the edit panel of a screen in "Екрани") gets a second step of the same panel, no new page: **"Вигляд табло"**: a `select` of templates, then a `select` of the target whose label and list follow the template (Поверх / Група / Зал / Зал / Зупинка; the last option "Усі ..." exactly as now). Name, floor, template and target are saved by **one** `PATCH` (`name`, `floorId`, `template`, `<target>Id`): the existing schema and `patchScreen` already do it in one transaction. The floor `select` **stays for every template** (the shelter of the alert comes from the floor, the cache key `S|C|T|E<floor>:...` includes it).
The "Усі ..." option of a sector target is hidden for a branch-limited account (as "Усі поверхи" is now: the `allFloors` prop), because the server answers 403 `branch_forbidden` to it.
A new screen is paired as now (code, name, floor) and starts as `medical`; the template is chosen afterwards in the same panel (a second field in the pair dialog is a possible later step, not needed: a paired screen with no access to a template would show a code-free board anyway).

### 2. Which templates are offered (rights)

- `medical`: always offered (the base product; `CLIENT_PRODUCT`).
- A sector template is offered when `GET /api/access` has the flag for it (open access: not `none`, not `closed`; `not_started` of a first access counts as open, as for the tabs). The flag is only a hint for the menu: the server decides (`assertProductAccess(... 'write')` on every PATCH with that template or target).
- A screen whose **current** template's product is now `closed` (or has no access) is shown with that template as a read-only value with the note "Доступ до продукту завершено"; the operator may switch it to an offered template or to medical, but cannot save the same template again. The board of such a screen shows "Розклад недоступний" (the `noAccess` text of the sector; `<product>: null` in the state, ADR 0051-0054; "Доступ завершено" is only for a closed `medical`, ADR 0021); the screen is not reset automatically, so a renewed access brings the board back with its target intact.
- Roles: admin and editor change a screen (as now); viewer sees the constructor read-only. Branch-limited accounts: only targets of their branches, never "all" (server: 403/404 as now). A returning client's `not_started` product and a `suspended` one: the server refuses the write (403 `access_not_started`/`access_suspended`), the form shows the server message beside the field and keeps the choice.
- The target list of a template is loaded **when the template is chosen** from that product's own list route (read access needed; a read failure is an alert with retry in the panel, the Save button stays off). No new route.

### 3. What happens to a screen when the template changes

Already enforced by `screen-service.ts` and the CHECKs, and now the documented rule: the target of every other template is set to NULL in the same write; a target of a template that is not the new one is refused (`400 validation_error`); saving the same template without a target keeps the target. The UI mirrors this: changing the template resets the target select to "choose" (not to "all": "all" must be a conscious choice), and Save is disabled until the target is chosen. Alert (including the siren and the closed-access exception), languages, ticker, brand, offline cache and the realtime push are **the same for every template** and are not touched: the player state is rebuilt for the new key and the screen's open socket is told to refresh. Old screens have `template = medical` by default (the column default), so nothing needs migration or backfill.

### 4. Migration

**None.** Every column and CHECK exists (ADR 0051-0054). `screenPatchSchema` is unchanged. A small test pins that the four sector patchers keep working in a chain (a template change in one request clears three other targets); if the chain is later refactored into one table-driven function (`SECTOR_TARGETS`), it is a code-only change and a separate task.

### 5. Preview of a template (no write)

The operator must see the template before binding it. **Decision:** a static demo preview, **client side, from shared demo data**, opened in a **new tab** (a link `target=_blank rel=noopener`) at `/?preview=<template>&theme=<blue|green|contrast>&lang=<uk|en>` of the player bundle.
- Why not an iframe in the admin: the server sends `frame-ancestors 'none'` everywhere (`security-headers.ts`); loosening it for one path is possible but it is a security change for little gain. A new tab also shows the board at real size (the board is made for 43").
- Why demo data and not the clinic's data: it must work for an empty clinic, for a viewer, for a product not yet filled, and it must not read or cache anything of the tenant. No server call is made: the preview is **never** a screen, it has no token, no WebSocket, no heartbeat, no service worker registration, no IndexedDB write.
- How: `packages/shared/src/products/<p>/demo.ts` already holds demo rows for the seeds. Add `buildPreviewState(template, now)` in shared (pure, a fixed instant so a test can pin it) that returns a full `PlayerState` for the template (medical from the prototype's 13 doctors). The player reads `?preview=` in `main` **before** the shell starts, renders the same board component with the built state and a visible fixed banner "ПЕРЕГЛЯД - демо-дані, не ваш розклад" (in the bottom strip, never over the board, no `role=status`: it does not change), and a stable Ukrainian tab title "ПЕРЕГЛЯД: <шаблон> — МедТабло". An alert preview ("Тест жовтий") is not part of this; the test mode of the alerts stays where it is.
- Cost: the lazy chunks already exist; the preview adds a small shared module (demo data goes only into the preview entry, never into the main entry; `scripts/check-player-bundle.mjs` gets a marker so the main entry limit of 116 KB is not crossed).
- The link opens only when the template is chosen in the select; the preview of a template the clinic has no access to is **also allowed** (it is demo data and sells the product); the owner may forbid it (question 2).

### 6. Product tabs

Their "Екрани" cards (`features/{education,sport,culture,transport}/ScreensSection.tsx`) are replaced by one line with a link to "Екрани" (so an operator who knows the old place finds the new one). `ScreenBindingTable` and its texts are removed after the constructor is done and tested; the four `*.screens.*` locale groups go with it. Nothing else in the product tabs changes.

## Consequences

- One place and one component for the choice; a fifth sector costs one entry in a table of templates (label, access flag, target list loader, target column), not a new table in a new tab.
- The server contract, the schema and the data are unchanged: the risk is in the cabinet only. Server tests are added, not rewritten.
- The cabinet loads up to four small target lists on demand instead of at once.
- Preview needs a pure builder per template in `packages/shared` (the largest part of the work); the demo state must stay valid for `playerStateSchema` (a test parses it).
- The product access `closed` on a sector product does not stop alerts: alerts follow the access of `medical` (ADR 0021, `alert-gate.ts` reads `CLIENT_PRODUCT`). See question 1.

## Deferred

A template field in the pair dialog; preview of the clinic's own data (server-built, read only, would be `GET /api/screens/:id/preview`); in-dialog iframe preview; a layout editor (blocks, order); bulk change of the template for a screen group (`BulkBar` could get it later, one PATCH per screen).

## Implementation notes (2026-12-24)

- Cabinet: `features/screens/templates.ts` is the table of templates (label, access flag, target column, list loader); `useTemplateTargets` loads a list only for a chosen sector template that can be saved (no request for a locked or a closed one); `TemplateFields` is the block "Вигляд табло"; `ScreenEditRow` owns the values and blocks Save (`aria-disabled`) until the target is chosen and loaded. A template without access is listed in a separate group "Немає доступу (лише перегляд)": it can be previewed, never saved. The table of screens got a column "Табло" (the template of each screen), which is also the read-only view of a viewer.
- The template (with its target) goes into the PATCH only when one of them changed; a target alone is never sent (the server would skip the access check of "all"). A closed product keeps its template as a value: name and floor can still be saved, the template is not written again.
- Preview address: `/?preview=<template>&theme=<blue|green|contrast>&lang=<uk|en>` (the theme ids of the board, not 1|2|3; no `lang` = the demo rotation uk/en). `main.tsx` decides before the shell starts; the preview (`apps/player/src/preview`) and the demo data are one lazy chunk (`previewEntry-*.js` + `.css`, 5.5 KB gzip), which the service worker does NOT precache (`lazy` in the `sw.js` config: cached on first request, cache first after). The banner texts are in `packages/shared/src/preview/texts.ts`, the tab title and the load error (needed before the chunk) in `title.ts`. `buildPreviewState` and the demo rows live in `packages/shared/src/preview`; the list of template names is a separate small module so that the entry never pulls the demo data.
- Player budget (`scripts/check-player-bundle.mjs`), measured 2026-12-24: main part 114.1 KB (limit 116 KB, unchanged); everything the worker precaches (the dist without the preview chunk) 141.6 KB, limit 144 KB (was 142); the preview chunk on its own 5.5 KB, limit 7 KB. The script also checks that `sw.js`/`sw-kill.js` list the chunk in `lazy` and not in `precache`. The transport zod schemas are not in the chunk (`TRANSPORT_LIMITS` from `limits.ts`). New markers keep the demo data out of the main part.
- Branches of the tariff (review S1): the PATCH of a screen checks the product access with the **resolved branch of the screen** (`screen.branchId`, NULL = the first branch) and the branch of the target row (hall, stop, group); an entitlement with `branchIds` that excludes it gives 403 `branch_not_allowed`. Tests in `screens.template-switch.test.ts`.
- The base template (review S2): switching a screen back to `medical` is NOT checked against the medical access in the route on purpose: medical is the base product of every client and the global read-only hook (`access-mode.ts`, ADR 0021) already refuses every write of a `closed`/`suspended`/not-started medical access before the route runs; a test pins that a suspended medical access refuses the way back.
- `VITE_PLAYER_ORIGIN` (review S3) is development only: `previewUrl` ignores it in a production build (`import.meta.env.PROD`), so it cannot be baked into the shipped cabinet; the link is then relative to the same origin.
- Accessibility (review M1-M4): one permanent `role=status` in the panel announces the chosen template, the restored target and the loaded list; a blocked Save points at the reason (`aria-describedby`) and on a click puts it on the field and focuses it; the retry keeps the box and moves the focus to the list; view-only options carry the suffix.
- The server and the schema are unchanged; `apps/server/src/screens/screens.template-switch.test.ts` pins the rules this feature relies on.
- The board of a screen whose sector product is closed shows "Розклад недоступний" (the texts of each sector, `noAccess`), not "Доступ завершено": that sentence belongs to the closed `medical` access (ADR 0021). The cabinet says "Доступ до продукту завершено" beside the template.
- Product tabs: the section "Екрани" is one line with a link to `#/screens`; `ScreenBindingTable`, the four cards and their `*.screens.*` texts are removed.
