# ADR 0018: client sign-in, clinic address and the owner role

Date: 2026-12-08. Status: accepted (product owner's decision). Task: P1.17 (`docs/PLAN.md`), КК-1, КК-5.

## Clinic address

- The branded page `/admin/<uuid>` shows the clinic's name and logo by design, so the existence of a
  clinic is **not hidden** on that page (as on suoq.pro).
- Every organization has a UUID. A slug is optional, set **only by the superadmin** at the client's
  request; by default there is only the UUID address.
- Sign-in, password reset and invitation acceptance answer the same way in the same time whether or
  not the clinic or the user exists.
- Opening `/admin/<uuid|slug>` is rate limited, to stop enumeration.
- No unauthenticated endpoint lists clinics. Pages under `/admin/*` are `noindex`.

## Base address

The cabinet's base address is configuration, never a literal in code: `PUBLIC_URL` + `/admin`.
The pilot customer's value is `display.itbells.app/admin/`. Whether it stays or moves to a separate
subdomain later is open (`docs/QUESTIONS.md`). This replaces the fixed `my.<домен>` address of the
cabinet in `docs/platform/ARCHITECTURE.md`.

## Client roles

- **Owner** is added now. The user the superadmin invites when creating a clinic becomes its owner.
  A clinic has exactly one owner, who cannot be deleted or demoted; ownership can only be
  transferred to another administrator. Only the owner will see payments once billing exists.
- Clinic invitations offer three roles: administrator, schedule editor, viewer.
- **Accountant** comes later, with billing (stage 2).

## Not decided yet

- What the previous owner becomes after a transfer. Assumed: administrator.
- How a clinic created before this change (the pilot) gets its owner. Proposed: the superadmin picks
  one of its administrators.
- Recovery when the owner is unreachable (left the clinic, lost the mailbox). Proposed: the
  superadmin transfers ownership, with a reason in the audit journal.

## Update 2026-12-11 (ADR 0027): cabinet address

The history above stays as it was. The decision on the base address is now made: the cabinet lives on
`display.itbells.app/organization/login`, the branded page is `/organization/<slug|uuid>` (not `/admin/<uuid>`).
`/admin/` now belongs to the superadmin. The base path is `CABINET_BASE_PATH` (default `/organization`), the origin is
`PUBLIC_URL`/`CABINET_ORIGIN`; there is no separate cabinet subdomain and no redirect from the old `/admin/`. Everywhere
this ADR says `/admin/<uuid|slug>` read `<CABINET_BASE_PATH>/<uuid|slug>`; the rules (same answer and time, rate limit,
no list of clinics, `noindex`) are unchanged. "Not decided yet" items stay as written. See `docs/adr/0027-single-origin-paths.md`.
