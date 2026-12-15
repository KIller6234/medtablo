# ADR 0030: floors and doctors belong to a branch

Date: 2026-12-15. Status: accepted. Task: R2.3 (PLAN-PLATFORM P1.16b, QUESTIONS items 17-19).
Builds on ADR 0017/0019 (`Branch`, `Screen.branchId`), ADR 0021 (the switcher). The iframe ADR is 0029.

## Decisions

1. **Columns.** `Floor.branchId` and `Doctor.branchId`, nullable, no default. Foreign key on `(branchId, organizationId)` to
   `Branch(id, organizationId)` (the same composite key `Screen` uses), `ON DELETE RESTRICT`: a branch that still has floors or doctors
   cannot be deleted, and a row can only point at a branch of its own organization (a database guarantee, not only a check in the code).
   Indexes `(organizationId, branchId)`. Additive migration only.
2. **Backfill is a separate migration** (`..._floor_doctor_branch_backfill`): rows with `branchId IS NULL` get the oldest branch of their
   organization (`createdAt`, then `id`); a doctor follows its floor. Idempotent (touches only NULL rows). An organization WITHOUT a branch
   is not given one: nothing is created silently; its rows stay NULL and are shown unfiltered.
3. **"First branch" rule at run time.** A row with `branchId = NULL` counts as belonging to the first (oldest) branch of its organization.
   So a clinic that gets its first branch AFTER it has data, or a row written by a path that does not know branches (seed, CLI), never
   disappears from the cabinet.
4. **Active branch of a request.** The cabinet sends the choice of the switcher in the header `X-Branch-Id` (floors and doctors calls
   only). The server validates it against `Branch` of the organization of the SESSION (the tenant client): an id of another organization,
   an unknown id, a non-string or an id over 64 characters is `400 branch_not_found`; an organization with no branches refuses any id.
   No header (the switcher is off in production, or a script) = the first branch. An organization without branches is not filtered.
5. **What the active branch does.** Lists of floors and doctors, create (the row gets the active branch; a doctor takes the branch of its
   floor), edit, delete, reorder and the Excel import (floors are resolved by number inside the branch, matching and "remove missing" never
   reach another branch, the preview token includes the branch) all work inside the active branch; a row of another branch is 404 for edit
   and delete, and a floor of another branch is `400 floor_not_found` for a doctor. The Excel export is the list the cabinet shows, so it
   contains the active branch. The doctor limit stays per organization.
6. **The board does not move.** A screen is bound to a floor (or to all floors); `/api/player/state` does not read `branchId` and does not
   depend on the cabinet's choice. A screen without a floor shows every floor of the organization, all branches included (as before).
7. **The switcher has no "all branches" entry.** Data always belongs to one branch, so the server answers with a selected branch (the saved
   one if valid, else the oldest) and the cabinet re-mounts the open tab when it changes.
8. **Not done here.** Rights of a user to separate branches (КК-6, P2.8); moving a floor between branches; `VITE_SWITCHER` stays off in
   production until the owner has checked everything.

9. **Screens are a setting of the whole clinic.** A screen may be bound to a floor of ANY branch of its organization: the screens panel
   and its forms read the floors of the whole clinic (no `X-Branch-Id`), the server does not narrow screens by branch (`assertFloor` for
   screens is called without an active branch), and the list of screens is not filtered. The same holds for the ticker zones (a clinic
   setting): the ticker panel lists the floors of the whole clinic, so a zone on a floor of another branch is never pruned.
10. **The access limits the branches.** If the open access of the clinic (`Entitlement.branchIds`) names branches, a header with a branch
    outside the set is refused like an unknown one (400 `branch_not_found`), and the default (no header) is the first branch of the set;
    an empty set means every branch. A set that names no existing branch gives access to no branch. An unassigned (NULL) row still belongs
    to the oldest branch of the organization, so a user limited to another branch does not see it. The switcher picks the same default.

## Known limits

- The floor number stays unique in the organization (`@@unique([organizationId, number])`), not per branch: two branches of one clinic
  cannot both have a floor 1 yet (PLAN R2.3b: needs the owner's decision, before `VITE_SWITCHER` is switched on). The cabinet says on 409 that
  the number is taken in the clinic (another branch included).
- Rights of a USER to separate branches (КК-6, P2.8) are still not done. The access (entitlement) limit of item 10 does work.
- Production without `VITE_SWITCHER`: a clinic with several branches sees and writes only the first branch in the cabinet.
