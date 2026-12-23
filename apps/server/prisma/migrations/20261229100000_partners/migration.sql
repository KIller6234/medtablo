-- СА-10, ДП-10, P6.3, P6.4 (ADR 0050): sales partners, their quota and rate, their clients, the
-- partner login and the accrual journal. Additive: new tables, three new nullable columns, one new
-- enum value; nothing existing changes meaning.

-- New role of a platform user. It is only ever COMPARED through a text cast below, because a value
-- added in this transaction may not be used by a constraint in it.
ALTER TYPE "PlatformRole" ADD VALUE 'partner';

-- CreateEnum
CREATE TYPE "PartnerStatus" AS ENUM ('active', 'suspended');
CREATE TYPE "PartnerRateKind" AS ENUM ('discount', 'commission');
CREATE TYPE "PartnerAccrualStatus" AS ENUM ('accrued', 'paid', 'cancelled');

-- CreateTable
CREATE TABLE "Partner" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "contactEmail" TEXT NOT NULL DEFAULT '',
    "note" TEXT NOT NULL DEFAULT '',
    "status" "PartnerStatus" NOT NULL DEFAULT 'active',
    "maxClients" INTEGER NOT NULL DEFAULT 0,
    "maxAccesses" INTEGER NOT NULL DEFAULT 0,
    "rateKind" "PartnerRateKind" NOT NULL DEFAULT 'commission',
    "rateBp" INTEGER NOT NULL DEFAULT 0,
    "suspendedAt" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Partner_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "PartnerAccrual" (
    "id" TEXT NOT NULL,
    "partnerId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "entitlementId" TEXT,
    "productCode" TEXT,
    "baseKop" INTEGER NOT NULL,
    "rateKind" "PartnerRateKind" NOT NULL,
    "rateBp" INTEGER NOT NULL,
    "amountKop" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'UAH',
    "status" "PartnerAccrualStatus" NOT NULL DEFAULT 'accrued',
    "source" TEXT NOT NULL DEFAULT 'manual',
    "paymentId" TEXT,
    "accruedOn" DATE NOT NULL,
    "reason" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "paidAt" TIMESTAMP(3),
    "paidBy" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "cancelledBy" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PartnerAccrual_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "Organization" ADD COLUMN "partnerId" TEXT;
ALTER TABLE "PlatformUser" ADD COLUMN "partnerId" TEXT;

-- CreateIndex
CREATE INDEX "Organization_partnerId_idx" ON "Organization"("partnerId");
CREATE INDEX "PlatformUser_partnerId_idx" ON "PlatformUser"("partnerId");
CREATE INDEX "PartnerAccrual_partnerId_accruedOn_idx" ON "PartnerAccrual"("partnerId", "accruedOn");
CREATE INDEX "PartnerAccrual_organizationId_idx" ON "PartnerAccrual"("organizationId");
CREATE INDEX "PartnerAccrual_paymentId_idx" ON "PartnerAccrual"("paymentId");
-- One partner per name, whatever the case (Prisma cannot express the expression).
CREATE UNIQUE INDEX "Partner_name_lower_key" ON "Partner"(lower("name"));

-- AddForeignKey: Restrict everywhere; a partner with clients, users or accruals is never deleted by accident.
ALTER TABLE "Organization" ADD CONSTRAINT "Organization_partnerId_fkey"
  FOREIGN KEY ("partnerId") REFERENCES "Partner"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PlatformUser" ADD CONSTRAINT "PlatformUser_partnerId_fkey"
  FOREIGN KEY ("partnerId") REFERENCES "Partner"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PartnerAccrual" ADD CONSTRAINT "PartnerAccrual_partnerId_fkey"
  FOREIGN KEY ("partnerId") REFERENCES "Partner"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PartnerAccrual" ADD CONSTRAINT "PartnerAccrual_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A partner login belongs to a partner and nobody else does (a text cast: see the top of the file).
ALTER TABLE "PlatformUser" ADD CONSTRAINT "PlatformUser_partner_role_check"
  CHECK (("role"::text = 'partner') = ("partnerId" IS NOT NULL));

-- The scheme: a percentage of 0..100 with two decimals; the quota is not negative and not absurd.
ALTER TABLE "Partner" ADD CONSTRAINT "Partner_rateBp_check" CHECK ("rateBp" BETWEEN 0 AND 10000);
ALTER TABLE "Partner" ADD CONSTRAINT "Partner_quota_check"
  CHECK ("maxClients" BETWEEN 0 AND 100000 AND "maxAccesses" BETWEEN 0 AND 1000000);
ALTER TABLE "Partner" ADD CONSTRAINT "Partner_text_check"
  CHECK (char_length("name") BETWEEN 1 AND 200 AND char_length("contactEmail") <= 254
         AND char_length("note") <= 1000);
ALTER TABLE "Partner" ADD CONSTRAINT "Partner_suspended_check"
  CHECK (("status" = 'suspended') = ("suspendedAt" IS NOT NULL));

-- Accruals: whole kopiykas (base up to 20 000 000.00), the rate as it was, and the amount recomputed
-- by the database in exact integer arithmetic (round half up), so code that miscounts is stopped here.
ALTER TABLE "PartnerAccrual" ADD CONSTRAINT "PartnerAccrual_base_check"
  CHECK ("baseKop" BETWEEN 1 AND 2000000000);
ALTER TABLE "PartnerAccrual" ADD CONSTRAINT "PartnerAccrual_rate_check"
  CHECK ("rateBp" BETWEEN 0 AND 10000);
ALTER TABLE "PartnerAccrual" ADD CONSTRAINT "PartnerAccrual_amount_check"
  CHECK ("amountKop" = (("baseKop"::bigint * "rateBp"::bigint + 5000) / 10000));
ALTER TABLE "PartnerAccrual" ADD CONSTRAINT "PartnerAccrual_currency_check" CHECK ("currency" = 'UAH');
ALTER TABLE "PartnerAccrual" ADD CONSTRAINT "PartnerAccrual_source_check"
  CHECK ("source" IN ('manual', 'payment'));
ALTER TABLE "PartnerAccrual" ADD CONSTRAINT "PartnerAccrual_reason_check"
  CHECK (char_length(trim("reason")) BETWEEN 1 AND 500);
-- The state of a row tells its marks: paid has a time and a person, cancelled has them, accrued has neither.
ALTER TABLE "PartnerAccrual" ADD CONSTRAINT "PartnerAccrual_state_check"
  CHECK (
    ("status" = 'accrued' AND "paidAt" IS NULL AND "cancelledAt" IS NULL)
    OR ("status" = 'paid' AND "paidAt" IS NOT NULL AND "paidBy" IS NOT NULL AND "cancelledAt" IS NULL)
    OR ("status" = 'cancelled' AND "cancelledAt" IS NOT NULL AND "cancelledBy" IS NOT NULL AND "paidAt" IS NULL)
  );
