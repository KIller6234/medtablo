# Оновлення продакшну v1.2.0 до v1.3.0

Для `display.itbells.app`. Усі команди виконуєте ви на сервері під `root`, **по одному блоку**. Читайте вивід кожного кроку й не йдіть далі, якщо він не збігається з «Очікується». Секретів у виводі команд немає; значення змінних нікому не надсилайте.

Що нового в `v1.3.0`: брендування табло, листи (шаблони), екрани й групи, ключ API (лише читання), сповіщення про офлайн-екран, підтримка й база знань, налаштування платформи з шифрованими секретами, схеми полів і редактор шаблонів, партнери (кабінет, квоти, нарахування), вхід у кабінет з обмеженням філій.

## 0. Перед початком

- [ ] Немає повітряної тривоги й найближчу годину її не очікується (під час тривоги не оновлюємо).
- [ ] Запас часу 30-40 хв. Табло під час перезапуску показують кеш (секунди).
- [ ] Тег `v1.3.0` є на GitHub: `git ls-remote --tags origin v1.3.0` на вашому комп'ютері має дати рядок із хешем.
- [ ] Під рукою FastPanel і Cloudflare.

## 1. Новий ключ `PLATFORM_SECRETS_KEY` (обов'язково ДО розгортання)

Без нього в проді не вийде зберегти секрети в налаштуваннях платформи (SMTP-пароль тощо): ключ їх шифрує. Задайте його до розгортання. Створіть ключ **на сервері** і не показуйте його:

```bash
grep -c '^PLATFORM_SECRETS_KEY=' /etc/medtablo/medtablo.env      # 0: ключа ще немає
echo "PLATFORM_SECRETS_KEY=$(openssl rand -base64 32)" >> /etc/medtablo/medtablo.env
grep -c '^PLATFORM_SECRETS_KEY=' /etc/medtablo/medtablo.env      # 1
ls -l /etc/medtablo/medtablo.env                                   # -rw-r----- root medtablo
```

Збережіть копію ключа в менеджері паролів **окремо від резервних копій бази** (значення: `sudo grep '^PLATFORM_SECRETS_KEY=' /etc/medtablo/medtablo.env`, у чат не вставляйте). Без нього зашифровані секрети з бази не відновити. Ключ не замінюйте, не стираючи старий: ротація описана в `docs/UPGRADE_PLATFORM.md` (розділ «PLATFORM_SECRETS_KEY»).
Якщо раніше SMTP був у `medtablo.env`, він працює як і раніше: налаштування в суперадмінці лише перекривають його.

## 2. Резервна копія

```bash
cd /
sudo -u medtablo /opt/medtablo/src/deploy/backup.sh predeploy
ls -lt /var/backups/medtablo | head -5
```

Очікується `готово: <N> байт, контрольна сума записана` і свіжий файл. `deploy.sh` зробить ще одну копію, але ця перша обов'язкова: міграції не відкочуються автоматично.

## 3. nginx (оновлений фрагмент, БЕЗ reload)

Змінились ліміти тіла запиту: 5 МБ загалом, 9 МБ лише для вкладень підтримки (`/api/support/tickets`, `/api/platform/support/tickets/…`).

```bash
(
set -euo pipefail
cd /
sudo -u medtablo -H git -C /opt/medtablo/src fetch --tags --prune origin
sudo -u medtablo -H git -C /opt/medtablo/src show "v1.3.0:deploy/nginx-fastpanel.conf" > /root/nginx-fastpanel.conf.new
diff /etc/nginx/medtablo-prod.conf /root/nginx-fastpanel.conf.new || true
cp -p /etc/nginx/medtablo-prod.conf /root/medtablo-prod.conf.before-1.3.0
install -m 644 -o root -g root /root/nginx-fastpanel.conf.new /etc/nginx/medtablo-prod.conf
nginx -t
)
```

Очікується: у `diff` з'являються блоки `client_max_body_size 9m` для трьох адрес підтримки; `syntax is ok`. `nginx -t` помилка: поверніть файл (`install -m 644 -o root -g root /root/medtablo-prod.conf.before-1.3.0 /etc/nginx/medtablo-prod.conf`) і зупиніться. Reload робимо після кроку 4.

## 4. Розгортання

```bash
cd / && sudo -u medtablo -H /opt/medtablo/src/deploy/deploy.sh --ref v1.3.0 --dry-run
cd / && sudo -u medtablo -H /opt/medtablo/src/deploy/deploy.sh --ref v1.3.0
```

Що робить: збірка, ще один `predeploy`-бекап, `prisma migrate deploy` (**10 нових міграцій**, від `…user_branch_access` до `…partners`), перемикання `current`, перезапуск, health, автовідкат коду при невдачі. Очікується `розгорнуто: <час>-<коміт>, сервіс здоровий`.

Одразу після успіху:

```bash
nginx -t && systemctl reload nginx
curl -s https://display.itbells.app/api/health
```

Очікується `{"status":"ok",…,"db":"ok",…}`.
Якщо `deploy.sh` впав на `migrate deploy`: **не запускайте повторно**. Виконайте `sudo -u postgres psql -d medtablo -Atc 'select migration_name,finished_at from _prisma_migrations order by started_at desc limit 3'` і надішліть вивід. Якщо впав на health: скрипт сам повернув попередній реліз (міграції лишаються, вони сумісні зі старим кодом); `journalctl -u medtablo -n 80 --no-pager` і надішліть. Ручний відкат коду: `cd / && sudo -u medtablo -H /opt/medtablo/current/deploy/deploy.sh --rollback`.

## 5. Перевірки

```bash
systemctl is-active medtablo postgresql nginx                     # три active
/opt/medtablo/current/deploy/healthcheck.sh
sudo -u postgres psql -d medtablo -Atc "select count(*), count(finished_at) from _prisma_migrations"   # N|N (однакові числа)
sudo -u postgres psql -d medtablo -Atc "select migration_name from _prisma_migrations order by started_at desc limit 1"   # …partners
journalctl -u medtablo --since "10 min ago" -p warning --no-pager   # без Error
for u in / /admin/ /organization/login /api/health; do printf '%s ' "$u"; curl -s -o /dev/null -w '%{http_code}\n' "https://display.itbells.app$u"; done
```

Очікується: останньою міграцією `…_partners`, чотири адреси `200`.
Вручну:
- **Табло** показує розклад; зміна в кабінеті доходить за ≤ 5 с; перезавантажте відкриті табло (F5), щоб підхопили новий бандл.
- **Кабінет** (`/organization/login`): вхід, «Екрани» і групи, вкладка «Вигляд табло» (фон і підвал).
- **Суперадмінка** (`/admin/`): вхід з TOTP; нові розділи «Налаштування платформи», «Схеми й шаблони», «Партнери», «Підтримка».
- **Налаштування платформи**: якщо пошта раніше була в `medtablo.env`, перевірте «Надіслати тестовий лист». Нові значення SMTP, введені в суперадмінці, діють одразу, без перезапуску.

## 6. Cloudflare

Нових правил кешу не потрібно. Правило rate limiting `medtablo-login` уже охоплює `/api/public/v1/*` (додано 2026-12-23). Після оновлення перевірте з комп'ютера, що публічний API без ключа відповідає `401` (до оновлення був `404`):

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://display.itbells.app/api/public/v1/schedule
```

## 7. Відкриті пункти експлуатації (не блокують оновлення)

ufw, `InaccessiblePaths` в юніті systemd, SPF/DKIM для пошти, підтвердження резервних копій, регіон тривог перед запуском клініки.
