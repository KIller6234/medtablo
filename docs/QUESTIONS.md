# Питання до людини

Claude записує сюди все, що блокує роботу (секрети, доступи, суперечності в ТЗ). Людина відповідає під питанням і пише «готово».

- origin is not configured; push skipped (add a remote to enable backups).

- [ ] `.env.example` (переписаний у 1.1, без значень секретів за словами developer) лишається untracked: його читання заблоковане deny-правилом, тож агенти не можуть його перевірити. Перегляньте файл, і якщо там немає секретів, закомітьте: `git add .env.example && git commit -m "build(root): add .env.example"`. Або напишіть «готово» тут, і git-committer додасть його.

- [ ] (не блокує) Продуктивність: проєкт лежить на `/mnt/d` (9p/drvfs), через це `npm run check` ≈ 3 хв, холодний старт сервера ≈ 40 с. Заміри test-engineer: на Linux-ФС (`~/medtablo`) у 10–18 разів швидше. Рекомендація: перенести робочу копію в `~/medtablo` (`git clone` + `npm ci`), а `/mnt/d` лишити для бекапу. Скажіть, чи переносити; до відповіді працюємо на `/mnt/d`.

<!-- tooling-approvals:start -->
- [ ] **Зовнішні скіли й агенти, що чекають підтвердження** (`/wire-skills`, 2026-12-01). Автоматично НЕ вмикались. Напишіть, які дозволити (хоча б перегляньте теку з `SKILL.md` перед згодою):
  - `superpowers:brainstorming` (plugin:superpowers, `~/.claude/plugins/synced/024682b7-51a4-4856-b8a3-6b8ea20b0cbd_2b6bb7b0-5d43-4c58-8ca9-8a632956aeec/6ba53849-2ee0-4cf0-957e-31c122ea1dd1/skills/brainstorming/SKILL.md`): Брейншторм перед новим модулем; має скрипти. Підтвердження потрібне: має скрипти або хуки.
  - `superpowers:finishing-a-development-branch` (plugin:superpowers, `~/.claude/plugins/synced/024682b7-51a4-4856-b8a3-6b8ea20b0cbd_2b6bb7b0-5d43-4c58-8ca9-8a632956aeec/6ba53849-2ee0-4cf0-957e-31c122ea1dd1/skills/finishing-a-development-branch/SKILL.md`): Злиття/PR гілки; конфліктує з git-committer. Підтвердження потрібне: видалення/примусові дії, коміти/гілки/злиття.
  - `superpowers:systematic-debugging` (plugin:superpowers, `~/.claude/plugins/synced/024682b7-51a4-4856-b8a3-6b8ea20b0cbd_2b6bb7b0-5d43-4c58-8ca9-8a632956aeec/6ba53849-2ee0-4cf0-957e-31c122ea1dd1/skills/systematic-debugging/SKILL.md`): Метод пошуку першопричини перед виправленням. Підтвердження потрібне: має скрипти або хуки.
  - `superpowers:using-git-worktrees` (plugin:superpowers, `~/.claude/plugins/synced/024682b7-51a4-4856-b8a3-6b8ea20b0cbd_2b6bb7b0-5d43-4c58-8ca9-8a632956aeec/6ba53849-2ee0-4cf0-957e-31c122ea1dd1/skills/using-git-worktrees/SKILL.md`): Створює worktree і гілки; не поєднується з процесом гілок днів. Підтвердження потрібне: коміти/гілки/злиття.
  - `superpowers:writing-plans` (plugin:superpowers, `~/.claude/plugins/synced/024682b7-51a4-4856-b8a3-6b8ea20b0cbd_2b6bb7b0-5d43-4c58-8ca9-8a632956aeec/6ba53849-2ee0-4cf0-957e-31c122ea1dd1/skills/writing-plans/SKILL.md`): Як розбивати завдання на кроки; допоміжний для docs/PLAN.md. Підтвердження потрібне: коміти/гілки/злиття.
  - `api-design-principles` (user, `~/.claude/skills/api-design-principles/SKILL.md`): Принципи REST (коди статусів, пагінація, помилки) для API адмінки. Підтвердження потрібне: має скрипти або хуки.
  - `ui-ux-pro-max` (user, `~/.claude/skills/ui-ux-pro-max/SKILL.md`): Бази палітр, шрифтів і UX-правил для адмінки й тем табло. Підтвердження потрібне: має скрипти або хуки, видалення/примусові дії.
  - `webapp-testing` (user, `~/.claude/skills/webapp-testing/SKILL.md`): Playwright-тулкіт зі скриптами для перевірки локального вебдодатку. Підтвердження потрібне: має скрипти або хуки.
<!-- tooling-approvals:end -->
