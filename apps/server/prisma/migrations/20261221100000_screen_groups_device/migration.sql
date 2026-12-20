-- P3.8/P3.9: the device of a screen (platform, APK version) and screen groups. Additive only.
ALTER TABLE "Screen" ADD COLUMN "clientKind" TEXT;
ALTER TABLE "Screen" ADD COLUMN "appVersion" TEXT;
ALTER TABLE "Screen" ADD COLUMN "groupId" TEXT;
ALTER TABLE "Screen" ADD CONSTRAINT "Screen_clientKind_check"
  CHECK ("clientKind" IN ('browser', 'android'));
ALTER TABLE "Screen" ADD CONSTRAINT "Screen_appVersion_check"
  CHECK ("appVersion" ~ '^[A-Za-z0-9._+-]{1,32}$');

CREATE TABLE "ScreenGroup" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ScreenGroup_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ScreenGroup_name_check" CHECK (char_length(btrim("name")) BETWEEN 1 AND 60)
);
CREATE UNIQUE INDEX "ScreenGroup_organizationId_name_key" ON "ScreenGroup"("organizationId", "name");
-- "Hall" and "hall" are one name; Prisma cannot express this index, so it lives only here.
CREATE UNIQUE INDEX "ScreenGroup_organizationId_lower_name_key" ON "ScreenGroup"("organizationId", lower("name"));
CREATE UNIQUE INDEX "ScreenGroup_id_organizationId_key" ON "ScreenGroup"("id", "organizationId");
CREATE INDEX "Screen_groupId_idx" ON "Screen"("groupId");

ALTER TABLE "ScreenGroup" ADD CONSTRAINT "ScreenGroup_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Screen" ADD CONSTRAINT "Screen_groupId_organizationId_fkey"
  FOREIGN KEY ("groupId", "organizationId") REFERENCES "ScreenGroup"("id", "organizationId")
  ON DELETE RESTRICT ON UPDATE RESTRICT;
