# ADR 0022: invitations, "forgot password" and the mail transport

Date: 2026-12-09. Status: accepted (owner's decisions of 2026-12-09). Task: P1.17, without the TV pairing and the room id.
Builds on ADR 0018 (sign-in, owner) and ADR 0019 (support session).

## Decisions of the owner that shape this

- A clinic gets its first administrator only by an invitation from the superadmin (the owner invitation). There is no
  "create an administrator with a temporary password" action: the platform never knows a client's password.
- Mail goes through `MailTransport` (`SmtpTransport`, `ConsoleTransport`). Variables: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`,
  `SMTP_PASS`, `SMTP_FROM`. SMTP is on only when `SMTP_HOST` and `SMTP_FROM` are set. In development and in tests the
  `ConsoleTransport` prints the mail (with its link) to the log and keeps the last 100 in memory. There is no deploy yet.
- `SmtpTransport` is a placeholder until the customer's mail server is known (D4): it throws, the invitation is created and the
  answer says `delivery: "failed"`. Real delivery is a later task.

## Data (one additive migration)

- `Invitation(organizationId, email, role, tokenHash, expiresAt, usedAt, revokedAt, invitedByUserId | invitedByPlatformUserId)`.
- `PasswordResetToken(organizationId, userId, tokenHash, expiresAt, usedAt)`, removed with its user.
- `User.email` (optional, lower case CHECK, not unique: one person may work in two clinics; the login is the identity).
- `PlatformSetupToken(platformUserId, tokenHash, expiresAt <= createdAt + 30 min, usedAt)`: platform-only, for the
  create-superadmin tool of another task. This task adds the model and its isolation test only.
- Only SHA-256 of a token is stored (CHECK `^[0-9a-f]{64}$`); the token is 32 random bytes, base64url.
- Partial unique indexes: one open owner invitation per clinic, one open invitation per e-mail and clinic. A lapsed invitation
  is deleted in the same transaction when it would block a new one; the others stay in the list as "expired".
- `Invitation` and `PasswordResetToken` are tenant models (`forOrganization`, isolation test). The only lookups before the
  organization is known (a token by its hash, the accounts behind a login or an e-mail) are in `auth/unscoped.ts`.

## Invitations

- Lifetime 7 days (the older PLAN text said 72 h; the task of 2026-12-09 says 7 days). Once.
- Cabinet: the owner and administrators invite, list and revoke. Nobody invites a role above their own; the owner role cannot
  be invited from a cabinet at all (it is transferred). A used invitation cannot be revoked; an owner invitation can be revoked only by
  someone who may hand out that role.
- Platform: `POST /api/platform/clients/:id/owner-invitation` (reason required, journalled in the same transaction). 409 when the
  clinic has an owner or an open owner invitation. The one-owner rule also holds at accept (`User_owner_key`): 409 `owner_exists`.
- Accept (`POST /api/auth/invitations/accept`, public): token + login + name + password under the usual password policy. The
  password hash is computed before the token is looked at (same time for a bad link). The claim of the invitation
  (conditional `updateMany`) and the account are one SERIALIZABLE transaction: two parallel uses create one account, and a refusal
  (taken login, user limit of the access, ДП-6) rolls the claim back. An unknown, malformed, used, revoked, expired link or one of a
  removed clinic gives the same 400 `invalid_invitation`.
- Support sessions cannot create, revoke or change anything here (`SUPPORT_FORBIDDEN`, route-table test).

## Forgot password

- `POST /api/auth/password-reset/request {identifier}`: a login or an e-mail. Always 202 `{ok:true}`, never before
  `resetMinMs` (400 ms), the mail and the journal row are made in the background. Per account (or per unknown identifier) at
  most 3 mails an hour, silently; 5 requests a minute per IP (429). A newer request cancels the older links. Accounts without
  `email` whose login is an address are written to that address; others get nothing (the same answer).
- `POST /api/auth/password-reset/confirm {token, password}`: link of 1 hour, once. Atomic claim; writes the password, clears
  `failedAttempts` and `lockedUntil`, ends every session (support sessions through their own journalled path).
- An administrator sets or clears the e-mail of an account (`PUT /api/users/:id/email`); the owner's is refused (an
  administrator could redirect a reset and take the clinic over). The e-mail can also be given when an account is created.

## Links and logs

- The link is `PUBLIC_URL/admin/invite#token=…` or `/admin/reset-password#token=…`: the token is in the URL FRAGMENT, so it never reaches a
  server, a proxy log or a Referer (the old `?token=` is still read). The pages remove it from the address bar; `apps/admin/index.html` carries
  `<meta name="referrer" content="no-referrer">`, and the API answers of these routes carry
  `Referrer-Policy: no-referrer` and `Cache-Control: no-store`.
- Tokens are never logged or journalled. The journal holds masked addresses (`o***@example.org`) and ids. In production the
  console transport logs only that a mail was skipped. The development link is returned (`devLink`) only when the transport is
  the console one and the server is not in production.

## Review round (2026-12-09)

- Production without SMTP: `ConsoleTransport` throws, so the answer is `delivery:"failed"` (UI: "not sent"), never "sent".
- The platform can withdraw an open owner invitation: `DELETE /api/platform/clients/:id/owner-invitation` (reason, journalled in the same
  transaction; button in the client card). A new one can be sent at once.
- E-mail change: the own address needs the current password; another's only by the owner (an administrator cannot redirect a colleague's
  reset). A changed address deletes the account's unused reset links and (for another's) ends its sessions. Journal: masked addresses.
  Deliberate trade-off / backlog: the address is NOT confirmed by a mail yet (needs `emailVerifiedAt` migration and real SMTP).
