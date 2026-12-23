# ADR 0050: partners, quotas, partner cabinet and accruals (СА-10, ДП-10, P6.3, P6.4)

Date: 2026-12-29. Status: accepted.

## Context

SPEC-PLATFORM СА-10 and ДП-10: a partner creates its own clients, grants them access only within a quota set by the platform, sees its sales; the platform keeps the partner, the quota, a discount or commission and a report of sales and accruals. Today the platform has `owner` and `manager` only (ADR 0017), a client has no seller, and there is no payment register or price list yet (billing P2.x is not built), so an accrual cannot be derived from anything: it has to be entered.

## Decision

### Who a partner is

- **Table `Partner`** (a company) and **`PlatformUser.role = partner`** with `PlatformUser.partnerId`. A partner signs in through the same superadmin (`/admin/`, `/api/platform`), the same cookie, password + TOTP, the same sessions, step-up and lock rules; no new zone or origin (ADR 0027). A database CHECK ties the two: `role = partner` exactly when `partnerId` is set.
- **Invitation** is the team mechanism of СА-11 (ADR 0023): the owner adds a person to a partner, a one-time 30-minute link sets the password and the authenticator, only a hash of the token is stored. The person is created by the owner with a fresh step-up; a partner never invites or manages its own users (deferred).
- **`Organization.partnerId`** (nullable; null = a client of the platform) says whose client it is. A platform-only column: the tenant client cannot write it (`tenant.ts`), and `Partner`, `PartnerAccrual` are platform-only models.

### Deny by default for the partner

- `platformGuard()` without arguments still means `owner` + `manager`: **a partner passes no existing route**, none was edited to let it in. Only a route that names `'partner'` is open to it: `auth/me`, `auth/logout-all`, `auth/step-up` (a session needs them) and the partner routes below.
- The partner routes use one chain, `partnerHooks()` (`partners/access.ts`): `platformGuard('partner')`, then **`partnerScope`**, which re-reads the partner and refuses (403 `partner_suspended`) a suspended or missing one, then the per-login limit. The partner id is read by **`partnerIdOf(req)`** from the **session user**, nowhere else: no route reads a partner id from a body, a query or a path.
- Every client route of a partner loads the client with `where { id, partnerId: <session>, deletedAt: null }`; a foreign client, a client of nobody and a missing one are the same 404 (no IDOR, no existence leak). Lists filter by the same condition in the query itself.
- The route table test (`routes.test.ts`) lists every route with its roles, calls every route as every role including `partner`, and fails when a route is not in the table.
- Forbidden for a partner by construction (no route exists): deleting a client, `closed`, extending or changing the status of an access, limits, branches, slug, branding, impersonation, the catalogue, settings, team, journal, support, APK, monitoring and the other partners.
- **Throttle**: every partner route sits behind the platform per-address limit and an own per-user limit (120 reads and 20 changes a minute), checked after the guard.

### What a partner may do (`/api/platform/partner/*`)

- `GET overview` (name, quota and use, scheme), `GET clients`, `GET clients/:id`, `GET clients/options` (products on sale and plans), `POST clients` (name, ЄДРПОУ, region, contacts, reason), `POST clients/:id/entitlements`, `POST clients/:id/owner-invitation` (a fresh step-up; the first owner of the clinic), `GET accruals`, `GET report`.
- **A grant is a trial by plan** (audit decision 2026-12-29, replaces the first draft "trial or active up to 12 months"): product on sale + a plan of that product + dates + a note; the status is always `trial` (the body accepts no other value, 400) and the end is at most **`PARTNER_TRIAL_DAYS = 30`** days from today (one constant, `partners/schemas.ts`; `GET clients/options` returns `maxEnd` and `trialDays` from it, so the screen says what the server enforces). Limits, options and price come from the plan; discount 0; all branches; subscription kind only. A partner cannot set a limit, an option or a price of its own. A paid access (`active`), a longer term, an extension and a status change are the platform's. Open question for the product owner: whether a partner may later get `active` within a quota or a price ceiling.
- **What a partner sees of its own client**: the three limits the plan sells by (screens, branches, users), never the operator limit or options; a note of an access only when a login of this partner wrote it (`createdBy`), the platform's internal notes are never sent; contacts are the three fields typed when the client was created (person, phone, e-mail). The platform may edit them later; the partner sees the edited values of its own client (a decision: it is the partner's own client, there is no separate secret in those fields).
- **What a partner sees of its accruals**: no reason, no payment or access id, no source, no partner; the client name only while the client is still its own. After the platform gives the client to another partner, the old accruals stay with the old partner (their sums are history and are still counted in its report), but the row names no client ("Клієнта передано іншому партнеру"): the name now belongs to another partner's business.
- Creating a client and granting access write the journal like the staff routes (same entries, `after.partnerId`) with **`actorType = partner`**, so the journal (СА-13) shows partners and clients keep them hidden (`CLIENT_ACTOR_TYPES`).

### Quota

- `Partner.maxClients` and `Partner.maxAccesses`, both whole numbers `>= 0`, **default 0**: a new partner can do nothing until the platform grants room. Used = live clients of the partner (`deletedAt` null) and not closed accesses of those clients. The quota limits **what the partner does itself**: the platform may assign a client above the quota (the report shows the excess), and lowering a quota below use removes nothing (like ДП-6: what exists stays).
- The check and the insert run in **one transaction after `SELECT ... FOR UPDATE` of the Partner row**: parallel creations of one partner queue up on the row, so two requests cannot both take the last slot (tested with parallel requests). A row lock was chosen over `Serializable`: deterministic, no retries, and it also serialises against the owner changing the quota. The answer is 409 `quota_clients_exceeded` / `quota_accesses_exceeded` with the numbers, in Ukrainian.

