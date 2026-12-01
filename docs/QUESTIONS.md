# Питання до людини

Claude записує сюди все, що блокує роботу (секрети, доступи, суперечності в ТЗ). Людина відповідає під питанням і пише «готово».

- origin is not configured; push skipped (add a remote to enable backups).

- [ ] `.env.example` (переписаний у 1.1, без значень секретів за словами developer) лишається untracked: його читання заблоковане deny-правилом, тож агенти не можуть його перевірити. Перегляньте файл, і якщо там немає секретів, закомітьте: `git add .env.example && git commit -m "build(root): add .env.example"`. Або напишіть «готово» тут, і git-committer додасть його.
