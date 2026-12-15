-- ADR 0028: confirmation of the e-mail of a user. Additive: four nullable columns, no default.
ALTER TABLE "User"
  ADD COLUMN "emailVerifiedAt" TIMESTAMP(3),
  ADD COLUMN "emailVerifyTokenHash" TEXT,
  ADD COLUMN "emailVerifyExpiresAt" TIMESTAMP(3),
  ADD COLUMN "emailVerifySentAt" TIMESTAMP(3);
ALTER TABLE "User" ADD CONSTRAINT "User_emailVerifyTokenHash_check" CHECK (
  ("emailVerifyTokenHash" IS NULL AND "emailVerifyExpiresAt" IS NULL)
  OR ("emailVerifyTokenHash" ~ '^[0-9a-f]{64}$' AND "emailVerifyExpiresAt" IS NOT NULL));
CREATE UNIQUE INDEX "User_emailVerifyTokenHash_key" ON "User"("emailVerifyTokenHash");
-- Every existing user got in through an invitation or was created by an administrator: confirmed
-- as of the creation of the account, so turning REQUIRE_VERIFIED_EMAIL on locks nobody out.
UPDATE "User" SET "emailVerifiedAt" = "createdAt";
