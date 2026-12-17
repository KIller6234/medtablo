# ADR 0031: Floor and Doctor stay the model of the `medical` product; Zone and ScheduleItem are deferred

Date: 2026-12-15. Status: accepted (architect's recommendation for the Milestone "Етап 1"; the owner confirms by closing P1.3/P1.4).
Builds on ADR 0017 (platform MVP, "out: Branch, Zone, ScheduleItem"), 0019 (`Branch`), 0030 (branch on floors and doctors).
Rewrites the plan in `docs/platform/ARCHITECTURE.md` ("Floor becomes Zone", "Doctor moves to ScheduleItem") for v2.1.

## Context

`docs/platform/ARCHITECTURE.md` planned `Zone` (was `Floor`) and `ScheduleItem` (was `Doctor`, `productCode`, `data` JSONB). Neither exists in
`schema.prisma` or code. What exists instead: `Branch`, `Floor.branchId`, `Doctor.branchId` (ADR 0030), `Screen.branchId`, the CLI
`migrate-existing-org` (ADR 0034). The player, Excel import, translations, ticker zones, shelter list and the queue matching all read `Floor`
and `Doctor` directly. Only one product (`medical`) is on sale; the other four are `draft`.

## Decision

1. **For v2.1 (stage 1) P1.3 means exactly what R2.4 did**: organization + first branch + `branchId` on floors and doctors + a `medical`
   access without subscription. No table is renamed, no row is moved, nothing is rewritten. P1.3 can be closed with that wording
   (the rollback script of data is not needed: nothing is converted; the CLI is one serializable transaction and `--dry-run` exists).
2. **`Zone` and `ScheduleItem` are NOT created now.** A rename of `Floor` and `Doctor` touches about 270 imports of the shared contract, the
   player cache (IndexedDB schema of boards already in the field), Excel, the tenant model lists and every e2e test, and gives the customer
   nothing visible. P1.4 stays open and is re-planned inside stage 3 (templates), see below.
3. **When a second product needs a schedule, add, do not convert**: a new table `ScheduleItem(id, organizationId, branchId, productCode, zoneId?,
   data JSONB, translations, sortOrder, isOff)` next to `Doctor`, with the field schema in `packages/shared/src/products/<code>/`. The player
   state gets a product-specific block (`schedule` by `productCode`); the `medical` block keeps today's `doctors`/`floor`. `Doctor` is moved into
   `ScheduleItem` only if a later ADR shows the two code paths cost more than one migration (a copy migration with a before/after test on a pilot
   copy, `Doctor` kept read-only for one release).
4. **Sequence for the future work** (each step one additive migration, one task, rehearsal as in `UPGRADE_PLATFORM.md` step 5):
   R2.3b (floor number per branch, below) -> `ScheduleItem` + `products/medical` field schema (P1.4, no behaviour change, screenshots equal) ->
   templates (R3.2) -> a second product through `ScheduleItem` only.
5. **Floor number per branch (R2.3b).** Recommended: replace `@@unique([organizationId, number])` by two partial unique indexes written in the
   migration (precedent: `Entitlement_open_key`): `(organizationId, branchId, number) WHERE branchId IS NOT NULL` and `(organizationId, number)
   WHERE branchId IS NULL`; Prisma cannot express them, so the schema keeps a comment and the isolation test checks the index names. Order: new
   indexes first, old unique second (two migrations, as planned). Before that, `branch.create` in the platform must give the NULL rows of the
   organization to the new branch when it is the first one (same transaction), so a NULL row never coexists with a numbered branch row in the
   normal flow (the run-time "NULL = first branch" rule of ADR 0030 stays as a safety net). PostgreSQL 16 `NULLS NOT DISTINCT` is the alternative
   when partial indexes are not wanted: it makes NULL rows collide with each other, but not with the first branch, so it does not remove the
   need for the step above. Requires the owner's decision (QUESTIONS) before `VITE_SWITCHER` is switched on.

## Consequences

- Cheap and safe for the 14-day budget and for the pilot. Cost: two domain vocabularies (platform: branch, product; clinic: floor, doctor) until
  stage 3; the superadmin shows "поверх" and "лікар" only inside the `medical` product.
- A second product cannot be launched on `Doctor`: it must wait for step 3 above. Stage 2 (billing, landing) does not need it.
