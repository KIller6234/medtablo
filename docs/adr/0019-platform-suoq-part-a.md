# ADR 0019: impersonation, limits, extension and branding (part А)

Date: 2026-12-08. Status: accepted; confirmed by the owner (QUESTIONS items 1-5) the same day. Source: `docs/PROMPT-suoq-features.md` part А; builds on ADR 0017, 0018.
Where the task and the older platform documents differ, the newer task wins; see `docs/QUESTIONS.md`.

## Data (one additive migration)

- `Branch(id, organizationId, name, address, createdAt, updatedAt)`: minimal, no data is moved.
  `Screen.branchId` and `User` stay optional; a row without a branch is not restricted by branch access.
- `Organization`: `maxBranches?`, `maxScreens?`, `maxUsers?` (null = unlimited), `displayName?`,
  `brandColor?`, `uuid` (unique, generated), `slug?` (unique, set by the superadmin only).
  The logo stays in `OrganizationLogo` (ADR 0016); the dead column `logoUrl` is not revived.
- `Entitlement`: `branchIds String[]` (empty = all), `limits.operators` (optional), `kind`
  (`subscription` | `no_subscription`), `endsAt` nullable only for `no_subscription`.
- `Role` (client users) gains `owner`; at most one owner per organization (partial unique index).
- `PlatformUser.canImpersonate` (default false; the platform owner always may).
- `Session.impersonatedBy?`, `AuditLog.impersonatedBy?`; rows with it are immutable like platform rows.
- Extension history is the platform `AuditLog` (`before`/`after`/`reason`), no extra table.

## Limits

The effective limit is the stricter of the organization cap and the entitlement limit. Checked only in
`entitlements.check`, at creation time; existing objects keep working. The error is
`limit_reached` with the number: «Ваш тариф дозволяє N екранів, зверніться до адміністратора платформи».

## Extension (А3)

Period 1/3/6/12 months or a date, with a comment. Counted from the current end while it is in the
future, otherwise from today (Europe/Kyiv days). The status becomes `active`. A closed entitlement is
not extended. `no_subscription` has no end, shows its own badge and is not extended.

## Impersonation (А1)

- The superadmin lives on its own origin, so it cannot set the cabinet's cookie. It asks for a
  one-time ticket (60 s, single use, stored hashed); the cabinet exchanges it for a session.
- The session lasts 30 minutes, not renewable, acts with the owner's permissions, and carries
  `impersonatedBy`. The platform session is untouched. No client password is involved.
- It never creates or counts as a client user, and ends when the platform user is disabled.
- Refused with 403 `impersonation_forbidden`: every change of users (including passwords, emails,
  roles, ownership), the own password change, deleting the organization, payment. New routes of these
  kinds must be added to the same list (a route-table test enforces a choice for every unsafe route).
- Journal: start and end as platform rows with the organization; every change as a row the client
  can see, actor «Підтримка платформи», without IP, with `impersonatedBy`.

## Branding (А4)

PNG or JPEG (and the already supported WebP) up to 1 MiB, type decided by content; SVG is refused.
The branded page `/admin/<uuid|slug>` follows ADR 0018 (rate limit, noindex, no list of clinics).
Invitations and password reset stay in P1.17. Edited by the superadmin and the organization owner.
