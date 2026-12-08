# Пакет «Платформа» для Claude Code

Розпакуйте вміст у корінь проєкту МедТабло (туди, де лежать CLAUDE.md і docs/). Нічого з наявного не перезаписується: додаються лише нові файли.

Що додається:

- docs/platform/SPEC-PLATFORM.md — ТЗ платформи
- docs/platform/ARCHITECTURE.md — модель даних і механізми (доступи, білінг, OTA APK)
- docs/platform/PLAN-PLATFORM.md — детальний план 6 етапів
- docs/platform/PRICING.md — тарифи (пропозиція)
- docs/platform/CLAUDE-PLATFORM-SECTION.md — розділ, який команда допише в CLAUDE.md
- .claude/skills: multi-tenancy, product-access, billing, sector-module
- .claude/agents: superadmin-developer, billing-engineer, sector-module-developer
- .claude/commands/start-platform.md — команда переходу

Порядок:

1. Доробіть МедТабло до тегу v1.0 (план МедТабло не чіпається).
2. У Claude Code: /start-platform — перенесе план МедТабло в архів, увімкне план платформи, допише правила в CLAUDE.md.
3. Відповідайте на питання в docs/QUESTIONS.md (права на код, бренд, тарифи, VPS) і запускайте /next.
