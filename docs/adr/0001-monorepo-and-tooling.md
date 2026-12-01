# ADR 0001: Monorepo and tooling

Status: accepted (task 1.1)

## Context

One developer, 14 days, VPS with 2 GB RAM, several apps (server, admin, player, Android) sharing types and validation.

## Decision

- npm workspaces: `apps/server`, `apps/admin`, `apps/player`, `packages/shared`, `apps/android` (Gradle, outside npm workspaces).
- TypeScript strict everywhere; `packages/shared` has no Node/DOM dependencies and is consumed as source: its `package.json` has `main`/`types` pointing at `src/index.ts`, resolved through the npm workspace symlink (no aliases, no project references), no separate publish step.
- ESLint + Prettier at the root, Vitest for unit/integration, Playwright for e2e.
- Root scripts: `dev`, `check` (tsc --noEmit + eslint + vitest), `build`, `test:e2e`, `db:*`.
- Dependency rule: `apps/*` import only `packages/shared`, never each other. Cycle check (`npx madge --circular`) to be added before the first Milestone.

## Alternatives

- pnpm/Turborepo/Nx: faster caches, but extra tooling for no gain at this size. Rejected.
- Separate repos: duplicated types, hard sync. Rejected.

## Consequences

- Single `npm install`, one `npm run check` gate.
- No build cache; acceptable at this size. Revisit only if `check` exceeds ~2 min.
