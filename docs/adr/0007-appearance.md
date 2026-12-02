# ADR 0007: Board appearance (themes, large text)

Status: accepted (retroactive, task 3.3)

## Context
SPEC 6.7.3: 3 themes and a large-letters mode, one look per organization for all its screens.

## Decision
- Stored as two columns on `Organization` (`theme` default `blue`, `largeText`), not in `Settings` JSON: they are read on every `/api/player/state`, are tiny and need no migration of JSON shapes. Alerts/queue/langRotation stay in `Settings`.
- Contract in `packages/shared/src/schemas/appearance.ts` (`THEME_IDS`, `appearanceSchema`, strict update schema, `toLook` with fallback to `blue` for unknown stored values). Palettes and contrast helpers live in `packages/shared/src/appearance/` (pure, tested for WCAG AA) and are used by both the admin preview and the player.
- API: `GET/PUT /api/appearance` (read any role, write admin only), audited; the player receives only `look` in `PlayerState`.
- Admin preview imports the same palettes, so preview and board cannot drift.

## Alternatives
Per-screen look (not in SPEC); CSS files per theme served separately (extra request, breaks offline cache).

## Consequences
A new theme = one id + one palette in shared. The alert screen (6.4) uses its own red/yellow colours and ignores the theme.
