-- ADR 0030 (R2.3): backfill of Floor.branchId and Doctor.branchId, a separate step from the schema
-- change. Safe to run again: only rows that still have NULL are touched, and a second run changes
-- nothing. The "first" branch of an organization is the oldest one (createdAt, then id), the same
-- rule the server uses for an unassigned row.
--
-- An organization WITHOUT any branch is left alone on purpose: nothing is created silently. Its
-- floors and doctors keep branchId NULL and the cabinet shows them unfiltered; when a branch is
-- added later, NULL rows count as that first branch.
UPDATE "Floor" f
SET "branchId" = (
  SELECT b."id" FROM "Branch" b
  WHERE b."organizationId" = f."organizationId"
  ORDER BY b."createdAt", b."id" LIMIT 1
)
WHERE f."branchId" IS NULL
  AND EXISTS (SELECT 1 FROM "Branch" b WHERE b."organizationId" = f."organizationId");

-- A doctor follows the branch of the floor; a doctor without a floor goes to the first branch.
UPDATE "Doctor" d
SET "branchId" = COALESCE(
  (SELECT f."branchId" FROM "Floor" f WHERE f."id" = d."floorId"),
  (SELECT b."id" FROM "Branch" b
   WHERE b."organizationId" = d."organizationId"
   ORDER BY b."createdAt", b."id" LIMIT 1)
)
WHERE d."branchId" IS NULL
  AND EXISTS (SELECT 1 FROM "Branch" b WHERE b."organizationId" = d."organizationId");
