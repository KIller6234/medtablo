# Звіти аудиту безпеки

security-auditor додає сюди звіт після кожного аудиту: дата, коміт, обсяг, знахідки, статус виправлення.


## Аудит 2026-12-01 — завдання 1.2–1.3 (гілка day-01-skeleton, HEAD 95f7022 + незакомічені зміни 1.3)

Обсяг: apps/server/src/{config,app,http-errors,db,tenant,seed,seed-cli,index}.ts, routes/health.ts, prisma.config.ts, docker-compose.yml, .gitignore, schema.prisma, `npm audit --omit=dev`. Файли `.env*` не читались; перевірено лише, що їх немає в git (`git ls-files` і вся історія чисті, `.env`/`.env.*` у .gitignore). Динамічні перевірки не виконувались: авторизації, WS, черги ще немає (1.4+).

Вердикт: **OK** (CRITICAL/HIGH немає). MEDIUM бажано закрити до першого деплою.

### CRITICAL / HIGH
Немає.

### MEDIUM
- [MEDIUM] apps/server/src/tenant.ts:46-59 — у `update`/`updateMany`/`upsert.update` `organizationId` ставиться лише у `where`; `data.organizationId` і `organization: {connect}` не прибираються — баг у repo, що передає тіло запиту в `data`, переносить рядок в інший заклад — відхиляти/видаляти ці ключі в `data` для update-операцій + тест.
- [MEDIUM] apps/server/src/tenant.ts:7-16 — `Organization` не в TENANT_MODELS: `findMany` через розширений клієнт поверне всі заклади — обмежувати `where: {id: organizationId}` або забороняти модель.
- [MEDIUM] config.ts (`NODE_ENV` default `development`), db.ts:11-16, prisma.config.ts:6-11 — fail-open: у проді без `NODE_ENV=production` діють відомий dev-`SESSION_SECRET`, fallback БД з паролем `medtablo`, вимкнений HSTS — сесії підроблюються за відомим секретом (з 1.4) — вимагати NODE_ENV явно (systemd/.env.example), у dev-секрету використовувати випадкове значення на процес.
- [MEDIUM] config.ts (`HOST` default `0.0.0.0`) + app.ts:41 `trustProxy: isProduction` — якщо порт 3000 доступний ззовні, клієнт підставляє `X-Forwarded-For` і обходить rate limit/блок по IP (1.4) — у проді слухати 127.0.0.1, `trustProxy` обмежити loopback.
- [MEDIUM] docker-compose.yml:6-8 — файл названий «official path for prod», але пароль `medtablo` захардкоджений, застосунок працює від суперкористувача БД — параметризувати `${POSTGRES_PASSWORD:?}`, окремий користувач із мінімальними правами (порт уже лише на 127.0.0.1 — добре).

### LOW
- [LOW] app.ts:7-22 — redact не покриває `key`, `secret`, `passwordHash`, `tokenHash`; URL запиту логується повністю, тож токен екрана в query WS потрапить у лог — токен передавати в заголовку/subprotocol або різати query у серіалізаторі; додати `*.key`, `*.secret`, `*.passwordHash`.
- [LOW] seed.ts (створення admin) — немає перевірки довжини пароля (≥10), параметри argon2 неявні (дефолт node-argon2 64 МіБ ≥ 19 МіБ, але не зафіксовано), демо-заклад сідиться і в проді — задати `memoryCost` явно, перевіряти пароль, вимагати прапор для seed у проді.
- [LOW] db.ts:11 / prisma.config.ts:6 — дубль resolveUrl поза config.ts — одне джерело правди.
- [LOW] app.ts:62-65 — CORS з allow-list і credentials коректний; CSRF-перевірка `Origin` для не-GET ще відсутня (запланована 1.4+).
- [LOW] tests/global-setup.ts:40 — тестовий пароль `medtablo` у репозиторії: прийнятно для локальної тестової БД.

### Підтверджено
- config.ts: Zod-валідація env; у проді обов’язкові DATABASE_URL і SESSION_SECRET (≥32); помилки без значень; CORS — точні origin без wildcard.
- app.ts: helmet CSP `default-src 'self'`, `frame-ancestors 'none'`, `object-src 'none'`, HSTS у проді; bodyLimit 1 МБ; redact authorization/cookie/password/token/apiKey.
- http-errors.ts: 5xx → загальне повідомлення, деталі лише в лог; 4xx — шаблонні тексти; Zod-деталі без значень вводу.
- routes/health.ts: без версій/хостів/тексту помилки, `no-store`; єдиний `$queryRaw` — `select 1`.
- tenant.ts: `organizationId` ставиться останнім (перекриває тіло), невідомі операції заборонені (fail-closed).
- Секретів у коді немає; `dangerouslySetInnerHTML/eval/new Function/child_process/*Unsafe` відсутні.

### npm audit --omit=dev: 3 high (effect <=3.22.0 → @prisma/config → prisma)
Оцінка: **у runtime недосяжні, ризик низький.** Ланцюг: `@prisma/client` (опційний peer `prisma`) → `prisma@7.10.1` CLI → `@prisma/config` → `effect@3.20.0` (ReDoS у `Schema.TemplateLiteral`). Тому npm бачить його навіть з `--omit=dev`. Код сервера `effect` не імпортує, `@prisma/client`/адаптер pg під час роботи CLI не завантажують; експлуатація потребує, щоб зловмисник керував вхідними даними процесу `prisma` CLI, а той запускає лише адмін під час міграцій. Рекомендації: прийняти ризик (записати), не робити `npm audit fix --force` (даунгрейд до prisma 6.12.0 — breaking), у проді виконувати міграції окремим кроком деплою, оновити prisma, коли вийде реліз з effect ≥3.22.1.
