# ADR 0028: confirming the e-mail of a user

Date: 2026-12-15. Status: accepted (owner's decision 2026-12-11, QUESTIONS item 9: "confirmation of a new address"). Task: R2.1.
Builds on ADR 0022 (invitations, "forgot password", `User.email`). The iframe ADR of PLAN R3.1 is 0029.

## What already exists (checked in the code)

- `User.email` is optional and not unique. A user gets it from an invitation (the address the mail went to), from the admin who creates
  the account, or from `PUT /api/users/:id/email` (own address with the current password; a colleague's address only by the `owner`).
  That route used to say "the address is not confirmed by a mail yet" (ADR 0022); this ADR closes it.
- One-time tokens (`Invitation`, `PasswordResetToken`): 32 random bytes, only SHA-256 stored, link with the token in `#token=`, public
  confirm routes under `/api/auth/*` with their own limit, answers identical for every bad link.
- `MailTransport` (`ConsoleTransport` keeps an outbox in dev and tests; production without SMTP fails honestly).

## Decisions

1. **What confirms an address.** Proof that the person can read the mailbox, one of three ways:
   (a) accepting an invitation (the link went to that very address): `emailVerifiedAt = now`;
   (b) a successful "forgot password" confirmation (the link went to the address of the account): `emailVerifiedAt = now` if empty;
   (c) the new link below, mailed after the address was set or changed.
2. **Changing the address** (`PUT /api/users/:id/email`, only when the stored value really changes) clears `emailVerifiedAt` and every
   pending token, then mails a confirmation link to the NEW address (not when the address is removed). A failed delivery does not fail
   the change: it is logged without the link and journalled with `delivered: false`; the user can ask for the mail again. There is no other
   way to change an address (no "change e-mail" screen exists, none is invented).
3. **Token.** Columns on `User` (`emailVerifyTokenHash` unique, `emailVerifyExpiresAt`, `emailVerifySentAt`), not a new table: the token
   belongs to the one address the user has right now, a newer request replaces the older one, a change of the address overwrites it, and a
   new tenant table would need its own isolation entries for no gain. SHA-256 only (CHECK `^[0-9a-f]{64}$`), 24 hours, one use. The link is
   `<cabinet>/verify-email#token=<token>` (fragment: never sent to a server, a proxy log or a Referer).
4. **Confirm** `POST /api/auth/email-verification/confirm {token}` is public (the link may be opened on another device), the same limit as
   the reset confirm, one answer (400 `invalid_verification_link`) for an unknown, malformed, used, expired or foreign-clinic token. The claim
   (`UPDATE ... WHERE hash matches AND not expired`) is atomic: two parallel uses cannot both win.
5. **Mail budget.** Every mail of this kind (the resend button and the mail after an address change) goes through ONE budget per user: one a
   minute (from the date of the last SENT mail, `emailVerifySentAt`, which an address change does not reset), 5 an hour, 10 a day; in memory, like the
   limits of the reset mail. Over the budget: the resend answers 429 `too_soon` with `Retry-After` = the real rest of the longest window; an address
   change still succeeds and its answer carries `verificationMail: "sent" | "throttled" | "failed" | "none"`. A delivery that FAILS costs nothing
   (no cooldown, no attempt; the token is taken back): the resend answers 502 `mail_failed`. `POST /api/account/email-verification/resend` (signed
   in; under `/api/account`, not `/api/auth`, so a read-only cabinet refuses it by default). No address: 409 `no_email`; already confirmed: 204.
6. **The flag `REQUIRE_VERIFIED_EMAIL`** (default `false`, Zod boolean, empty in `.env.example`). When `true`, ONE hook (`preParsing`, next to
   the access mode) refuses every request of a signed-in user whose `emailVerifiedAt` is empty with 403 `email_not_verified`. Default-deny:
   only an explicit list stays open: `POST /api/auth/logout`, `GET /api/auth/me`, `POST /api/account/email-verification/resend`,
   `POST /api/auth/impersonation/end`, and `PUT /api/users/:id/email` for the user's OWN id (a person without an address can set one).
   The confirm route is public and never reaches the hook. No exception for `admin` or `owner`. A support session (platform staff acting as
   the owner) is not a mailbox owner and is not gated. Screens, the player and the superadmin have no cabinet user and are not touched.
7. **Backfill.** The migration sets `emailVerifiedAt = createdAt` for every existing user: each of them already got in through an invitation
   or was created by an administrator, so switching the flag on locks nobody out. Users created AFTER the migration start unconfirmed
   (an administrator-created account with an address confirms it with the resend button; an account without an address needs the `owner`
   to set one first). Turn the flag on only after the cabinet shows the "confirm the e-mail" notice (R2.1 UI) and SMTP works (QUESTIONS 4).
8. **What the journal and logs hold.** Actions `email.verify.request` (masked address, `delivered`) and `email.verify.confirm`; never a
   token or a link. In production the transport does not log the text; in development the `ConsoleTransport` prints it (as for the other mails).
9. **PlatformUser is not changed**: the owner's decision concerns the cabinet users; the superadmin signs in with a password and TOTP.

## Migration (additive, safe)

`ALTER TABLE "User" ADD COLUMN` x4 (nullable, no default: metadata only), `CHECK` on the hash, a unique index, one `UPDATE "User" SET
"emailVerifiedAt" = "createdAt"` (time proportional to the user count: dozens of rows). The old code ignores the columns, so a rollback of
the application is safe.

## Notes

- `emailVerifiedAt` means "proved at least once, or backfilled by the migration", NOT proof that the person owns the mailbox today.
- The migration is checked by a test on the SQL text (additive, backfill statement present) and by a manual rehearsal on the dev database
  (2026-12-15); the project has no harness that applies a single migration to a scratch database with seeded rows.
- Runbook: turn `REQUIRE_VERIFIED_EMAIL` on only after SMTP is verified (a real confirmation mail arrives). An owner who mistyped the address fixes
  it only while the old mailbox still works (own address needs the password); otherwise a support session (staff are not gated) or the server CLI.
