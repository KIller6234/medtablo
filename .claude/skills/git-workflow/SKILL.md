---
name: git-workflow
description: Правила Git у МедТабло — гілки, Conventional Commits, що можна й не можна комітити, теги етапів — використовуй перед кожним комітом, злиттям гілки чи тегом.
---

# Git у МедТабло

## Гілки

- `main` — завжди робочий стан (зелений `npm run check`).
- Робоча гілка на день плану: `day-01-skeleton`, `day-03-mvp`, `day-06-alerts` … Створюється на першому завданні дня від свіжого `main`.
- Після закриття Milestone (`/review` — усе OK): `git merge --no-ff` у `main` + тег `v0.<день>` (`v0.3-mvp`, `v0.6`, `v0.9`, `v0.12`, `v1.0`).
- `git push --force`, `rebase` опублікованих гілок, `reset --hard` чужої роботи — заборонено.

## Формат коміту (Conventional Commits, англійською)

```
<type>(<scope>): <що зроблено, наказовий спосіб, ≤ 72 символи>

<чому і що важливо знати — 1–5 рядків, якщо зміна не очевидна>

Plan: <номер завдання, напр. 2.3>
```

- `type`: `feat` нова можливість · `fix` виправлення · `test` лише тести · `refactor` без зміни поведінки · `perf` · `docs` · `style` (верстка/форматування) · `build` (залежності, збірка) · `ci` · `chore` (решта) · `security` (виправлення з аудиту).
- `scope`: `server`, `admin`, `player`, `shared`, `db`, `alerts`, `queue`, `i18n`, `android`, `deploy`, `docs`.
- Ламаюча зміна API/БД — `feat(db)!: ...` + рядок `BREAKING CHANGE: ...`.
- Приклади:
  - `feat(admin): import doctors from excel template` + `Plan: 2.3`
  - `fix(player): keep shelter address visible on 4k alarm screen`
  - `security(server): redact queue api key from settings response`

## Один коміт — одна логічна зміна

- Тест і код, що його проходить, — в одному коміті.
- Не змішувати рефакторинг і нову функцію; форматування цілих файлів — окремим `style:` комітом.
- Типово 1–4 коміти на завдання плану.

## Перед комітом — обов'язково

1. `git status` і `git diff --staged` — переглянути **кожен** файл. Додавати файли поіменно (`git add <шлях>`), не `git add -A`.
2. `npm run check` — зелений (для `docs:`-комітів можна пропустити).
3. Не потрапляє в коміт: `.env*` (крім `.env.example`), ключі, `*.keystore`, дампи БД, `node_modules`, `dist`, звіти Playwright, файли > 1 МБ (крім `reference/` і бінарних ассетів, погоджених у ADR).
4. Пошук секретів у staged: `git diff --staged | grep -inE "(token|secret|password|api[_-]?key)\s*[:=]\s*['\"][^'\"]{8,}"` — має бути порожньо.
5. Відмітка `[x]` у `docs/PLAN.md` і рядок у `docs/PROGRESS.md` — в тому ж коміті, що й завершення завдання.

## Push

Якщо налаштовано `origin`: `git push -u origin <гілка>` після кожного завдання (резервна копія роботи). Якщо remote немає — не створювати, записати в `docs/QUESTIONS.md` одним рядком (один раз).
