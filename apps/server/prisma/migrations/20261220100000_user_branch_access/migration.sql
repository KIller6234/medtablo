-- КК-6 (ADR 0041): branches an editor or viewer is limited to; an empty list = every branch.
-- No foreign key on an array: the writer checks that the ids belong to the organization, and an id
-- that no longer exists gives access to nothing.
ALTER TABLE "User" ADD COLUMN "branchIds" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "Invitation" ADD COLUMN "branchIds" TEXT[] DEFAULT ARRAY[]::TEXT[];
-- Prisma list columns are nullable by default; NULL must never stand for "every branch".
ALTER TABLE "User" ADD CONSTRAINT "User_branchIds_check" CHECK ("branchIds" IS NOT NULL);
ALTER TABLE "Invitation" ADD CONSTRAINT "Invitation_branchIds_check" CHECK ("branchIds" IS NOT NULL);
