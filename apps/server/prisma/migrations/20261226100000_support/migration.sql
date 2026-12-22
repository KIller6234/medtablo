-- КК-7, СА-8 (ADR 0047): support requests of a clinic, the notes of the team and the knowledge base.
-- Additive: new tables only, no existing table is changed and no data is moved. Old code ignores them (a
-- rollback of the application is safe). The last block puts four starter articles into the knowledge base.
-- CreateTable
CREATE TABLE "SupportTicket" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'other',
    "status" TEXT NOT NULL DEFAULT 'new',
    "createdBy" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "lastMessageAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastMessageBy" TEXT NOT NULL DEFAULT 'client',
    "messageCount" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SupportTicket_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportMessage" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "author" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "authorName" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupportMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportAttachment" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "bytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "data" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupportAttachment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportNote" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "authorName" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupportNote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "KbArticle" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "titleEn" TEXT,
    "bodyEn" TEXT,
    "published" BOOLEAN NOT NULL DEFAULT false,
    "sortOrder" INTEGER NOT NULL DEFAULT 100,
    "updatedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "KbArticle_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SupportTicket_organizationId_lastMessageAt_idx" ON "SupportTicket"("organizationId", "lastMessageAt");

-- CreateIndex
CREATE INDEX "SupportTicket_status_lastMessageAt_idx" ON "SupportTicket"("status", "lastMessageAt");

-- CreateIndex
CREATE INDEX "SupportMessage_ticketId_createdAt_idx" ON "SupportMessage"("ticketId", "createdAt");

-- CreateIndex
CREATE INDEX "SupportMessage_organizationId_createdAt_idx" ON "SupportMessage"("organizationId", "createdAt");

-- CreateIndex
CREATE INDEX "SupportAttachment_messageId_idx" ON "SupportAttachment"("messageId");

-- CreateIndex
CREATE INDEX "SupportAttachment_organizationId_idx" ON "SupportAttachment"("organizationId");

-- CreateIndex
CREATE INDEX "SupportNote_ticketId_createdAt_idx" ON "SupportNote"("ticketId", "createdAt");

-- CreateIndex
CREATE INDEX "SupportNote_organizationId_idx" ON "SupportNote"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "KbArticle_slug_key" ON "KbArticle"("slug");

-- CreateIndex
CREATE INDEX "KbArticle_published_category_sortOrder_idx" ON "KbArticle"("published", "category", "sortOrder");

-- AddForeignKey
ALTER TABLE "SupportTicket" ADD CONSTRAINT "SupportTicket_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportMessage" ADD CONSTRAINT "SupportMessage_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportMessage" ADD CONSTRAINT "SupportMessage_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "SupportTicket"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportAttachment" ADD CONSTRAINT "SupportAttachment_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportAttachment" ADD CONSTRAINT "SupportAttachment_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "SupportTicket"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportAttachment" ADD CONSTRAINT "SupportAttachment_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "SupportMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- The rules the application also checks, so that nothing else can write a row that breaks them.
ALTER TABLE "SupportTicket" ADD CONSTRAINT "SupportTicket_status_check"
  CHECK ("status" IN ('new', 'in_progress', 'waiting_client', 'resolved'));
ALTER TABLE "SupportTicket" ADD CONSTRAINT "SupportTicket_category_check"
  CHECK ("category" IN ('screens', 'schedule', 'access', 'account', 'other'));
ALTER TABLE "SupportTicket" ADD CONSTRAINT "SupportTicket_lastMessageBy_check"
  CHECK ("lastMessageBy" IN ('client', 'team'));
ALTER TABLE "SupportTicket" ADD CONSTRAINT "SupportTicket_subject_check"
  CHECK (char_length("subject") BETWEEN 3 AND 150);
ALTER TABLE "SupportTicket" ADD CONSTRAINT "SupportTicket_messageCount_check"
  CHECK ("messageCount" BETWEEN 1 AND 1000);
ALTER TABLE "SupportMessage" ADD CONSTRAINT "SupportMessage_author_check"
  CHECK ("author" IN ('client', 'team'));
ALTER TABLE "SupportMessage" ADD CONSTRAINT "SupportMessage_body_check"
  CHECK (char_length("body") BETWEEN 1 AND 5000);
ALTER TABLE "SupportAttachment" ADD CONSTRAINT "SupportAttachment_mime_check"
  CHECK ("mime" IN ('image/png', 'image/jpeg', 'image/webp', 'application/pdf'));
ALTER TABLE "SupportAttachment" ADD CONSTRAINT "SupportAttachment_bytes_check"
  CHECK ("bytes" BETWEEN 1 AND 2097152 AND octet_length("data") = "bytes");
ALTER TABLE "SupportAttachment" ADD CONSTRAINT "SupportAttachment_name_check"
  CHECK (char_length("name") BETWEEN 1 AND 100);
ALTER TABLE "SupportNote" ADD CONSTRAINT "SupportNote_body_check"
  CHECK (char_length("body") BETWEEN 1 AND 2000);
ALTER TABLE "KbArticle" ADD CONSTRAINT "KbArticle_category_check"
  CHECK ("category" IN ('start', 'screens', 'schedule', 'account', 'support', 'other'));
