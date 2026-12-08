---
description: Перейти з МедТабло на розробку платформи (після здачі МедТабло)
---
Перехід на план платформи. Виконуй по кроках і зупинись, якщо умова не виконана.

1. Перевір передумову: у `git tag` є `v1.0` (МедТабло здано) і в docs/PLAN.md немає невідмічених завдань. Якщо ні — повідом людину, що МедТабло ще не завершено, і нічого не змінюй.
2. Через `git-committer` створи гілку `platform-setup` від main.
3. Перенеси `docs/PLAN.md` у `docs/archive/PLAN-medtablo.md`, `docs/PROGRESS.md` у `docs/archive/PROGRESS-medtablo.md` (новий PROGRESS.md — з заголовком), скопіюй `docs/platform/PLAN-PLATFORM.md` у `docs/PLAN.md`.
4. Допиши в кінець CLAUDE.md вміст `docs/platform/CLAUDE-PLATFORM-SECTION.md` і додай рядки нових агентів у таблицю «Будують» (billing-engineer, sector-module-developer, superadmin-developer).
5. У `/next` (.claude/commands/next.md) у списку вибору агента додай: суперадмінка → `superadmin-developer`, білінг → `billing-engineer`, галузевий продукт → `sector-module-developer`.
6. Запиши в docs/QUESTIONS.md відкриті питання з розділу 9 SPEC-PLATFORM, що потрібні для етапу 1 (права на код, бренд/домен, тарифи, VPS) — якщо відповідей ще немає.
7. `git-committer`: коміт `chore(platform): switch plan to platform`, злиття в main.
8. Коротко повідом людину (українською): що змінено, які питання чекають відповіді, з якого завдання почнеться `/next`.