- Invitations follow the inviter: deleting a user revokes their open invitations; demoting revokes those above the new role; accept
  re-checks that the inviter (if a clinic user) exists and may still grant the role.
- Limits: 30 new invitations an hour per clinic, 50 open ones, 3 a day per recipient address across clinics (in memory, bounded). The mail
  names the inviter (name or login, never an address).
- Reset: one mail per account for a shared address, each naming its clinic; per address 3/h and per IP+account 3/h (bounded cache, oldest
  evicted); a link younger than a minute is not replaced; all work after a fixed wait with jitter; malformed tokens are refused before argon2.
  A login that looks like an address must equal the account's own address. Line breaks are stripped from names in mails.

## Second review round (2026-12-09)

- The current password for the own address goes through the sign-in attempt counter and lock (`authService.confirmOwnPassword`): failures are
  journalled (`email_change_failed`, `email_change_locked`), and once locked the answer no longer says "wrong password".
- Invitation ceilings are separate: a clinic to one address 3 a day (pair clinic + address), one address from all clinics 10 a day, and the
  platform's owner invitations 5 a day per client, outside both. A clinic's administrator cannot use up another clinic's first owner invitation.
  `+tag` addresses are not normalised: accepted risk (a tag gives one more address of the same mailbox, still bounded by the ceilings above).
- Reset counters (address, IP+account) count only links really issued; a request cut off as "fresh" costs nothing. An identifier that is an
  address is looked up by login and by e-mail together, so a login shaped like somebody's address cannot hide that person's account; one mail per
  found account, within the limits and `MATCHES_MAX`.
- The legacy `?token=` is no longer read; only `#token=`. `onClose` waits for background reset work.

## Not decided / left open

- Real SMTP delivery (D4). Editable templates (P2.13).
- Existing users have no e-mail: an administrator has to add it before they can reset their own password.
- The old admin action "set a password for a user" still exists (QUESTIONS item 5): removing it is a separate decision.

## Addendum 2026-12-19: SMTP delivery (D4)

- `SmtpTransport` uses nodemailer (10.6.7, MIT-0, no dependencies): 465 implicit TLS, otherwise STARTTLS is required.
- Repeats are an in-memory wrapper, not a database outbox: no migration; a restart loses waiting mails, and every one can be asked for again.
  The caller always gets the result of the first attempt, so `delivery: "failed"` stays true at the moment of the answer.
- The verification mail is never repeated: its token is withdrawn on failure.
- Access notices (ДП-9) keep "sent" in the journal (`entitlement.expiry_notice`, released by `..._failed`): no migration.
- After the review: a manual change to past_due, suspended or closed mails at once (repeated by the queue); the daily pass and every
  wait for mail are bounded at shutdown.
