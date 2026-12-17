# ADR 0034: `migrate-existing-org`, moving a pre-platform clinic into the platform model

Date: 2026-12-15. Status: accepted (task R2.4, in the code: `apps/server/src/migrate-existing-org*.ts`, operations in `docs/UPGRADE_PLATFORM.md` step 9,
`docs/CLI.md`). Builds on ADR 0017 ("an organization without any entitlement stays unlimited"), 0019, 0021, 0030. Gives P1.3 its meaning (ADR 0031).

## Decision

- A CLI, not a migration: the data step needs the owner's choice of limits and options and must be repeatable per clinic. SQL migrations stay
  additive and schema-only (the only data migration is the idempotent branch backfill of ADR 0030).
- Per clinic WITHOUT any `medical` access (a closed one counts as "has"): create the first branch when none exists (named like the clinic), give
  it to every floor and doctor with `branchId IS NULL`, grant one `medical` access (active, `no_subscription`, no end date, limits and options
  from flags with defaults `screens 50, branches 5, users 50`, all options), write one journal row (`actorType system`, `platform.migrate_existing_org`).
- Safety: ONE serializable transaction; a before/after fingerprint (count and SHA-256 of every row except `branchId`) of Organization, Floor,
  Doctor, Screen, User, Language, Settings; any difference rolls everything back. `--dry-run` writes nothing; a write needs `--confirm` and an
  explicit `--org` or `--all`; flags are strict and values are never echoed.
- Not done: Zone/ScheduleItem conversion and a data rollback script (nothing is converted, ADR 0031). A rollback is deleting the access row and
  the branch by hand or restoring the pre-upgrade dump (`UPGRADE_PLATFORM.md` step 1).
- The raw SQL (`$queryRawUnsafe`, `$executeRaw`) runs on the unscoped client from the CLI process only; table names come from a constant list and
  the organization id is a bound parameter.
