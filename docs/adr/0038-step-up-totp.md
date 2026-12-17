# ADR 0038: step-up TOTP for the sensitive actions of the platform, idle timeout, sign-in counters

Date: 2026-12-15. Status: accepted (product owner's decision of 2026-12-15: full step-up before the production update).
Tasks: R1.4d in `docs/PLAN.md`. Closes the MEDIUM "closed in one request" and the LOW/MEDIUM items "no idle timeout",
"any 5 failed sign-ins lock the account" of the milestone audit 2026-12-15 (`docs/SECURITY.md`).
Related: ADR 0017 (platform access), ADR 0019 (support sign-in), ADR 0027 (one origin: the residual risk this ADR reduces).

## Context

One session of the superadmin (8 hours, no idle limit, password + TOTP once) could close a client, extend 200 accesses, issue a
ticket for any clinic cabinet, publish an APK, unpair screens and change a clinic owner. With one origin (ADR 0027) an XSS in
the cabinet or the board reaches `/api/platform/*` with the cookie of a superadmin who has the console open. The cost of a second
factor per action is low (1-2 trusted staff), the damage of one wrong action is high (`closed` switches off the air-raid
warning on every board of the clinic, ДП-5, and cannot be undone).

## Decision

### 1. How the code is passed: a separate call that puts a mark on the session

Chosen over "a code in the body of every sensitive request". Both are safe; the mark is simpler for the product:

- `POST /api/platform/auth/step-up` with `{ "code": "123456" }` (both roles). The code is checked like at sign-in (the secret of the
  account, window +-1 step), with ONE difference that matters: the step must be **newer than the last one the account used**
  (`PlatformUser.lastTotpStep`, a conditional `UPDATE ... WHERE lastTotpStep < step`). So the code of the sign-in does not do, a
  code cannot be used twice, and two parallel requests with one code give one success.
- Success puts a mark on **that session** for 5 minutes (`PLATFORM_STEP_UP_TTL_MS`). The mark is not a cookie and not a token: the server
  keeps `sessionId -> expiry` in memory. A restart of the process only means "ask for a code again" (it fails closed), the 60 s entitlement cache
  has the same single-process assumption. The mark is removed by sign-out, "sign out everywhere", the end of the session and the purge job.
- Why a mark and not a code per request: a body code would have to be in the raw upload of an APK (the body is a stream: the code would
  go to a header), in 11 schemas, and every action would need a NEW 30 s code (two actions in a row would wait up to 30 s). With the
  mark one code covers the work of the next 5 minutes, which is what an operator doing a bulk job expects. A stolen cookie of another
  session does not inherit the mark (it is per session id).
- A guard `requireStepUp` (after `platformGuard`, before the body is read) answers **403 `step_up_required`**. The UI repeats the
  request after the code is accepted.

### 2. Which actions need it

| Action | Route | Roles |
|---|---|---|
| Close an access (`closed`) | `POST /clients/:id/entitlements/:eid/close` | owner |
| Bulk extension | `POST /entitlements/bulk-extend` | owner |
| Ticket to a clinic cabinet | `POST /clients/:id/impersonate` | owner, manager with the right |
| Right to sign in as a client | `PATCH /users/:id/impersonation` | owner |
| Appoint the owner of a clinic | `POST /clients/:id/owner` | owner, manager |
| Invite the first owner of a clinic | `POST /clients/:id/owner-invitation` | owner, manager |
| Publish an APK | `POST /apk/releases` | owner |
| Rollout / mandatory of an APK | `PATCH /apk/releases/:id` | owner |
| Revoke an APK | `POST /apk/releases/:id/revoke` | owner |
| Unpair a screen | `POST /screens/:id/unpair` | owner |

Not included (decision, see "Not decided here"): creating a client, grants, limits, branches, extensions of one access, the status
change except `closed`, revoking an owner invitation (DELETE), branding. Reading never needs it.

### 3. Closing an access (the blocking MEDIUM)

`closed` is no longer a value of `POST .../status` (400). It has its own route: `platformGuard('owner')` (a manager gets 403 before anything
is read), a fresh step-up, and in the body `confirmName` = the exact name of the client (compared after Unicode NFC and trimming, case
sensitive) or **400 `confirm_name_mismatch`**; the reason is required as everywhere. The typed name is a check and is not stored in the journal.
The journal row is the usual `entitlement.status` with before/after. The UI asks to type the name; the option is not offered to a manager.

### 4. Counters and DoS

- A wrong step-up code is counted **per session**, in memory: 5 failures close the step-up of THAT session for 5 minutes
  (429 `step_up_locked`). Nothing is written on the account (`failedAttempts`/`lockedUntil` are not touched), so a person with a stolen cookie
  can never lock the owner out; the owner's other sessions and sign-in work. The slot is taken before the code is checked, so a burst
  cannot exceed the limit. The route has the per-IP limit of the sign-in. Failures and successes are journalled (`step_up_failed`, `step_up`),
  without the code.
- A failed step-up answers no earlier than the minimum time of a refused sign-in.

### 5. Sign-in counters (LOW of the audit)

- A **wrong password** is counted per `(email, address bucket)` in memory (5 in 5 minutes, then that pair waits 5 minutes), the same for an
  unknown, a disabled and a real account, so the answers do not tell them apart. A right password of the pair gives its slot back.
- The **lock of the account** (`lockedUntil`, 5 minutes, CLAUDE.md) is only counted when the password is RIGHT and the code is wrong or
  already used. A locked account answers 423 whatever is typed (no answer tells a right password from a wrong one).
- Reason, word for word as written in SECURITY.md: before this change any 5 requests to an email locked the account for everyone, so a
  stranger who knew the email of the only platform owner could keep it locked all the time with 5 requests every 5 minutes from any address
  (the recovery is a CLI on the server). Now a stranger without the password can only lock his own address; the account can be locked
  only by someone who knows the password, who is already a threat that the lock is meant to slow down.
- Not done (no simple mechanism): the Telegram message on `login_locked`. `notify/center.ts` has a closed list of event types owned by the
  monitoring loop and no access from the platform module; wiring it means a change in `app.ts` and `monitoring/`. Left in the PLAN as follow-up.

### 6. Session lifetime

- Idle timeout **45 minutes**, sliding (`PLATFORM_SESSION_IDLE_MIN`, 30-60). The row keeps the idle deadline in `expiresAt`; the
  absolute end of 8 hours is `createdAt + 8 h` and never moves. The deadline is moved at most once a minute (spares the database). The
  cookie keeps the 8 hour life (the server decides).
- `POST /api/platform/auth/logout-all` ends every session of the user (this one too), journalled as `logout_all`; it also ends the open support sessions of that person in clinic cabinets and his unspent tickets (`revokeSupportAccess`, journalled on both sides). The UI has a button
  next to "Вийти". `GET /auth/me` also says until when the step-up mark of this session lasts (`stepUpUntil`), for the UI only.

### 7. UI

One dialog "Підтвердіть кодом із застосунку" (`features/stepup`), opened by the request layer on `step_up_required`; the request is sent
again after the code is accepted, so the form that started it is not lost (the dialog is stacked on top of it). Field: `autocomplete=one-time-code`,
`inputmode=numeric`, digits only, focus on open and after a failure, the error is linked with `aria-describedby`, the dialog does not
unmount between tries (no flicker), Esc/Cancel give up and the action is not run. The tab for "Увійти в кабінет" is opened after the code when
the browser has no fresh mark (a blank tab would take the focus from the dialog).

## Consequences

- An attacker with only a stolen session cookie (XSS, a cookie leak) cannot do any action of the table without the authenticator code; with
  a code he gets 5 minutes, and the next 5 minutes need a new one.
- The first sensitive action after a sign-in needs the NEXT code (30 s wait at most): the code of the sign-in is spent. The dialog says so.
  The step of the next window is accepted at once (the +-1 window), so usually there is no wait.
- Marks and failure counters are in memory: not shared between processes (there is one: ADR 0017/0027), reset by a restart.
- E2E specs call `POST /auth/step-up` with the code of the next step (`e2e/support/step-up.ts`).

## Not decided here (asks of the owner)

- Whether branding, grants and the status change other than `closed` need it too (today they do not).
- Telegram on `login_locked` (see 5).
- Per-user (not per-session) cap of step-up failures if several sessions of one account are expected to be hostile.
