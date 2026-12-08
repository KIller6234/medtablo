-- Platform data model (ADR 0017, docs/platform/PLAN-PLATFORM.md P1.2). Additive only: new tables,
-- new columns with defaults and AuditLog.organizationId becoming nullable. No client data is moved
-- or removed.

-- CreateEnum
CREATE TYPE "ProductStatus" AS ENUM ('draft', 'on_sale', 'retired');

-- CreateEnum
CREATE TYPE "PriceKind" AS ENUM ('per_screen', 'per_org');

-- CreateEnum
CREATE TYPE "BillingPeriod" AS ENUM ('month', 'year');

-- CreateEnum
CREATE TYPE "EntitlementStatus" AS ENUM ('trial', 'active', 'past_due', 'suspended', 'closed');

-- CreateEnum
CREATE TYPE "PlatformRole" AS ENUM ('owner', 'manager', 'tech', 'support', 'accountant');

-- CreateEnum
CREATE TYPE "AuditActorType" AS ENUM ('platform', 'partner', 'client', 'system');

-- AlterTable
ALTER TABLE "AuditLog" ADD COLUMN     "actorType" "AuditActorType" NOT NULL DEFAULT 'client',
ADD COLUMN     "after" JSONB,
ADD COLUMN     "before" JSONB,
ADD COLUMN     "reason" TEXT,
ALTER COLUMN "organizationId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "Organization" ADD COLUMN     "contacts" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "edrpou" TEXT;

