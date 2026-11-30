---
description: Рев'ю Milestone — усі агенти-перевіряльники паралельно
---
Визнач поточний Milestone за docs/PLAN.md. Паралельно запусти субагентів:
- `test-engineer` — приймання за чеклистом Milestone;
- `code-reviewer` — рев'ю всього діфу етапу (від попереднього Milestone);
- `security-auditor` — аудит безпеки;
- `product-owner` — звірка з ТЗ очима замовника;
- `ui-designer` — дизайн-рев'ю зі скріншотами (якщо в етапі був UI);
- `accessibility-auditor` — доступність (якщо в етапі був UI);
- `performance-engineer` — бюджети продуктивності (Milestone днів 6 і 12, і фінальний);
- `architect` — межі модулів і ADR.
Збери знахідки в одну таблицю в docs/PROGRESS.md. Кожну FAIL / MUST / CRITICAL / HIGH / BLOCKER передай профільному агенту-будівельнику на виправлення, потім повторно запусти того перевіряльника, який її знайшов.
Після закриття — `git-committer` зливає гілку дня в main і ставить тег, а `technical-writer` за його списком комітів оновлює CHANGELOG.md (і `git-committer` комітить це).
Milestone закритий лише коли всі перевіряльники дали OK.
