# Як запустити Claude Code, щоб він зробив МедТабло сам

## 1. Підготовка (один раз)

1. Встанови Node.js 20 LTS, Git і Docker Desktop (для PostgreSQL). Для Android-частини — Android Studio (JDK + SDK).
2. Встанови Claude Code: `npm install -g @anthropic-ai/claude-code`, потім у терміналі `claude` і увійди своїм акаунтом.
3. Розпакуй цю папку, наприклад у `C:\dev\medtablo`, і зроби з неї репозиторій:
   ```
   cd C:\dev\medtablo
   git init
   git add .
   git commit -m "chore: project kit"
   ```
   Щоб коміти одразу йшли в резервну копію, створіть приватний репозиторій на GitHub і підключіть його: `git remote add origin <адреса>` — `git-committer` сам пушитиме після кожного завдання.
4. Скопіюй `.env.example` у `.env` і впиши `SESSION_SECRET` (будь-який довгий випадковий рядок), `SEED_ADMIN_PASSWORD`, а коли буде — `ALERTS_TOKEN`.

## 2. Старт

```
cd C:\dev\medtablo
claude
```

Встав перше повідомлення:

```
Прочитай CLAUDE.md, docs/PLAN.md, docs/SPEC.md і docs/ALERTS.md, подивись reference/prototype,
.claude/agents і .claude/skills. Потім виконуй план силами агентів з першого завдання, строго за правилами з CLAUDE.md, і не зупиняйся,
доки не закінчиш День 3 (MVP) або не впрешся в питання, яке можу вирішити тільки я.
```

Далі щодня достатньо написати `/next` — він бере наступні завдання й розподіляє їх між агентами. `/review` — рев'ю етапу всіма агентами-перевіряльниками. `/audit` — позаплановий аудит безпеки, швидкодії й доступності. `/deploy` — підготовка релізу й команди для сервера. `/status` — короткий звіт, де ви зараз.

Перевірити, що агенти підхопились: команда `/agents` має показати 16 агентів.

## 3. Щоб він менше питав

- Дозволи на звичайні команди (npm, git, docker, gradle) вже прописані в `.claude/settings.json`.
- Для довгої автономної роботи натисни `Shift+Tab`, щоб увімкнути автоприйняття змін.
- Читати `.env`, робити `git push --force` і заходити на сервер по SSH йому заборонено — це роби сам або дозволяй вручну.

## 4. Що робиш ти

- Раз на день відкривай `docs/QUESTIONS.md` і відповідай на питання. Найімовірніше там буде: токен alerts.in.ua, доступ до VPS Hostpro, домен, розклад від замовника, адреси укриттів.
- Після кожного Milestone (дні 3, 6, 9, 12, 14) сам відкрий адмінку й табло і проклацай чекліст приймання з `docs/PLAN.md`.
- Деплой на VPS виконуй сам за інструкцією, яку він підготує в `deploy/`: доступ по SSH агенту навмисно не дано.

## Що в папці

| Файл | Навіщо |
|---|---|
| `CLAUDE.md` | Головна інструкція: стек, правила роботи, доменні правила (поверхи, мови, тривоги, черга), безпека |
| `docs/PLAN.md` | 14-денний план із чекбоксами та чеклистами приймання |
| `docs/SPEC.md` | Повне ТЗ (з .docx) |
| `docs/ALERTS.md` | Інтеграція з alerts.in.ua: запити, коди статусів, порядок областей, ліміти |
| `docs/PROGRESS.md`, `docs/QUESTIONS.md` | Сюди Claude пише прогрес і питання до тебе |
| `.claude/agents/` | 16 агентів: 9 будують (architect, developer, database-engineer, ui-designer, i18n-specialist, integrations-engineer, android-developer, devops-engineer, technical-writer), git-committer — пише коміти, гілки й теги, 6 перевіряють (code-reviewer, test-engineer, security-auditor, performance-engineer, accessibility-auditor, product-owner) |
| `.claude/skills/` | 15 скілів: git-workflow, architecture, feature-dev, database, ui-design, accessibility, i18n, integrations, android-tv, devops, performance, testing, security, code-review, documentation |
| `.claude/commands/` | Команди `/next`, `/review`, `/audit`, `/deploy`, `/status` |
| `docs/SECURITY.md` | Звіти аудитів безпеки |
| `reference/prototype/` | Робочий прототип v2: еталон вигляду й логіки |
| `reference/schedule-template.xlsx` | Шаблон розкладу замовника для імпорту |
| `reference/TZ.docx` | ТЗ у Word |
