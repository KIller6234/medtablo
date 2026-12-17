# ADR 0017: platform superadmin MVP

Date: 2026-12-08. Status: accepted. Sources: `docs/platform/SPEC-PLATFORM.md`, `docs/platform/ARCHITECTURE.md`.

## Scope

In: platform data model, `entitlements.check` with the screen limit, `apps/superadmin` (sign-in with TOTP,
roles owner and manager), СА-2, СА-5 (read only), СА-13, ДП-1, ДП-2, ДП-3 (manual), ДП-8 (manual), ДП-11.

Out: billing, OTA APK, monitoring, impersonation, partners, mail, migration of МедТабло data
(Branch, Zone, ScheduleItem), daily status job, suspended/closed behaviour of the admin and the player.

## Data

- `Organization` gains `edrpou`, `contacts`. The existing unused `region` (oblast slot 0..26) is the
  client's region.
- `Product(code PK)`: the five codes are inserted by the migration (reference data). `medical` is
  `on_sale`, the rest `draft`. Only `on_sale` products can be granted.
- `Plan`, `Entitlement`, `PlatformUser`, `PlatformSession`.
- At most one non-closed `Entitlement` per organization and product (partial unique index).
- `AuditLog` gains `actorType` (platform | partner | client | system, default client), `before`,
  `after`, `reason`; `organizationId` becomes nullable (platform actions without a client). The client
  journal shows only client and system rows, so platform staff names and IPs never reach a client.
  Platform rows are never updated or deleted.

## Entitlement check

`entitlements.check(orgId, productCode, need)` is the only place that reads status and limits.
Reasons: `no_access`, `not_started`, `suspended`, `closed`, `limit_reached`, `option_disabled`.

The screen limit is enforced when a screen is connected (ДП-6); connected screens keep working.
Until the data migration (P1.3) an organization **without any entitlement** (`no_access`) stays
unlimited, so existing МедТабло installations do not change.

Alerts do not call the check (ДП-5).

Manual extension of a `past_due` or `suspended` entitlement with a future end makes it `active`.
A closed entitlement cannot be changed back by extension: grant a new one.

## Platform access

- Routes only under `/api/platform/*`, own cookie `medtablo_platform_session` (since ADR 0027: `__Secure-medtablo_platform`, `Path=/api/platform`, `SameSite=Strict`), own session table,
  8 h absolute lifetime. A client session never opens them and vice versa.
- TOTP (RFC 6238, node:crypto) is mandatory: the secret is created together with the user by the CLI
  `platform:create-user` and printed once. There is no password-only state and no enrolment page.
  A used time step cannot be used again.
- The TOTP secret is stored encrypted (AES-256-GCM) with `PLATFORM_KEY_SECRET`. Outside production it
  falls back to `SESSION_SECRET`. In production without `PLATFORM_KEY_SECRET` and
  `PLATFORM_ORIGINS` the platform routes are not registered; the rest of the server works as before.
- CSRF: unsafe platform requests need an Origin from `PLATFORM_ORIGINS` (dev default
  `http://localhost:5175`, `http://localhost:5275`).
- Five failed sign-ins lock the account for 5 minutes; sign-in is rate limited per IP.
- Every change needs a `reason` (400 without it) and writes an `AuditLog` row with `before`/`after`
  in the same transaction as the change.

| Area | owner | manager |
| --- | --- | --- |
| Clients: list, card, create | yes | yes |
| Grant, extend, change status | yes | yes |
| Product catalogue: read | yes | yes |
| Product catalogue: edit | yes | no |
| Screens (read only) | yes | yes |
| Entitlement history in the client card | yes | yes |
| Platform audit journal (СА-13) | yes | no |

IP allowlist and the separate subdomain are deployment tasks (P1.15) and are not done yet.

## Update 2026-12-15 (Milestone "Етап 1")

"IP allowlist and the separate subdomain are not done" is outdated: the allowlist exists (ADR 0024, `PLATFORM_IP_ALLOWLIST`, off by default; the owner decided not to use it) and there is no subdomain (ADR 0027). "Out: Branch, Zone, ScheduleItem": `Branch` came with ADR 0019/0030; Zone and ScheduleItem are deferred on purpose (ADR 0031). The platform roles are `owner` and `manager` in use; `tech`, `support`, `accountant` exist in the enum for later stages.
