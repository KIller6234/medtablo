# Архітектура платформи

Платформа росте з коду МедТабло, а не переписується. Стек, монорепо, плеєр, APK, тривоги, мови, черга — без змін. Додаються: рівень «платформа» над організаціями, каталог продуктів, доступи (entitlements), білінг, суперадмінка, партнери.

## Монорепо після переходу

```
apps/server        + modules/platform (organizations, products, entitlements, billing, partners, superadmin, support, apk-releases)
apps/admin         кабінет клієнта (була адмінка МедТабло) + перемикач продукт/філія, сторінка «Оплата», «Підтримка», майстер старту
apps/superadmin    НОВИЙ: React SPA суперадмінки, той самий origin, шлях `/admin/` (ADR 0027)
apps/player        без змін у логіці; рендерить шаблон продукту, який віддає сервер
apps/android       без змін; + OTA-оновлення APK
apps/landing       НОВИЙ (етап 2): статичний лендінг (Vite + React або Astro — через ADR)
packages/shared    + products/<code>/schema.ts (схеми полів), entitlement-типи, статуси, ціни
```

## Модель даних (додається до МедТабло)

```
Organization   id, name, edrpou, region, contacts, partnerId?, createdAt, deletedAt?
Branch         id, organizationId, name, address, oblastIndex, hromadaUid?, logo, theme
Zone           id, organizationId, branchId, name, shelter, translations      (був Floor)
Screen         id, organizationId, branchId, zoneId?, productCode, pairCode?, token, apkVersion, lastSeenAt
Product        code (PK: medical|education|culture|sport|transport), name, status, fieldSchema (JSONB), templates (JSONB)
Plan           id, name, productCodes[], priceKind (per_screen|per_org), priceKop, period (month|year), limits (JSONB), defaultOptions[]
Entitlement    id, organizationId, productCode, planId?, limits {screens, branches, users}, options[],
               startsAt, endsAt, status (trial|active|past_due|suspended|closed), priceKop, discountPct, partnerId?, note, createdBy
ScheduleItem   id, organizationId, branchId, zoneId?, productCode, data (JSONB за fieldSchema), translations, order, isOff
Invoice        id, organizationId, entitlementId, number, amountKop, periodFrom, periodTo, status (draft|issued|paid|void), pdfPath
Payment        id, invoiceId, provider, providerRef, amountKop, paidAt, raw (JSONB, без даних картки)
Act            id, organizationId, invoiceId?, period, pdfPath
Partner        id, name, edrpou, quota {screens|orgs}, discountPct?, commissionPct?
PlatformUser   id, email, role (owner|manager|tech|support|accountant), totpSecret (encrypted), lockedUntil
User           (клієнтські, як у МедТабло) + organizationId, role, branchIds[]
SupportTicket  id, organizationId, authorId, status, messages (окрема таблиця), attachments
ApkRelease     id, version, path, sha256, rolloutPct, createdAt
AuditLog       id, actorType (platform|partner|client|system), actorId, organizationId?, action, before, after, reason, at
```

Doctor з МедТабло переїжджає в `ScheduleItem` з `productCode='medical'` міграцією з перетворенням полів. Міграцію пише `database-engineer`, з тестом «до/після» на копії пілотної бази.

## Ключові механізми

**Ізоляція клієнтів.** Prisma Client extension підставляє `organizationId` у кожен запит клієнтських маршрутів. Суперадмінка працює через окремий клієнт Prisma без розширення і лише з маршрутів `/api/platform/*`. Тест: для кожної моделі клієнт А не читає й не пише дані клієнта Б.

**Перевірка доступу.** Один сервіс `entitlements.check(orgId, productCode, need)`, де `need` — `read | write | option:<name> | limit:<kind>`. Fastify-хук на клієнтських маршрутах. Результат кешується в пам'яті на 60 с і скидається при зміні доступу. Плеєр отримує в `/api/player/state` поле `access: {status, frozen}`.

**Тривоги понад усе.** `alerts` не перевіряє доступ, лише `status !== 'closed'`. Помилки білінгу й доступу не можуть зупинити показ тривоги — окремий тест.

**Статуси за часом.** Щоденна задача о 00:05 Europe/Kyiv: trial/active → past_due після `endsAt`; past_due → suspended через 7 днів; листи за 14/7/1 день. Ідемпотентна, пише в AuditLog від `system`.

**Білінг.** Платіжний провайдер за адаптером `PaymentProvider { createCheckout, verifyCallback }`; реалізація під обраний сервіс + `FakeProvider` для тестів. Callback перевіряє підпис, обробка ідемпотентна за `providerRef`. Рахунки й акти — PDF з HTML-шаблону.

**Шаблони продуктів.** `packages/shared/products/<code>/` = `schema.ts` (поля, типи, валідація Zod, колонки Excel), `templates.ts` (макети екранів), `i18n.ts` (терміни). Плеєр має рендерер полів за схемою, тому новий продукт не потребує нового APK.

**Суперадмінка.** Той самий origin, що й кабінет (без піддомену; шлях `/admin/`, API `/api/platform`, окремі cookie; ADR 0027), IP allowlist не використовується (рішення власника), обов'язковий TOTP, сесії 8 год, вхід «від імені клієнта» — окремий токен з `impersonatedBy`, 30 хв (ADR 0019), смуга в UI, запис у AuditLog. Одноразове посилання на кабінет сервер складає з `CABINET_ORIGIN` (конфіг; без нього відносне `/admin/impersonate#ticket=…`), суперадмінка приймає лише такий URL. Сесія підтримки не змінює налаштування тривог і черги й не запускає тестову тривогу (ADR 0019).

**Перший запуск.** Після деплою на сервері: `node dist/create-superadmin.js --email <email>` (ADR 0023). Команда друкує одноразове посилання (30 хв) на `/setup`: там задаються пароль і TOTP. Створити суперадміна через API чи UI неможливо; без `--force` команда відмовляє, якщо owner уже є.

**OTA APK.** Плеєр раз на 6 год питає `/api/player/apk?version=…`; сервер відповідає за `rolloutPct` (детерміновано за hash(screenId)). Застосунок завантажує, перевіряє sha256, ставить через PackageInstaller (потрібен дозвіл «Встановлення невідомих застосунків» — інструкція в ANDROID.md).

## Адреси

| Що | Де |
| --- | --- |
| Лендінг | основний домен |
| Кабінет клієнта | `<домен>/organization/` (ADR 0027) |
| Плеєр + API | `<домен>/`, `/api/*` |
| Суперадмінка | `<домен>/admin/`, API `/api/platform/*`, без піддомену, TOTP; IP allowlist не використовується |
| Віджет для сайту | `<домен>/widget.js` |
