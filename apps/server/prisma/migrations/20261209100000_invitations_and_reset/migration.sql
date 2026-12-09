-- ADR 0022: invitations, "forgot password", the optional e-mail of a user, the setup token of a
-- platform user. Only SHA-256 hashes of tokens are stored.

ALTER TABLE "User" ADD COLUMN "email" TEXT;
ALTER TABLE "User" ADD CONSTRAINT "User_email_check" CHECK (
  "email" IS NULL OR ("email" = lower("email") AND length("email") BETWEEN 3 AND 254));
CREATE INDEX "User_email_idx" ON "User"("email");

CREATE TABLE "Invitation" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "email" TEXT NOT NULL,
  "role" "Role" NOT NULL,
  "tokenHash" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "usedAt" TIMESTAMP(3),
  "revokedAt" TIMESTAMP(3),
  "invitedByUserId" TEXT,
  "invitedByPlatformUserId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Invitation_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Invitation_email_check" CHECK (
    "email" = lower("email") AND length("email") BETWEEN 3 AND 254),
  CONSTRAINT "Invitation_tokenHash_check" CHECK ("tokenHash" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "Invitation_inviter_check" CHECK (
    ("invitedByUserId" IS NULL) <> ("invitedByPlatformUserId" IS NULL))
);
CREATE UNIQUE INDEX "Invitation_tokenHash_key" ON "Invitation"("tokenHash");
CREATE INDEX "Invitation_organizationId_idx" ON "Invitation"("organizationId");
CREATE INDEX "Invitation_expiresAt_idx" ON "Invitation"("expiresAt");
-- One open owner invitation per clinic, one open invitation per e-mail and clinic.
CREATE UNIQUE INDEX "Invitation_open_owner_key" ON "Invitation"("organizationId")
  WHERE "role" = 'owner' AND "usedAt" IS NULL AND "revokedAt" IS NULL;
CREATE UNIQUE INDEX "Invitation_open_email_key" ON "Invitation"("organizationId", "email")
  WHERE "usedAt" IS NULL AND "revokedAt" IS NULL;
ALTER TABLE "Invitation" ADD CONSTRAINT "Invitation_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "PasswordResetToken" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "tokenHash" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "usedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PasswordResetToken_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PasswordResetToken_tokenHash_check" CHECK ("tokenHash" ~ '^[0-9a-f]{64}$')
);
CREATE UNIQUE INDEX "PasswordResetToken_tokenHash_key" ON "PasswordResetToken"("tokenHash");
CREATE INDEX "PasswordResetToken_organizationId_idx" ON "PasswordResetToken"("organizationId");
CREATE INDEX "PasswordResetToken_userId_idx" ON "PasswordResetToken"("userId");
CREATE INDEX "PasswordResetToken_expiresAt_idx" ON "PasswordResetToken"("expiresAt");
ALTER TABLE "PasswordResetToken" ADD CONSTRAINT "PasswordResetToken_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PasswordResetToken" ADD CONSTRAINT "PasswordResetToken_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "PlatformSetupToken" (
  "id" TEXT NOT NULL,
  "platformUserId" TEXT NOT NULL,
  "tokenHash" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "usedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PlatformSetupToken_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PlatformSetupToken_tokenHash_check" CHECK ("tokenHash" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "PlatformSetupToken_lifetime_check" CHECK (
    "expiresAt" > "createdAt" AND "expiresAt" <= "createdAt" + INTERVAL '30 minutes')
);
CREATE UNIQUE INDEX "PlatformSetupToken_tokenHash_key" ON "PlatformSetupToken"("tokenHash");
CREATE INDEX "PlatformSetupToken_platformUserId_idx" ON "PlatformSetupToken"("platformUserId");
CREATE INDEX "PlatformSetupToken_expiresAt_idx" ON "PlatformSetupToken"("expiresAt");
ALTER TABLE "PlatformSetupToken" ADD CONSTRAINT "PlatformSetupToken_platformUserId_fkey"
  FOREIGN KEY ("platformUserId") REFERENCES "PlatformUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;
