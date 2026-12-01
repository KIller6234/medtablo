/*
  Warnings:

  - You are about to drop the column `updatedAt` on the `AuditLog` table. All the data in the column will be lost.

*/
-- AlterTable
ALTER TABLE "AuditLog" DROP COLUMN "updatedAt";

-- CreateIndex
CREATE INDEX "Doctor_organizationId_floorId_sortOrder_idx" ON "Doctor"("organizationId", "floorId", "sortOrder");

-- Hand-written constraints (Prisma cannot express CHECKs).
ALTER TABLE "Organization" ADD CONSTRAINT "Organization_region_check" CHECK ("region" BETWEEN 0 AND 26);
ALTER TABLE "Screen" ADD CONSTRAINT "Screen_pairCode_check" CHECK ("pairCode" ~ '^[0-9]{6}$');
