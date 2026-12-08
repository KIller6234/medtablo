-- Part А of the platform (ADR 0019): branches, organization caps, branding and addresses, access
-- kinds, impersonation. Additive only: new tables, new columns that are nullable or have a default
-- (existing organizations get their uuid from it) and Entitlement.endsAt becoming nullable. No client
-- data is moved or removed.

-- CreateEnum
CREATE TYPE "EntitlementKind" AS ENUM ('subscription', 'no_subscription');

-- AlterTable
ALTER TABLE "AuditLog" ADD COLUMN     "impersonatedBy" TEXT;

-- AlterTable
ALTER TABLE "Entitlement" ADD COLUMN     "branchIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "kind" "EntitlementKind" NOT NULL DEFAULT 'subscription',
ALTER COLUMN "endsAt" DROP NOT NULL;

-- AlterTable
ALTER TABLE "Organization" ADD COLUMN     "brandColor" TEXT,
ADD COLUMN     "displayName" TEXT,
ADD COLUMN     "maxBranches" INTEGER,
ADD COLUMN     "maxScreens" INTEGER,
ADD COLUMN     "maxUsers" INTEGER,
ADD COLUMN     "slug" TEXT,
ADD COLUMN     "uuid" UUID NOT NULL DEFAULT gen_random_uuid();

-- AlterTable
ALTER TABLE "PlatformUser" ADD COLUMN     "canImpersonate" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Screen" ADD COLUMN     "branchId" TEXT;

-- AlterTable
ALTER TABLE "Session" ADD COLUMN     "impersonatedBy" TEXT;

-- CreateTable
CREATE TABLE "Branch" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "address" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Branch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImpersonationTicket" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "platformUserId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),

    CONSTRAINT "ImpersonationTicket_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Branch_organizationId_idx" ON "Branch"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "Branch_id_organizationId_key" ON "Branch"("id", "organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "ImpersonationTicket_tokenHash_key" ON "ImpersonationTicket"("tokenHash");

-- CreateIndex
CREATE INDEX "ImpersonationTicket_platformUserId_idx" ON "ImpersonationTicket"("platformUserId");

-- CreateIndex
CREATE INDEX "ImpersonationTicket_expiresAt_idx" ON "ImpersonationTicket"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "Organization_uuid_key" ON "Organization"("uuid");

-- CreateIndex
CREATE UNIQUE INDEX "Organization_slug_key" ON "Organization"("slug");

-- CreateIndex
CREATE INDEX "Screen_branchId_idx" ON "Screen"("branchId");

-- AddForeignKey
ALTER TABLE "Branch" ADD CONSTRAINT "Branch_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Screen" ADD CONSTRAINT "Screen_branchId_organizationId_fkey" FOREIGN KEY ("branchId", "organizationId") REFERENCES "Branch"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ImpersonationTicket" ADD CONSTRAINT "ImpersonationTicket_platformUserId_fkey" FOREIGN KEY ("platformUserId") REFERENCES "PlatformUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Hand-written from here on (Prisma cannot express CHECKs, partial indexes or triggers).

-- One owner per organization.
CREATE UNIQUE INDEX "User_owner_key" ON "User"("organizationId") WHERE "role" = 'owner';

-- The slug is a path segment of /admin/<uuid|slug>, so it must never look like a uuid.
ALTER TABLE "Organization"
  ADD CONSTRAINT "Organization_slug_check" CHECK (
    "slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
    AND length("slug") BETWEEN 3 AND 63
    AND "slug" !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  ADD CONSTRAINT "Organization_brandColor_check" CHECK ("brandColor" ~ '^#[0-9a-f]{6}$'),
  ADD CONSTRAINT "Organization_caps_check" CHECK (
    "maxBranches" >= 0 AND "maxScreens" >= 0 AND "maxUsers" >= 0);

-- COALESCE: a NULL result would pass a CHECK.
ALTER TABLE "Entitlement"
  ADD CONSTRAINT "Entitlement_branchIds_check" CHECK ("branchIds" IS NOT NULL),
  ADD CONSTRAINT "Entitlement_kind_end_check" CHECK (
    ("kind" = 'no_subscription') = ("endsAt" IS NULL)),
  ADD CONSTRAINT "Entitlement_operators_check" CHECK (
    NOT ("limits" ? 'operators') OR COALESCE(
      jsonb_typeof("limits" -> 'operators') = 'number'
      AND "limits" ->> 'operators' ~ '^[0-9]{1,9}$',
      false));

ALTER TABLE "ImpersonationTicket"
  ADD CONSTRAINT "ImpersonationTicket_tokenHash_check" CHECK ("tokenHash" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "ImpersonationTicket_lifetime_check" CHECK (
    "expiresAt" > "createdAt" AND "expiresAt" <= "createdAt" + INTERVAL '60 seconds');

-- A row the client sees about a support session never carries the staff member's address.
ALTER TABLE "AuditLog"
  ADD CONSTRAINT "AuditLog_impersonation_ip_check" CHECK (
    "actorType" = 'platform' OR "impersonatedBy" IS NULL OR "ip" IS NULL);

-- Rows of a support session are as immutable as platform rows (same triggers, new rule).
CREATE OR REPLACE FUNCTION "auditlog_platform_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    IF EXISTS (SELECT 1 FROM "AuditLog"
               WHERE "actorType" = 'platform' OR "impersonatedBy" IS NOT NULL) THEN
      RAISE EXCEPTION 'platform audit rows are immutable';
    END IF;
    RETURN NULL;
  END IF;
  IF OLD."actorType" = 'platform' OR OLD."impersonatedBy" IS NOT NULL THEN
    RAISE EXCEPTION 'platform audit rows are immutable';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  IF NEW."actorType" = 'platform' OR NEW."impersonatedBy" IS NOT NULL THEN
    RAISE EXCEPTION 'platform audit rows are immutable';
  END IF;
  RETURN NEW;
END
$$;
