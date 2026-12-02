-- Sign-in has no organization field, so a login must identify exactly one user.
-- Fails (on purpose) if two organizations already share a login: resolve those by hand first.
-- DropIndex
DROP INDEX "User_organizationId_login_key";

-- CreateIndex
CREATE UNIQUE INDEX "User_login_key" ON "User"("login");

-- Hand-written: the sign-in form lower-cases the login, so a stored mixed-case login is unreachable.
ALTER TABLE "User" ADD CONSTRAINT "User_login_lowercase_check" CHECK ("login" = lower("login"));
