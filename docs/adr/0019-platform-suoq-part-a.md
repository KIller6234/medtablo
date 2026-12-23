# ADR 0019: impersonation, limits, extension and branding (part А)

Date: 2026-12-08. Status: accepted; confirmed by the owner (QUESTIONS items 1-5) the same day. Source: the SuoQ-inspired feature brief (part А, file removed); builds on ADR 0017, 0018.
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
- Also refused in a support session (decision after the audit of 2026-12-08, A1-1 and A1-3):
  `PUT /api/settings/alerts`, `POST /api/settings/alerts/test` (start and «Відбій» of a test alarm),
  `PUT /api/settings/queue` and `POST /api/settings/queue/check`. Why: a third party must not change
  what warns people in a hospital or start a fake air-raid alarm on every board (a safety event that
  the clinic journal would blame on its own owner), and the queue address together with the stored key
  can be pointed at a host that collects the key; «Перевірити зараз» sends that key out. Allowed on
  purpose, because editing the schedule is the point of support: schedule, doctors, floors, screens,
  languages, import, look and branding. Everything new stays closed by default. Unpairing a screen (`POST /api/screens/:id/unpair`) stays allowed in a support session, like editing or deleting a screen: it is part of fixing a clinic's screens, it is journalled as the platform support, and the clinic pairs the screen again with a new code. The support session has its own rate-limit bucket (`support:<sessionId>`) with the same limits, so staff traffic and the owner's own work do not use each other's quota. `CABINET_ORIGIN` must be https in production (http only in development and tests).
- The cabinet link: the server builds `<CABINET_ORIGIN>/admin/impersonate#ticket=…` (a fragment: never sent to a server, so not in the nginx access log) from the
  configuration only (https in production); without `CABINET_ORIGIN` the link is relative (dev, one
  origin through the proxy). Never from Host or from the client. The superadmin follows only a
  relative or http(s) URL with exactly that path and one `ticket` parameter in the fragment, no query, no credentials. It opens
  the blank tab on the click and fills it after the answer; when the browser blocks it, the dialog
  shows the one-time link.
- A support session destroyed as a side effect (owner's password or ownership changed, staff access
  revoked, server CLI) is closed with an `impersonation.end` row, reason «revoked»; bulk deletes of a
  user's sessions skip support sessions. Expired tickets are removed by the platform purge job.
- Journal: start and end as platform rows with the organization; every change as a row the client
  can see, actor «Підтримка платформи», without IP, with `impersonatedBy`.

## Branding (А4)

PNG or JPEG (and the already supported WebP) up to 1 MiB, type decided by content; SVG is refused.
The branded page `/admin/<uuid|slug>` follows ADR 0018 (rate limit, noindex, no list of clinics).
Invitations and password reset stay in P1.17. Edited by the superadmin and the organization owner.

## Update 2026-12-15 (ADR 0027)

Cabinet addresses changed: the cabinet lives on `<CABINET_ORIGIN><CABINET_BASE_PATH>` (default `/organization`), the superadmin on `/admin/`, one origin. The impersonation link is `<CABINET_ORIGIN>/organization/impersonate#ticket=…`, the branded page is `/organization/<uuid|slug>`. The text above keeps the old `/admin/` paths as written at the time.

## Update 2026-12-15 (Milestone "Етап 1")

"`Branch` minimal, no data is moved" was true for this ADR; floors and doctors now carry `branchId` (ADR 0030) and `migrate-existing-org` assigns the first branch (ADR 0034). `Screen.branchId` is still never set by pairing: the limit per branch and `Entitlement.branchIds` for screens are not enforced (see the review of the Milestone).
