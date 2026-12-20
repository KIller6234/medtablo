# ADR 0043: read-only API key of an organization (P6.7)

Date: 2026-12-22. Status: accepted (owner decision: the key only READS the schedule, with rotation and limits; notes are not part of the answer).

## Context

Third-party systems of a clinic (accounting, its own site backend) need the doctors' schedule. The widget key (ADR 0040) is a public identifier for a page; this one is a credential and must never be readable again after creation.

## Decision

- Table `ApiKey` (migration `20261222100000_api_key`): `prefix` (8 characters), `keyHash` (SHA-256 hex, unique), `label`, `createdBy`, `revokedAt`, `lastUsedAt`. The key `mtk_` + 43 base64url characters (256 bits) is returned once by create and rotate (`cache-control: no-store`) and never stored. Max 3 active keys per organization. Tenant model (TENANT_MODELS, RELATIONS, isolation test); realtime-ignored.
- Cabinet: `/api/api-keys` (list, create, `:id/regenerate`, `:id` delete), admin only, option `api` (now enforced; `OPTIONS_NOT_ENFORCED` is only `branding`). Not available to a support session (impersonation policy). Revoke stays open in a read-only cabinet. Journal `apikey.create|regenerate|revoke`: prefix and label only, never the key or its hash.
- Public: `GET /api/public/v1/schedule`, `Authorization: Bearer`, no cookie, GET only (no HEAD). Lookup by hash through one unscoped read (`public-api/unscoped.ts`) with a constant-time comparison; no key cache, so a revoke or rotation acts at once in every process. Every refused key answers the same 401. Access rules are the widget's (ADR 0040 section 8) with the option `api`: closed, not started, no record or option off = 403, suspended = served with `stale: true`; branches of the access are respected, the key itself has no branch scope.
- Limits (per process, like the widget): 120 requests/min per address counted before the key is checked, 20 failed checks/min per address (then 429 for that address), 60/min per key. Excluded from the global cabinet limiter.
- Floors are read for the doctors' floors only (a floor without doctors is not listed); every answer, errors too, has `cache-control: no-store` and `Vary: Authorization`.
- Output is an allow-list (`publicScheduleSchema`, strict): organization, branches, floors, doctors with hours and translations of `spec` and `name`. The doctor's note is not given out: it is free text and may hold what must not leave the clinic. No ids, no shelters, no queue, no alerts.
- Deleting a client revokes its keys.

## Consequences

Brute force of a 256-bit key is impractical; the address limits only protect the server. Limits are in memory: with several Node processes each has its own window. Like the widget, the API does not give the notes; the owner may add them by a separate decision.
