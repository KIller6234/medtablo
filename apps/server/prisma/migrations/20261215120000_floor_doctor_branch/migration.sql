-- ADR 0030 (R2.3): floors and doctors belong to a branch. Additive only: two nullable columns
-- without DEFAULT (metadata, no table rewrite), two indexes and a composite foreign key that only
-- lets a row point at a branch of its OWN organization (NULL is not checked, so every existing row
-- passes). Existing rows are assigned by the next migration (backfill), not here.
ALTER TABLE "Floor" ADD COLUMN "branchId" TEXT;
ALTER TABLE "Doctor" ADD COLUMN "branchId" TEXT;

CREATE INDEX "Floor_organizationId_branchId_idx" ON "Floor"("organizationId", "branchId");
CREATE INDEX "Doctor_organizationId_branchId_idx" ON "Doctor"("organizationId", "branchId");

ALTER TABLE "Floor" ADD CONSTRAINT "Floor_branchId_organizationId_fkey"
  FOREIGN KEY ("branchId", "organizationId") REFERENCES "Branch"("id", "organizationId")
  ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "Doctor" ADD CONSTRAINT "Doctor_branchId_organizationId_fkey"
  FOREIGN KEY ("branchId", "organizationId") REFERENCES "Branch"("id", "organizationId")
  ON DELETE RESTRICT ON UPDATE RESTRICT;
