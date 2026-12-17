# ADR 0035: server module boundaries, tenant clients and raw SQL

Date: 2026-12-15. Status: accepted (architecture review for the Milestone "Етап 1"; records what the code does and the rules for new code).
Builds on `docs/ARCHITECTURE.md`, ADR 0012 (writes notify boards), 0017, 0019, 0022.

## Decisions

1. **Layers of `apps/server/src`.** `platform/` (superadmin: UNSCOPED client, routes under `/api/platform/*`, registered through
   `platform/modules.ts`), cabinet modules (`auth`, `users`, `floors`, `doctors`, `languages`, `settings`, `appearance`, `logo`, `switcher`,
   `audit`, `queue`, `alerts`: tenant-scoped client), board modules (`screens`, `realtime`: screen token, no session) and process-wide jobs
   (`jobs`, `monitoring`, `notify`, `mail`). A module never imports another module's route file.
2. **The platform core that the cabinet may import** is a short list: `platform/entitlements/*` (`check`, `assertCanCreate`, `CLIENT_PRODUCT`),
   `platform/roles`, `platform/audit` (writer), `platform/csrf`, `platform/clients/dates`, `platform/status/transitions`. Everything else of
   `platform/` is closed to the cabinet. In the other direction `platform/*` may use `auth/passwords`, `auth/impersonation*`, `users/invitations`
   (owner invitation), `screens/liveness`, `jobs/access-status`, `apk/*`, `appearance/branding`, `logo/store`. Both lists are the observed
   state; a new edge needs a line here. When stage 2 (billing) adds code, move the "core" files to a neutral `core/` folder (one task, no
   behaviour change) instead of growing the two-way imports.
3. **Tenant client** (`tenant.ts`, `tenant-relations.ts`): the cabinet reaches data only through `forOrganization` (adds `organizationId`,
   refuses nested writes and relations to platform tables, `Entitlement` read-only, `AuditLog` append-only and client actors only, platform
   columns of `Organization` immutable). Every model must be classified in `TENANT_MODELS`/`PLATFORM_ONLY_MODELS` and in
   `REALTIME_MODELS`/`REALTIME_IGNORED_MODELS` (tests derive the list from the generated client). New table = a conscious entry in both.
4. **Reviewed unscoped paths** (the only code allowed to use the plain client in cabinet code): `auth/unscoped.ts` (lookups before the
   organization is known, tokens by hash), `alerts/unscoped.ts` and `queue/unscoped.ts` (read-only lists of organizations for the one
   process-wide scheduler), `auth/impersonation.ts` (ticket exchange), `screens/pair-service.ts`/`screens/guards.ts` (screen by token or code),
   `logo/routes.ts` (public logo by token), `auth/email-verification.ts`, `auth/recovery.ts`, `users/reset-password.ts` (public one-time links).
   Every one is read by hash/code or keyed by an id resolved there. Adding another needs an entry here and a security review.
5. **Raw SQL.** Allowed only: `languages/service.ts` (translations key removal, `organizationId` in every WHERE, then `$markWritten()` because raw
   SQL skips the realtime hook), `platform/*` and the CLIs on the unscoped client (locks `FOR UPDATE`, aggregates, ADR 0033/0034), and the health
   `select 1`. A raw write on a tenant model must filter by `organizationId` itself and call `$markWritten()`.
6. **Type-only cycles.** `madge --circular` reports 11 cycles; all are `import type` (`platform/modules.ts` <-> its modules for
   `PlatformModule`, `users/invitations.ts` <-> `users/service.ts` for `ScopedDb`). They are harmless at run time. The CI check must run madge
   with type imports skipped (`--ts-config` plus `detectiveOptions.ts.skipTypeImports: true`), so a real cycle is not hidden by these. Move
   `PlatformModule` and `PlatformDeps` to `platform/module-types.ts` when touching the file next.
7. **Shared contract.** `packages/shared` holds Zod schemas and pure logic used by server, admin, player and superadmin (no `node:` or DOM
   imports; checked). Platform API shapes (entitlement status, options, limits, product codes) are NOT in it yet: `apps/admin` and
   `apps/superadmin` repeat the status strings. Before billing (stage 2) move them to `packages/shared/src/platform/`.
