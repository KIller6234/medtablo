# Пакет «Платформа»: що це було і де його вміст тепер

Раніше в корені проєкту лежав файл `README-PLATFORM.md`: це була інструкція з розпакування пакета «Платформа» поверх проєкту МедТабло. Пакет давно розпаковано, кроки виконано, тому корінь тепер має звичайний `README.md`, а історичний вміст перенесено сюди без втрат (стан на 2026-12-15 допомагає зрозуміти, звідки взялись файли).

## Що додав пакет

- `docs/platform/SPEC-PLATFORM.md`: ТЗ платформи
- `docs/platform/ARCHITECTURE.md`: модель даних і механізми (доступи, білінг, OTA APK)
- `docs/platform/PLAN-PLATFORM.md`: детальний план 6 етапів
- `docs/platform/PRICING.md`: тарифи (пропозиція)
- `docs/platform/CLAUDE-PLATFORM-SECTION.md`: розділ, який команда дописує в `CLAUDE.md`
- `.claude/skills`: `multi-tenancy`, `product-access`, `billing`, `sector-module`
- `.claude/agents`: `superadmin-developer`, `billing-engineer`, `sector-module-developer`
- `.claude/commands/start-platform.md`: команда переходу

## Порядок із початкової інструкції (виконано)

1. Доробити МедТабло до тегу `v1.0` (план МедТабло не чіпається).
2. У Claude Code: `/start-platform` переносить план МедТабло в архів, вмикає план платформи, дописує правила в `CLAUDE.md`.
3. Відповісти на питання в `docs/QUESTIONS.md` (права на код, бренд, тарифи, VPS) і запускати `/next`.

## Що з цього актуально зараз

План етапів і поточні задачі ведуться в `docs/PLAN.md` (раунди R1–R3) і `docs/platform/PLAN-PLATFORM.md`; відкриті питання в `docs/QUESTIONS.md`; архітектура з поправками ADR 0031: `docs/platform/ARCHITECTURE.md`.
