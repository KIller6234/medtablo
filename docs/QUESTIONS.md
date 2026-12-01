# Питання до людини

Claude записує сюди все, що блокує роботу (секрети, доступи, суперечності в ТЗ). Людина відповідає під питанням і пише «готово».

- origin is not configured; push skipped (add a remote to enable backups).

- [ ] `.env.example` (переписаний у 1.1, без значень секретів за словами developer) лишається untracked: його читання заблоковане deny-правилом, тож агенти не можуть його перевірити. Перегляньте файл, і якщо там немає секретів, закомітьте: `git add .env.example && git commit -m "build(root): add .env.example"`. Або напишіть «готово» тут, і git-committer додасть його.

- [ ] (не блокує) Продуктивність: проєкт лежить на `/mnt/d` (9p/drvfs), через це `npm run check` ≈ 3 хв, холодний старт сервера ≈ 40 с. Заміри test-engineer: на Linux-ФС (`~/medtablo`) у 10–18 разів швидше. Рекомендація: перенести робочу копію в `~/medtablo` (`git clone` + `npm ci`), а `/mnt/d` лишити для бекапу. Скажіть, чи переносити; до відповіді працюємо на `/mnt/d`.

<!-- tooling-approvals:start -->
- [x] Зовнішні скіли й агенти: усі рішення людини застосовано (реєстр `docs/TOOLING.md`). Дозволено: `superpowers:systematic-debugging` (developer, test-engineer); `api-design-principles` (architect, developer); `ui-ux-pro-max` (тільки ui-designer, лише як довідник (без скриптів встановлення/видалення)); `webapp-testing` (test-engineer, ui-designer). Заборонено: `superpowers:brainstorming`, `superpowers:finishing-a-development-branch`, `superpowers:using-git-worktrees`, `superpowers:writing-plans`.
<!-- tooling-approvals:end -->

ВІДПОВІДІ (2026-12-01):

1. origin — додав: https://github.com/<логін>/medtablo.git. Готово.

2. .env.example — перевірив, секретів немає. Deny-правило в settings.json звужено, файл тепер читається. git-committer, додай його в git. Готово.

3. Переносимо: робоча копія тепер ~/medtablo (WSL). /mnt/d більше не використовуємо. Готово.

4. Зовнішні скіли:
   ДОЗВОЛЕНО:
   - superpowers:systematic-debugging → developer, test-engineer
   - webapp-testing → test-engineer, ui-designer
   - api-design-principles → architect, developer
   - ui-ux-pro-max → тільки ui-designer, лише як довідник; не запускати скрипти встановлення/видалення; правила skill ui-design проєкту важливіші
   ЗАБОРОНЕНО (прибрати з реєстру):
   - superpowers:brainstorming, superpowers:writing-plans — план уже є
   - superpowers:finishing-a-development-branch, superpowers:using-git-worktrees — конфлікт з git-committer і гілками днів
   Онови docs/TOOLING.md і розділи «Додаткові скіли» в агентів відповідно. Готово.