-- CreateTable
CREATE TABLE "Product" (
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "status" "ProductStatus" NOT NULL DEFAULT 'draft',
    "fieldSchema" JSONB NOT NULL DEFAULT '{}',
    "templates" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Product_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "Plan" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "productCodes" TEXT[],
    "priceKind" "PriceKind" NOT NULL,
    "priceKop" INTEGER NOT NULL,
    "period" "BillingPeriod" NOT NULL,
    "limits" JSONB NOT NULL,
    "defaultOptions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Plan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Entitlement" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "productCode" TEXT NOT NULL,
    "planId" TEXT,
    "limits" JSONB NOT NULL,
    "options" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "status" "EntitlementStatus" NOT NULL,
    "priceKop" INTEGER NOT NULL DEFAULT 0,
    "discountPct" INTEGER NOT NULL DEFAULT 0,
    "note" TEXT NOT NULL DEFAULT '',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Entitlement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlatformUser" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL DEFAULT '',
    "passwordHash" TEXT NOT NULL,
    "role" "PlatformRole" NOT NULL,
    "totpSecretEnc" TEXT NOT NULL,
    "lastTotpStep" INTEGER NOT NULL DEFAULT 0,
    "failedAttempts" INTEGER NOT NULL DEFAULT 0,
    "lockedUntil" TIMESTAMP(3),
    "disabledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlatformUser_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlatformSession" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlatformSession_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Entitlement_organizationId_productCode_idx" ON "Entitlement"("organizationId", "productCode");

-- CreateIndex
CREATE INDEX "Entitlement_productCode_status_idx" ON "Entitlement"("productCode", "status");

-- CreateIndex
CREATE INDEX "Entitlement_status_endsAt_idx" ON "Entitlement"("status", "endsAt");

-- CreateIndex
CREATE INDEX "Entitlement_planId_idx" ON "Entitlement"("planId");

-- CreateIndex
CREATE UNIQUE INDEX "PlatformUser_email_key" ON "PlatformUser"("email");

-- CreateIndex
CREATE UNIQUE INDEX "PlatformSession_tokenHash_key" ON "PlatformSession"("tokenHash");

-- CreateIndex
CREATE INDEX "PlatformSession_userId_idx" ON "PlatformSession"("userId");

-- CreateIndex
CREATE INDEX "PlatformSession_expiresAt_idx" ON "PlatformSession"("expiresAt");

-- CreateIndex
CREATE INDEX "AuditLog_createdAt_idx" ON "AuditLog"("createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_actorType_createdAt_idx" ON "AuditLog"("actorType", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_actorType_userId_createdAt_idx" ON "AuditLog"("actorType", "userId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_actorType_action_createdAt_idx" ON "AuditLog"("actorType", "action", "createdAt");

-- CreateIndex
CREATE INDEX "Organization_name_idx" ON "Organization"("name");

-- CreateIndex
CREATE INDEX "Organization_edrpou_idx" ON "Organization"("edrpou");

-- CreateIndex
CREATE INDEX "Screen_lastSeenAt_idx" ON "Screen"("lastSeenAt");

-- AddForeignKey
ALTER TABLE "Entitlement" ADD CONSTRAINT "Entitlement_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Entitlement" ADD CONSTRAINT "Entitlement_productCode_fkey" FOREIGN KEY ("productCode") REFERENCES "Product"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Entitlement" ADD CONSTRAINT "Entitlement_planId_fkey" FOREIGN KEY ("planId") REFERENCES "Plan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlatformSession" ADD CONSTRAINT "PlatformSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "PlatformUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Hand-written from here on (Prisma cannot express CHECKs, partial indexes or triggers).

-- One open access per organization and product; closed rows are history.
CREATE UNIQUE INDEX "Entitlement_open_key" ON "Entitlement"("organizationId", "productCode")
  WHERE "status" <> 'closed';

ALTER TABLE "Organization"
  ADD CONSTRAINT "Organization_edrpou_check" CHECK ("edrpou" ~ '^([0-9]{8}|[0-9]{10})$'),
  ADD CONSTRAINT "Organization_contacts_check" CHECK (jsonb_typeof("contacts") = 'object');

ALTER TABLE "Product"
  ADD CONSTRAINT "Product_code_check" CHECK ("code" ~ '^[a-z][a-z0-9-]{1,31}$');

-- COALESCE: a missing key yields NULL, and a CHECK would let NULL pass.
ALTER TABLE "Plan"
  ADD CONSTRAINT "Plan_limits_check" CHECK (COALESCE(
    jsonb_typeof("limits") = 'object'
    AND jsonb_typeof("limits" -> 'screens') = 'number' AND "limits" ->> 'screens' ~ '^[0-9]{1,9}$'
    AND jsonb_typeof("limits" -> 'branches') = 'number' AND "limits" ->> 'branches' ~ '^[0-9]{1,9}$'
    AND jsonb_typeof("limits" -> 'users') = 'number' AND "limits" ->> 'users' ~ '^[0-9]{1,9}$',
    false)),
  ADD CONSTRAINT "Plan_defaultOptions_check" CHECK (
    "defaultOptions" IS NOT NULL
    AND "defaultOptions" <@ ARRAY['queue', 'widget', 'api', 'branding']::TEXT[]),
  ADD CONSTRAINT "Plan_productCodes_check" CHECK (
    "productCodes" IS NOT NULL AND cardinality("productCodes") > 0),
  ADD CONSTRAINT "Plan_priceKop_check" CHECK ("priceKop" >= 0);

ALTER TABLE "Entitlement"
  ADD CONSTRAINT "Entitlement_limits_check" CHECK (COALESCE(
    jsonb_typeof("limits") = 'object'
    AND jsonb_typeof("limits" -> 'screens') = 'number' AND "limits" ->> 'screens' ~ '^[0-9]{1,9}$'
    AND jsonb_typeof("limits" -> 'branches') = 'number' AND "limits" ->> 'branches' ~ '^[0-9]{1,9}$'
    AND jsonb_typeof("limits" -> 'users') = 'number' AND "limits" ->> 'users' ~ '^[0-9]{1,9}$',
    false)),
  ADD CONSTRAINT "Entitlement_options_check" CHECK (
    "options" IS NOT NULL AND "options" <@ ARRAY['queue', 'widget', 'api', 'branding']::TEXT[]),
  ADD CONSTRAINT "Entitlement_period_check" CHECK ("endsAt" > "startsAt"),
  ADD CONSTRAINT "Entitlement_priceKop_check" CHECK ("priceKop" >= 0),
  ADD CONSTRAINT "Entitlement_discountPct_check" CHECK ("discountPct" BETWEEN 0 AND 100);

ALTER TABLE "PlatformUser"
  ADD CONSTRAINT "PlatformUser_email_check" CHECK ("email" = lower("email"));

ALTER TABLE "AuditLog"
  ADD CONSTRAINT "AuditLog_client_organization_check" CHECK (
    "actorType" <> 'client' OR "organizationId" IS NOT NULL);

-- Existing rows written by the server itself (alert journal, owner's CLI). Must run before the
-- triggers below. A signed-in person always has a userId or is a sign-in event.
UPDATE "AuditLog" SET "actorType" = 'system'
WHERE "userId" IS NULL
  AND (("actor" = 'system' AND "entity" = 'alert')
    OR ("actor" = 'server-cli' AND "action" = 'password_reset'));

-- Platform journal rows are never updated or deleted (СА-13), whatever client the code uses.
CREATE FUNCTION "auditlog_platform_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    IF EXISTS (SELECT 1 FROM "AuditLog" WHERE "actorType" = 'platform') THEN
      RAISE EXCEPTION 'platform audit rows are immutable';
    END IF;
    RETURN NULL;
  END IF;
  IF OLD."actorType" = 'platform' THEN
    RAISE EXCEPTION 'platform audit rows are immutable';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  IF NEW."actorType" = 'platform' THEN
    RAISE EXCEPTION 'platform audit rows are immutable';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER "AuditLog_platform_immutable" BEFORE UPDATE OR DELETE ON "AuditLog"
  FOR EACH ROW EXECUTE FUNCTION "auditlog_platform_immutable"();

CREATE TRIGGER "AuditLog_platform_no_truncate" BEFORE TRUNCATE ON "AuditLog"
  FOR EACH STATEMENT EXECUTE FUNCTION "auditlog_platform_immutable"();

-- Reference data: the product catalogue. Only medical can be granted today.
INSERT INTO "Product" ("code", "name", "status", "updatedAt") VALUES
  ('medical', 'МедТабло', 'on_sale', CURRENT_TIMESTAMP),
  ('education', 'Освіта', 'draft', CURRENT_TIMESTAMP),
  ('culture', 'Культура', 'draft', CURRENT_TIMESTAMP),
  ('sport', 'Спорт', 'draft', CURRENT_TIMESTAMP),
  ('transport', 'Транспорт', 'draft', CURRENT_TIMESTAMP);
