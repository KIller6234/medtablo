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


## Аудит 2026-12-01 — завдання 1.4 «авторизація» (гілка day-01-skeleton)

Обсяг: apps/server/src/auth/* (cookies, csrf, guards, index, passwords, routes, service, unscoped, auth.test.ts), app.ts, config.ts. Метод: статичний огляд + аналіз тестів (сервер/БД під час аудиту не запущено, динамічні перевірки не виконувалися). `.env*` не читався.

**Вердикт: OK (CRITICAL/HIGH немає).** Є 3 MEDIUM, які варто виправити до Milestone дня 1 або записати як прийнятий ризик.

### MEDIUM
- [MEDIUM] auth/service.ts:92-141 — гонка в блокуванні: `lockedUntil` і `failedAttempts` читаються один раз на початку запиту, далі іде argon2 (десятки мс). N паралельних запитів усі проходять перевірку «не заблоковано» до першого інкременту — замість 5 спроб атакувальник отримує 10 (ліміт IP) і більше з багатьох IP; правильний пароль у паралельній пачці теж спрацює після «блокування». Додатково після спливу блоку (рядки 119-125) паралельні невдалі запити роблять reset→increment по черзі, тож лічильник може не досягти 5. Виправлення: атомарно захоплювати спробу до перевірки пароля — один `UPDATE ... SET failedAttempts = CASE ... END, lockedUntil = ... WHERE id = ? RETURNING` (або `$transaction` + `SELECT ... FOR UPDATE`), рахувати спробу ДО verify і скидати лічильник тільки при успіху; перевіряти `lockedUntil` повторно після verify.
- [MEDIUM] auth/service.ts:95-97 + auth/unscoped.ts:22-23 + schema `@@unique([organizationId, login])` — логін унікальний лише в межах закладу, а вхід шукає по одному логіну глобально. Адмін іншого закладу (або сід) створює користувача з таким самим логіном, `users.length === 2` → обидва вважаються неіснуючими і не можуть увійти (міжзакладний DoS, у тому числі для адміна лікарні під час тривоги); крім того, це дозволяє перевірити існування логіну в чужому закладі. Виправлення: глобально унікальний `login` (`@@unique([login])`) або вхід з ідентифікатором закладу; до появи керування користувачами (1.x) — заборонити створення дубля.
- [MEDIUM] auth/service.ts:119-139 — блокування по логіну без прив'язки до IP: будь-хто, знаючи логін (наприклад `admin`), 5 запитами блокує акаунт на 5 хв і повторює безкінечно (10 запитів/хв з одного IP достатньо) — адмін не зможе зайти для зупинки/тесту тривоги. Це вимога ТЗ, тому: прийняти ризик свідомо і доповнити — не блокувати вхід з IP, з якого раніше був успішний вхід/відома довірена мережа, або повертати лише експоненційну затримку; нотифікація адміну про блокування (1.5), аварійне розблокування CLI-командою.

### LOW
- [LOW] auth/service.ts:92-108 — різниця в часі між наявним і неіснуючим логіном: у наявного додатково 1-2 UPDATE до БД, у неіснуючого — лише dummy-verify; перший запит неіснуючого логіну після старту рахує dummy-хеш (`passwords.ts:29`, подвійний час, один раз). Статистичне розрізнення можливе, але при 10 запитах/хв/IP малоймовірне. Виправлення: прогріти `dummyHash` при старті; для неіснуючого логіну додати фіктивний запис у БД або вирівняти час мінімальною затримкою.
- [LOW] auth/service.ts:69-85 — лічильник неіснуючих логінів (cap 10 000, FIFO-евікція) безпечний за пам'яттю (~1-2 МБ), але: (а) евікція дає оракул існування — заблокуйте логін X (423), надішліть >10 000 різних логінів, знову X: 423 = реальний акаунт (блок у БД), 401 = неіснуючий; те саме після рестарту сервера (мапа в пам'яті, реальні блоки — у БД); (б) оскільки ключ глобальний, атакувальник може «витіснити» чужі phantom-блоки. Вартість атаки висока (10 000 запитів при ліміті 10/хв/IP), тому LOW. Виправлення: зберігати phantom-лічильник у БД/Redis або ключ — HMAC(login) із TTL; ліміт глобальної швидкості входу.
- [LOW] auth/service.ts:92-166 — немає глобального обмеження на кількість одночасних argon2-хешувань: розподілена атака (багато IP × 10 входів/хв, включно з неіснуючими логінами) насичує threadpool libuv (4 потоки) і гальмує весь сервер, у тому числі видачу стану тривоги табло. Виправлення: семафор на verify (наприклад ≤2), глобальний rate limit на `/api/auth/login`, `limit_req` у Nginx, окремий `UV_THREADPOOL_SIZE`.
- [LOW] auth/service.ts:150-158 — вхід не інвалідує сесію з cookie, яку браузер уже мав (стара сесія живе до закінчення), і кількість сесій на користувача не обмежена. Токен нового сеансу завжди новий (фіксації немає), але ротація «стара→нова» відсутня. Виправлення: при вході видаляти сесію з вхідного cookie; ліміт, наприклад, 10 активних сесій на користувача.
- [LOW] auth/service.ts:171-191 — сесія слайдинг без абсолютного терміну: активно використовуваний (викрадений) токен живе вічно. Виправлення: колонка `absoluteExpiresAt` (напр. 7-30 діб від створення).
- [LOW] auth/* — немає відкликання сесій при зміні пароля/ролі/блокуванні/видаленні користувача (видалення каскадом — ок; блок `lockedUntil` не вбиває чинні сесії; окремого `disabled` немає). Роль читається з БД на кожен запит (auth/unscoped.ts:32-34), тож зміна ролі діє одразу. Виправлення для майбутнього CRUD користувачів: `deleteMany({ where: { userId } })` при зміні пароля/деактивації; «вийти з усіх пристроїв».
- [LOW] auth/guards.ts:9 — `requireAuth` як `preHandler`: тіло (до 1 МБ) читається і парситься до перевірки 401/403, і кожен запит з випадковим cookie б'є по БД без ліміту (поза `/api/auth` rate limit немає). Виправлення: хук `onRequest`, глобальний rate limit (напр. 300/хв/IP) для решти `/api/*`, кеш негативних результатів хешу токена на кілька секунд.
- [LOW] auth/cookies.ts:12-18 — немає префікса `__Host-` (у проді: `__Host-medtablo_session` з `Secure; Path=/`, без Domain) — захищає від підміни cookie з піддомену; `Secure` лише при NODE_ENV=production (за Nginx із TLS ок; перевірити, що прод справді стартує з NODE_ENV=production). Недійсний cookie при 401 не очищується.
- [LOW] auth/csrf.ts:18-23 — захист лише для `/api/` і лише не-GET; майбутні WS-маршрути (GET upgrade) і будь-які GET із побічними ефектами CSRF не покриті — для `/ws` перевіряти `Origin` вручну; відсутній Origin + відсутній cookie дозволений (логін без Origin можливий лише з не-браузерних клієнтів — ок). Fastify відхиляє `text/plain`/form-тіла (415), що додатково закриває «прості» крос-сайтові POST.
- [LOW] auth/service.ts:24-25, 101-106 — події `login_failed/login_locked` несуть сире значення `login` (до 128 символів): користувачі часто вводять пароль у поле логіну, тому при записі в AuditLog (1.5) для неіснуючих акаунтів зберігати лише обрізаний/захешований логін, а не текст; у pino логін не потрапляє (тіло не логується, redact `password` є).
- [LOW] auth/routes.ts:15, auth/service.ts:92 — логін нормалізується `toLowerCase`, але БД шукає точний збіг: користувачі, створені сідом/адмінкою з великими літерами, не зможуть увійти — нормалізувати при створенні (і перевірити seed). Мінімальна довжина пароля ≥10 при створенні користувачів у 1.4 не перевіряється (немає CRUD) — додати Zod `min(10)` у майбутніх маршрутах і seed.

### Підтверджено (чекліст skill `security`)
- Argon2id, m=19456 КіБ (19 МіБ), t=2, p=1 — auth/passwords.ts:4-9; помилка verify = false без деталей (passwords.ts:15-21).
- Токен сесії: 32 випадкові байти (256 біт, `randomBytes`) — service.ts:150; у БД лише SHA-256 (`tokenHash`, @unique) — service.ts:155, schema Session; тест перевіряє відсутність токена/хешу пароля у відповіді.
- Cookie `HttpOnly; SameSite=Lax; Path=/; Secure` у проді; без Domain — cookies.ts:12-18; `Cache-Control: no-store` на login/me — routes.ts:38,51.
- Вихід видаляє сесію на сервері (service.ts:193-200) і очищає cookie; TTL 12 год із слайдингом після половини строку (service.ts:43,183); прострочена сесія видаляється при використанні + щогодинний purge (index.ts:54-58).
- Блокування 5 спроб / 5 хв; однакові 401/423 для неіснуючого та наявного логіну (текст однаковий, phantom-лічильник) — service.ts:99-108; перевірка пароля пропускається для вже заблокованого акаунта.
- Rate limit: login 10/хв/IP, усі `/api/auth/*` 60/хв/IP, `keyGenerator: req.ip`; `trustProxy: 'loopback'` лише в проді (app.ts:69), у проді `HOST` за замовчуванням 127.0.0.1 (config.ts:88) — попереднє MEDIUM про 0.0.0.0 для проду закрито; у dev `trustProxy` вимкнено, тож підроблений X-Forwarded-For не діє. Вимога до Nginx: `proxy_set_header X-Forwarded-For $remote_addr` (або `$proxy_add_x_forwarded_for` — Fastify бере крайній правий недовірений адрес).
- CSRF: Origin обов'язково з allow-list для кожного не-GET під `/api/`; cookie без Origin → 403; `Origin: null` → 403 (csrf.ts:16-29); CORS — точний allow-list без wildcard.
- Guards: ролі перевіряються на сервері (guards.ts:21-27), користувач з сесії береться з БД на кожен запит; запити після `session.organization.deletedAt` відхиляються (service.ts:178).
- Ізоляція закладів: усі запити після входу через `forOrganization(db, organizationId)` (service.ts:110,177,196); unscoped-репозиторій мінімальний (3 запити) і документований; публічна відповідь — лише id/login/name/role (routes.ts:18-23, без organizationId/хешів).
- Логи: redact `password/token/tokenHash/passwordHash/key/secret/cookie/authorization/set-cookie` (app.ts:10-30); serializer без query-рядка; помилки без деталей (login поза логами).
- Секрети: `SESSION_SECRET` у проді обов'язковий ≥32, у dev випадковий на процес; сам по собі для cookie не використовується (токен випадковий + хеш у БД) — ок.

### Рекомендовані тести перед закриттям Milestone
1. 20 паралельних невдалих входів на один акаунт — після блокування не більше 5 перевірок пароля (покриває MEDIUM-1), правильний пароль у пачці після 5-ї помилки → 423.
2. Два заклади з однаковим логіном — вхід обох користувачів або заборона створення.
3. Динаміка (після запуску сервера): 10 невдалих входів поспіль, відповідь без `set-cookie` на помилках, заголовки `curl -sI` (CSP, X-Content-Type-Options, frame-ancestors — код є в app.ts:74-79, не перевірялося живим запитом).

### Додаток до аудиту 1.4 (повторна перевірка, динамічний зонд без БД)
- [HIGH] auth/csrf.ts:46 — перевірка Origin діє лише коли `req.url.startsWith('/api/')`, а роутер Fastify декодує відсотковані символи: `POST /%61pi/auth/logout` з `Origin: https://evil.example` + cookie сесії -> 204 і `Set-Cookie` (перевірено `app.inject`; `/api/auth/logout` -> 403). Сценарій: будь-який запит `/%61pi/...` обходить CSRF-захист усіх майбутніх змінюючих маршрутів (розклад, тривоги, користувачі); SameSite=Lax лишається єдиним бар'єром, і він не діє для запитів з того ж site (інший піддомен/порт того ж хоста). Виправлення: не фільтрувати за префіксом шляху — застосовувати перевірку до кожного не-SAFE методу (виняток лише для явного списку маршрутів, напр. токен-автентифікація екрана, за `req.routeOptions.url`), і додати тест на `/%61pi/`, `/api/%61uth/` та подібні.
- [LOW] npm audit --omit=dev: 3 high (effect -> @prisma/config -> prisma CLI) — без змін, прийнятий ризик (див. вище).

## Виправлення знахідок 1.4 і нотатки (після повторної перевірки)

- [HIGH] auth/csrf.ts — обхід Origin через `/%61pi/...` — виправлено: перевіряється кожен не-SAFE метод на будь-якому шляху; винятки лише явним списком `CSRF_EXEMPT_ROUTES` за `routeOptions.url` (порожній); тести на `/%61pi/`, `/api/%61uth/`, невідомі шляхи, PUT/PATCH/DELETE.
- [MEDIUM] гонка блокування — виправлено: слот спроби резервується атомарно до перевірки пароля (транзакція в `unscoped.ts`), після перевірки — повторна перевірка блокування; phantom-логіни — синхронний крок «перевірка + лічильник». Тести: 50 паралельних невдалих входів, пачка з правильним паролем при діючому блоці.
- [MEDIUM] однаковий логін у двох закладах — виправлено: `User.login` глобально унікальний + CHECK нижнього регістру (міграція), див. ARCHITECTURE.md.
- [MEDIUM] блокування по логіну без IP (DoS акаунта) — прийнятий ризик (вимога ТЗ).
- Нотатка (5.1): для майбутнього WebSocket upgrade (GET) перевірка `Origin` обов'язкова вручну (хук CSRF GET не перевіряє); у проді `PUBLIC_URL` тепер обов'язковий.
- Нотатка: phantom-лічильник неіснуючих логінів живе в пам'яті процесу (скидається при рестарті, FIFO-евікція 10 000) — прийнятно для одного VPS; при масштабуванні на кілька процесів перенести в БД/Redis.
- Для 1.5 (AuditLog): записувати `login_locked`/`login_failed` з обмеженням частоти (інакше атака заповнює журнал) і обрізати сирий `login` (до ~64 символів; користувачі інколи вводять пароль у це поле).
- Сесії: ліміту кількості сесій на користувача й інвалідації сесій при зміні пароля/ролі/деактивації немає — окреме завдання (разом із CRUD користувачів); роль читається з БД щоразу, тож зміна ролі діє одразу (є тест).

### Відкладене (ідеї, не в обсязі 1.4)
- Префікс `__Host-` для cookie сесії.
- Абсолютний термін сесії (`absoluteExpiresAt`).
- Аварійне розблокування акаунта CLI-командою.

## Re-audit task 1.4 (2026-12-01) — APPROVE
- CSRF bypass `/%61pi/...` closed: apps/server/src/auth/csrf.ts:30-41 (no path prefix filter; exemption only by exact routeOptions.url, set empty); tests auth.test.ts:481-520 (encoded paths, foreign Origin, cookie without Origin).
- Lockout race closed: unscoped.ts:228-248 (single transaction, conditional updateMany under row lock) + service.ts:111-137; test auth.test.ts:264-300 (50 parallel attempts) passes against real DB.
- Migration 20261201120000 and seed.ts:243-246 safe. No CRITICAL/HIGH.
- [LOW] service.ts:73 — phantom lock counters are per-process memory, evictable by 10k distinct logins — enumeration via lock message — move to DB/shared store if multi-instance.
- [LOW] migration.sql — CHECK constraint login=lower(login) not in schema.prisma; keep a note so future migrate dev does not drop it. Migration fails on existing mixed-case or duplicate logins (by design).

## Audit journal: what is never logged (task 1.5)
- Request bodies, query strings, headers, cookies, passwords, hashes, session/screen tokens and API keys are never written to `AuditLog`; `details` holds only method, route pattern and status plus handler-supplied facts, with keys matching the pattern in `apps/server/src/audit/redact.ts` (password/secret/token/authorization/cookie/credential/bearer/session/pairCode/pin/apiKey/privateKey/queueKey; a bare `key` is deliberately not matched) replaced by `[redacted]` (on write and on read).
- Raw `login` in `login_failed`/`login_locked` is cut to 64 chars (it may be a mistyped password); unknown logins are not stored in the DB at all (pino line with IP only). `login_locked` is throttled to one row per account per lock window (closes the LOW/recommendation from the 1.4 audit).
- `GET /api/audit` is admin-only and tenant-scoped; IP is exposed only there. Residual: the throttle map is per-process memory; a `login_failed` for a real account can appear at most 5 times per lock cycle.

## Audit 2026-12-01: task 1.5 (audit journal), verdict APPROVE (no CRITICAL/HIGH)
Scope: apps/server/src/audit/*, app.ts hook wiring, migration 20261201150000_audit_log_fields. Code review only (no live run).
- [MEDIUM] audit/index.ts:161-185 + no global rate limit (only /api/auth/* is limited, auth/index.ts:65) + no retention job (ARCHITECTURE.md:69 "later cron") — an authenticated editor/admin (or a stolen session) can loop successful mutations; every call adds an AuditLog row (up to ~1 KB with details) — unbounded table growth, disk DoS — add a global/per-user @fastify/rate-limit for non-GET `/api/*` and implement the 1-year cleanup (deleteMany by createdAt) before production; plan this as a task, not a blocker for 1.5.
- [LOW] audit/index.ts:25 — SECRET_KEY misses `pairCode|code|pin|pass|pwd|credential|bearer|session|auth`; a handler passing `details: { pairCode }` would store a live 10-min pairing credential — extend the regex (e.g. `/pass|pwd|token|secret|auth|cookie|key|code|pin|credential|bearer|session/i`). Redaction is by key only; values under innocent keys are not scanned, and `details` has no size cap (index.ts:76) — cap serialized details to ~2 KB.
- [LOW] audit/index.ts:164-165 — only successful (<400) authenticated mutations are recorded: 403/401 attempts (viewer trying admin routes) and mutations on routes that lack a guard/screen-token requests are invisible — add a `forbidden` action row for 403 on mutating methods and require guards on new mutating routes. Journal is written in onResponse after commit and fails open (index.ts:79-81): crash or DB error loses the row (logged only) — accepted trade-off, note it.
- [LOW] audit/routes.ts:219 — `cursor` id of another organization is not rejected: Prisma positions by that row's (createdAt,id) via subquery, so results are still own-org only (tenant where applied), but it is a timing/position oracle for foreign ids (cuid, unguessable). Fix: resolve the cursor row through the scoped client first and 400 if missing.
- [LOW] audit/index.ts:177 + tenant.ts:6-30 — AuditLog is declared append-only but the scoped client still permits update/updateMany/delete/deleteMany on it; add AuditLog to a no-update/delete list in tenant.ts (cleanup job uses an explicit unscoped path) and give the app DB role no UPDATE on the table.
- [LOW] audit/index.ts:74 — IP is personal data (GDPR/UA law): stored and shown to admins for 1 year. Acceptable for security purposes; document the legal basis in the privacy note, keep retention job, never expose to editor/viewer (currently admin-only, routes.ts:207).
Checked OK: admin-only (routes.ts:207 requireRole), tenant scope via tenantDb for findMany so `userId`/`action` filters from another org return empty (routes.ts:209); Zod on query with limit<=100; organizationId not in select; cache-control no-store; double redaction on write and read; actor of unknown logins never stored, only pino line with IP (index.ts:122-125); known-user raw login truncated to 64 (index.ts:135) and login is lower-cased/trimmed by Zod (auth/routes.ts:8-16); log injection: pino JSON-escapes, DB stores raw but rendered by React escaping, route is the template (`routeOptions.url`) not the raw URL, so `/%61pi/...`, trailing-slash and case tricks cannot skip or forge the audit decision (Fastify routes by decoded path to the same template); `login_locked` throttled one row per org:login per lock window with 10k cap (index.ts:84-96), `login_failed` bounded by 5 per lock cycle; no query strings or bodies stored; migration adds nullable columns and indexes only, no FK to users (row outlives user), OK.

## Task 1.5 review fixes (audit journal)
- Fixed: `SECRET_KEY` rewritten (no bare `key`; adds pairCode/pass/pwd/pin/credential/bearer/session/apiKey/queueKey); details size cap ~2 KB and 200-char strings; foreign `cursor` -> 400; `AuditLog` append-only in the scoped client. Redaction is by key only: values under innocent keys are not scanned.
- Deliberate / deferred: 401/403 rejections are not journaled. The write is after the response and non-transactional (a crash can lose a row). Sessionless changes (future `/api/screens/pair`) are not journaled automatically; use an explicit write.
- DEFERRED before production (does not block 1.5): rate limit on non-GET `/api/*`; retention cleanup of the journal after 1 year (cron, plain client). IP in `AuditLog` is personal data: state the legal basis (security/accountability of changes) in the privacy note and keep the 1-year retention.

## Text safety of doctor fields
- The same unsafe-text rule (`\p{Cc}\p{Cf}\p{Zl}\p{Zp}`, `UNSAFE_TEXT_RE` in `packages/shared`) must apply to translation fields (spec/name/note per language) in 4.x.