ALTER TABLE "KbArticle" ADD CONSTRAINT "KbArticle_slug_check"
  CHECK (char_length("slug") <= 80 AND "slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$');
ALTER TABLE "KbArticle" ADD CONSTRAINT "KbArticle_text_check"
  CHECK (char_length("title") BETWEEN 1 AND 150 AND char_length("body") BETWEEN 1 AND 20000
    AND ("titleEn" IS NULL OR char_length("titleEn") BETWEEN 1 AND 150)
    AND ("bodyEn" IS NULL OR char_length("bodyEn") BETWEEN 1 AND 20000));
ALTER TABLE "KbArticle" ADD CONSTRAINT "KbArticle_sortOrder_check"
  CHECK ("sortOrder" BETWEEN 0 AND 9999);

-- Starter articles, taken from docs/USER_GUIDE.md and docs/ADMIN_GUIDE.md. The team edits them in the superadmin.
INSERT INTO "KbArticle" ("id", "slug", "category", "title", "body", "published", "sortOrder", "updatedBy", "updatedAt") VALUES
('kb_start_pair_screen', 'pair-screen', 'screens', 'Як підключити екран кодом', $kb$
Спершу переконайтеся, що потрібний поверх є в розділі **Поверхи**.

## Крок 1. Відкрийте табло на екрані

- Комп'ютер із браузером (Chrome, Edge або Firefox), під'єднаний до телевізора: відкрийте адресу табло, натисніть **На весь екран** (або F11) і клацніть мишею по сторінці один раз, щоб увімкнути звук.
- Телевізор із приставкою Android TV: відкрийте застосунок **МедТабло** в меню застосунків.

Екран покаже заголовок «Підключення екрана» і код із 6 цифр. Код діє 10 хвилин, потім табло саме покаже новий.

## Крок 2. Введіть код у кабінеті

1. Відкрийте вкладку **Екрани**.
2. Натисніть **Підключити екран**.
3. Введіть **Код з екрана**, потім натисніть **Далі**.
4. Вкажіть назву екрана й поверх, збережіть.

Після вимкнення світла чи перезавантаження табло підключається саме, повторно вводити код не треба.

- Щоб змінити назву чи перенести екран на інший поверх, скористайтеся кнопкою **Перенести**.
- **Відв'язати** (адміністратор і власник): табло покаже новий код, а екран лишиться в списку зі статусом «Не підключено».
$kb$, true, 10, 'system', CURRENT_TIMESTAMP),
('kb_start_android_tv', 'android-tv-app', 'screens', 'Застосунок МедТабло для Android TV', $kb$
Табло на телевізорі працює через приставку Android TV із застосунком **МедТабло** (файл APK). Вбудований браузер самого телевізора (Samsung, LG) не підходить: потрібна приставка.

## Встановлення

1. Попросіть технічного працівника закладу встановити застосунок (файл APK з флешки або через `adb install`).
2. Відкрийте **МедТабло** в меню застосунків приставки.
3. Підключіть екран кодом: див. статтю «Як підключити екран кодом».

## Пульт

- Кнопка «Назад» на табло нічого не робить: так його не закрити випадково.
- Налаштування застосунку відкриваються так: утримуйте **OK** 5 секунд або швидко натисніть **OK** 7 разів.
- У вікні «Налаштування МедТабло» є кнопка **Скинути прив'язку екрана**: вона повертає код підключення. Без потреби її не натискайте.
- Щоб повернутися на табло, натисніть **Скасувати** або «Назад».
$kb$, true, 20, 'system', CURRENT_TIMESTAMP),
('kb_start_offline_notices', 'offline-screen-notices', 'screens', 'Сповіщення про екран без зв''язку', $kb$
Кабінет може надіслати лист, коли екран давно не виходив на зв'язок. За замовчуванням це вимкнено.

## Як увімкнути

Відкрийте вкладку **Сповіщення** (адміністратор і власник) і:

1. Увімкніть перемикач листів.
2. Вкажіть, скільки хвилин мовчання вважати збоєм: від 15 до 240, типово 30.
3. Виберіть одержувачів. Якщо нікого не вибрано, лист іде власнику закладу, а без його підтвердженої пошти адміністраторам.
4. Збережіть.

## Що потрібно знати

- Лист іде про підключений екран, який колись був у мережі. Один лист перелічує всі екрани, що замовкли одночасно.
- Коли екран повертається, надходить ще один короткий лист.
- Не більше 6 листів на заклад за годину.
- Адреса одержувача має бути підтверджена.

## Що перевірити, коли екран мовчить

Живлення, мережу та браузер чи застосунок на пристрої.
$kb$, true, 30, 'system', CURRENT_TIMESTAMP),
('kb_start_contact_support', 'contact-support', 'support', 'Як написати в підтримку', $kb$
Звернення з кабінету бачить і відповідає на нього команда платформи. Звернення створюють адміністратор і власник закладу.

## Як створити звернення

1. Відкрийте вкладку **Підтримка** і натисніть **Нове звернення**.
2. Вкажіть тему, виберіть категорію (екрани, розклад, доступ і оплата, обліковий запис, інше) і опишіть питання.
3. За потреби додайте до 3 файлів: PNG, JPEG, WebP або PDF, кожен до 2 МБ. Тип файлу перевіряється за вмістом, а не за назвою.
4. Натисніть **Надіслати**.

## Статуси

- **Нове**: команда ще не відповіла.
- **В роботі**: команда працює над питанням.
- **Чекає вашої відповіді**: команда відповіла й чекає на вас. Відповідь надійде листом на підтверджену пошту, а в кабінеті з'явиться у зверненні.
- **Вирішено**: питання закрите. Якщо напишете у вирішене звернення, воно відкриється знову.

## Поради

- Опишіть, що ви робили, що очікували і що сталося. Додайте знімок екрана.
- Не надсилайте паролі та інші секрети.
- Не більше 5 звернень і 20 повідомлень на користувача за годину.
$kb$, true, 40, 'system', CURRENT_TIMESTAMP)
ON CONFLICT ("slug") DO NOTHING;