### Scheme and accruals

- One scheme per partner: kind `discount` or `commission` and a percentage `rateBp` in hundredths of a percent, `0..10000` (0 to 100.00 %; CHECK). The kind is a label for the reader and the report; the arithmetic is the same.
- **`PartnerAccrual`**: partner, client, optional access and product, `baseKop`, the scheme **as it was** (`rateKind`, `rateBp`: a later change of the rate moves no old row), `amountKop`, `currency` (`UAH` only), `status` (`accrued` / `paid` / `cancelled`), `source` (`manual`; `payment` is reserved), `paymentId` (nullable, **no foreign key**: the future register will fill it), the Kyiv day `accruedOn`, a reason, who and when.
- **No prices are invented.** The platform owner or manager types the base (the sum of the sale in kopiykas, or hryvnias with kopiykas in the form) and the server computes the amount; a client price list does not exist. When the payment register arrives, an accrual is made from a payment (`source = payment`, `paymentId`) and the manual entry stays for corrections.
- **Arithmetic**: integers only. `amount = floor((base * rateBp + 5000) / 10000)`, i.e. a whole kopiyka, **half rounds up**, per accrual (the sum of the rounded rows is what the report shows, not a rounded sum). `base` is `1..2 000 000 000` kopiykas (20 million UAH), so the product is below 2.1e13, exact in a JS number and in `bigint`. The migration recomputes it in a CHECK, so code that miscounts cannot store a row.
- A base must belong to a client **of this partner now**, and an access must belong to that client.
- **`paid`** is a manual mark: owner only, fresh step-up, a reason, once (a paid row is final). **`cancelled`**: owner, step-up, reason, only from `accrued`; the row stays. A correction of a paid row is a new row by the owner (negative accruals are not supported yet). Rows are never deleted.
- **Report** (`GET /partners/report`, partner's own `GET /partner/report`): for a period of Kyiv days: per partner the clients (all and new), accesses granted, bases, accrued / paid / cancelled amounts (sum of kopiykas), by status. A partner sees only its own, with the same fields.

### Platform side (`/api/platform/partners*`)

| Route | Roles |
| --- | --- |
| list, card, report, options | owner, manager |
| create, edit (name, contacts, note, quota, scheme), assign a client, add accrual | owner, manager, each with a **fresh step-up** (audit: a manager sets money terms and moves clients between sellers only with a fresh authenticator code) |
| suspend, restore, add/disable/enable/reset a partner user, mark paid, cancel an accrual, delete a partner | owner + fresh step-up |

Every change takes `reason` and writes the journal in its own transaction (`partner.create`, `partner.update`, `partner.suspend`, `partner.restore`, `partner.delete`, `partner.client_assign`, `partner.accrual_create`, `partner.accrual_paid`, `partner.accrual_cancel`, `platform_user.create` for a partner user). A manager may change the scheme: it only affects later accruals.
- **Suspend** closes sign-in and every open session of the partner's users at once and `partnerScope` refuses an old cookie; the clients and their accesses are untouched (the boards, alerts and clinics work as before). Restoring is the owner's act.
- **Delete** is allowed only for a partner with **no client rows at all (a soft-deleted client counts) and no accruals**; its users are removed with it, the journal rows stay by email. Otherwise 409 `partner_in_use`: suspend instead.
- **Assign**: setting or changing `Organization.partnerId` (null removes it) with a reason; the target must be active. Accruals of the old partner stay with the old partner.
- The partner users do not appear in the team list (СА-11) and cannot be touched through its routes (404).

## Owner invitations by a partner (audit decisions)

- The invitation of the first owner of a clinic by a partner is **limited per day** (`partners/invitation-limits.ts`): 20 per partner and 2 per address across all partners, besides the clinic ceilings of the platform invitation (5 a day per client). The mail names the sender as «Партнер «X»», never the platform's administration.
- The ownership of the client and the partner's state are checked **inside the invitation's transaction** (after the lock of the client), together with `lockActivePartner`: a client given away, or a partner suspended, at that moment is refused.
- **Conscious decision, and a question for the owner of the product**: a partner can invite **its own address** as the owner of its client's clinic and so enter the clinic's cabinet as that clinic's owner, without impersonation. It is accepted because: the partner is the seller of that clinic and normally sets it up; the act needs a fresh step-up and a reason; it is journalled (`invitation.create`, actor type `partner`, masked address); it covers only its own clients; and the clinic owner, once set up, can see who else has access. If the owner of the product disagrees, the alternative is to let only the platform invite owners and to give the partner a request button.

## Not changed / deferred

- A partner cannot extend, change the status of, or close an access, edit a client, or see client users, screens or branches (P6.3 follow-up if the business wants it).
- A partner cannot manage its own users; a second login is added by the owner.
- Payment register, prices, invoices and automatic accruals: P2.x (billing). Negative accruals and a "paid" revert: with the register.
- The platform's own assignment of a client is not limited by the quota (only what the partner does itself is).
- The invitation of a clinic owner checks the ownership just before the invitation transaction, not inside it: a platform operator reassigning the client at that very moment could let one invitation through (accepted: an operator act, journalled).
- The staff screen enters an accrual against a client only; the server also takes an `entitlementId`, the screen does not offer it yet.
- The sign-in rows of a partner user are journalled as `platform` session events (they are events of an account, not of an act).
- Rate by product or by volume: one scheme per partner by decision.

## Consequences

- The partner role is the first non-staff role in the platform session. The cost of a slip in a guard is a partner reading another partner's clients, so the table test of every route for every role and the ownership filter in every query are the two safeguards; the security audit P6.5 covers both.
- A quota of zero by default means a created partner is useless until configured: intended.
- The row lock makes parallel changes of one partner sequential (a few per minute at most).
