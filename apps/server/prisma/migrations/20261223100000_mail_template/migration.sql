-- P2.13 (ADR 0044): own texts of the mails sent in the name of an organization (invitation, password reset,
-- e-mail confirmation), uk and en. Additive: one new client table, no existing table is changed, no data is
-- read or written. Old code ignores the table (a rollback of the application is safe); no row = built-in text.
CREATE TABLE "MailTemplate" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "lang" TEXT NOT NULL,
  "subject" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "updatedBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "MailTemplate_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "MailTemplate_kind_check" CHECK ("kind" IN ('invitation', 'password_reset', 'email_verification')),
  CONSTRAINT "MailTemplate_lang_check" CHECK ("lang" IN ('uk', 'en')),
  CONSTRAINT "MailTemplate_subject_check" CHECK (char_length("subject") BETWEEN 1 AND 150),
  CONSTRAINT "MailTemplate_body_check" CHECK (char_length("body") BETWEEN 1 AND 5000)
);
CREATE UNIQUE INDEX "MailTemplate_organizationId_kind_lang_key" ON "MailTemplate"("organizationId", "kind", "lang");
ALTER TABLE "MailTemplate" ADD CONSTRAINT "MailTemplate_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
