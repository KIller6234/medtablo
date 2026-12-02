-- AlterTable
ALTER TABLE "AuditLog" ADD COLUMN "userId" TEXT,
ADD COLUMN "entity" TEXT,
ADD COLUMN "entityId" TEXT,
ADD COLUMN "ip" TEXT;

-- CreateIndex
CREATE INDEX "AuditLog_organizationId_userId_createdAt_idx" ON "AuditLog"("organizationId", "userId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_organizationId_action_createdAt_idx" ON "AuditLog"("organizationId", "action", "createdAt");
