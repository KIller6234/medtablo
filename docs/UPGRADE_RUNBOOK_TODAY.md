# Оновлення продакшну сьогодні: короткий чекліст для власника

Для `display.itbells.app` (зараз `v0.5`, реліз `20261208112122-318fc3c9`) до тегу `v1.1.0-platform`. Це скорочена версія
`docs/UPGRADE_PLATFORM.md`: усі пояснення, таблиці змінних і ризики міграцій лежать там. Якщо тут і там щось розходиться,
ВІРТЕ `UPGRADE_PLATFORM.md` і напишіть розробнику.

> **Стан:** на сервері ці кроки ще не виконувались (є лише підготовка з PROD_SURVEY). Усе позначене «не перевірено» вперше
> запускається на справжньому VPS: читайте вивід кожного кроку й не йдіть далі, якщо він не збігається з «Очікується».
> Усе виконуєте ви, під `root`, **по одному блоку**. Команди нічого секретного не друкують; вміст `medtablo.env`
> нікому не надсилайте.

## 0. Перед початком

- [ ] **Немає повітряної тривоги** (кабінет, вкладка «Тривоги», або подивіться на табло) і найближчу годину її не очікується. Під час тривоги не оновлюємо й не відкочуємо.
- [ ] Запас часу 60-90 хв. Табло під час перезапуску показують кеш, людям це майже непомітно (секунди).
- [x] Клініка ще не працює: персонал попереджати не треба (рішення власника 2026-12-18). Кабінет змінює адресу з `…/admin/` на `…/organization/login`.
- [ ] Тег `v1.1.0-platform` є на GitHub (`git ls-remote --tags origin v1.1.0-platform` на вашому комп'ютері: має бути рядок з хешем). Немає: **зупиніться**, тег ставить `git-committer`.
- [ ] Відкритий доступ до FastPanel і Cloudflare (на випадок правок).
- [ ] У менеджері паролів збережені копії `SESSION_SECRET`, `QUEUE_KEY_SECRET`, `PLATFORM_KEY_SECRET` (значення читайте самі: `sudo grep '^PLATFORM_KEY_SECRET=' /etc/medtablo/medtablo.env`, у чат не вставляйте).

## Що вже підготовлено на сервері (2026-12-17, `docs/PROD_SURVEY_2026-12-17.md`)

| Що | Де | Статус |
|---|---|---|
| Копії `medtablo.env.orig` і `medtablo.service.orig` | `/root/backup-prep-20261217/` (права 700) | зроблено |
| Копії nginx до виправлення 403 | `/root/backup-nginx-20261217/` (`display.itbells.app.includes.orig`, `site.conf.orig`) | зроблено |
| Нові змінні в `/etc/medtablo/medtablo.env`: `PLATFORM_KEY_SECRET`, `PLATFORM_ORIGINS`, `CABINET_ORIGIN`, `SUPERADMIN_BASE_PATH`, `CABINET_BASE_PATH`, `APK_STORAGE_DIR`, `BACKUP_DIR`, `MONITOR_DISK_PATH` | `/etc/medtablo/medtablo.env` (640 root:medtablo) | зроблено; v0.5 їх не читає |
| Каталог APK | `/var/lib/medtablo/apk` (`medtablo:medtablo`, 750) | зроблено |
| Drop-in юніта `ReadWritePaths=/var/lib/medtablo/apk` | `/etc/systemd/system/medtablo.service.d/apk.conf` | зроблено; діє після перезапуску |
| Поточний nginx-фрагмент v0.5 | `/etc/nginx/medtablo-prod.conf` + рядок `include` у `.includes` сайту | працює |

**Ще НЕ зроблено (це і є сьогоднішнє вікно):** Node 22, зона `apk_upload` і новий nginx-фрагмент, `deploy.sh`, міграції, перший суперадмін, `migrate-existing-org`.

Швидка перевірка, що підготовка на місці (нічого не змінює):

```bash
ls -l /root/backup-prep-20261217/ /root/backup-nginx-20261217/
ls -ld /var/lib/medtablo/apk
systemctl cat medtablo | grep -n ReadWritePaths
grep -E '^(PUBLIC_URL|PLATFORM_ORIGINS|CABINET_ORIGIN|SUPERADMIN_BASE_PATH|CABINET_BASE_PATH|APK_STORAGE_DIR|BACKUP_DIR|MONITOR_DISK_PATH|CLOUDFLARE_MODE)=' /etc/medtablo/medtablo.env
grep -c '^PLATFORM_KEY_SECRET=' /etc/medtablo/medtablo.env      # 1 (значення не показується)
```

Очікується: файли є; `drwxr-x--- medtablo medtablo`; рядок з `ReadWritePaths=/var/lib/medtablo/apk`; `PUBLIC_URL`, `PLATFORM_ORIGINS`, `CABINET_ORIGIN` однакові (`https://display.itbells.app`); `CLOUDFLARE_MODE=true`; остання команда `1`.

## Крок 1. Отримати реліз у `src` і запустити попередню перевірку

Старий `src` не має `preflight.sh`, тому спершу підтягуємо код (це лише робочий каталог, живий сервіс не чіпається; `deploy.sh` зробить те саме):

```bash
cd /
sudo -u medtablo -H git -C /opt/medtablo/src fetch --tags --prune origin
sudo -u medtablo -H git -C /opt/medtablo/src checkout --quiet --detach v1.1.0-platform
sudo -u medtablo -H git -C /opt/medtablo/src describe --tags         # v1.1.0-platform
sudo -u medtablo -H git -C /opt/medtablo/src ls-tree --name-only v1.1.0-platform:apps/server/prisma/migrations/ | grep -c '^[0-9]'   # 19
```

Очікується `v1.1.0-platform` і `19` (9 уже в проді + 10 нових). Далі preflight (лише читання):

```bash
sudo bash /opt/medtablo/src/deploy/preflight.sh 2>&1 | tee /root/preflight-$(date +%F).txt
sudo bash -c 'PF_DB_URL="$(sed -n "s/^DATABASE_URL=//p" /etc/medtablo/medtablo.env | tail -n 1)" bash /opt/medtablo/src/deploy/preflight.sh --db-url-env PF_DB_URL' | grep -E 'БД|PREFLIGHT'
```

Очікується **без `FAIL`** і `БД (кількість міграцій): застосовано 9`. `WARN` на цьому етапі нормальні й очікувані: «Node 20: потрібне оновлення», «немає location /organization/», «zone apk_upload не оголошено», «`.last-success` немає». Інший `FAIL` (диск, SSE4.2, PostgreSQL відкритий назовні, міграцій не 9): **зупиніться**, надішліть вивід (секретів у ньому немає).
Відкат: не потрібен (нічого не змінено; `src` лежить на `v1.1.0-platform`, `deploy.sh` усе одно переставляє його сам).

## Крок 2. Резервні копії

```bash
cd /
sudo -u medtablo /opt/medtablo/src/deploy/backup.sh predeploy
ls -lt /var/backups/medtablo | head -5
```

Очікується `готово: <N> байт, контрольна сума записана`. Потім окрема копія, яку ротація не видалить, плюс конфіги (блок із `UPGRADE_PLATFORM.md`, розділ 1.1 і 1.3: створює `/var/backups/medtablo/keep-before-platform/` з дампом, `medtablo.env.bak`, `medtablo-prod.conf.bak`, `display.itbells.app.includes.bak`, юнітами; кінець блоку: `OK` для всіх сум). Виконайте обидва блоки звідти без змін.

Рекомендовано (розділ 1.2 того ж документа): пробне відновлення дампу в окрему базу `medtablo_restore_test` (число лікарів у ній має збігтися з бойовою; потім база видаляється тією ж командою). **Але** використовуйте `restore.sh` з `src`: `sudo -u medtablo /opt/medtablo/src/deploy/restore.sh …` (старий `current/deploy/restore.sh` у v0.5 може не мати `--target-db`).

Копія поза сервер (розділ 1.4): `age`-шифрований дамп на ваш комп'ютер, `sha256sum` звірити, файл із `/root` видалити.

Відкат кроку: не потрібен (лише створені файли).

## Крок 3. Node.js 22 (ризик!)

Ризики:
1. **`needrestart`** на Ubuntu 24.04 може сам перезапустити `medtablo` одразу після `apt install`, тобто СТАРИЙ реліз раптом піде на Node 22, зібраний під Node 20 `argon2` може впасти. Тому автоперезапуск вимикаємо на час команди (`NEEDRESTART_MODE=l`: лише показати, нічого не перезапускати; змінну читає хук `needrestart`; не перевірено на цьому сервері: після команди подивіться `systemctl status medtablo`).
2. `argon2` на Node 22 на сервері ніколи не збирали (локально працює). Перевіряємо ДО релізу: `preflight.sh --try-native` нижче і вхід у старий кабінет.

```bash
cd /
node -v                                  # v20.20.2
curl -fsSL https://deb.nodesource.com/setup_22.x -o /root/nodesource_setup22.sh && bash /root/nodesource_setup22.sh
NEEDRESTART_MODE=l apt-get install -y nodejs build-essential python3
node -v                                  # v22.x
systemctl is-active medtablo             # active
```

Перевірка нативних модулів під Node 22 (не під root, тимчасовий каталог сам прибирається, потрібен npm-реєстр):

```bash
sudo -u medtablo -H bash /opt/medtablo/src/deploy/preflight.sh --try-native | grep -E 'Нативні|PREFLIGHT'
```

Очікується `argon2@… і sharp@… збираються й працюють під node v22…`. `FAIL`: **не йдіть далі**, поверніть Node 20 (нижче) і надішліть вивід.

Тепер СТАРИЙ реліз на Node 22 (це ваша точка відкату). Робимо у вікні, коли табло можуть «моргнути»:

```bash
systemctl restart medtablo
/opt/medtablo/current/deploy/healthcheck.sh --retries 15
journalctl -u medtablo -n 30 --no-pager
```

Очікується `OK (...)`, у журналі немає `Error`/`Segmentation`. Відкрийте СТАРИЙ кабінет `https://display.itbells.app/admin/`, **увійдіть** (це перевіряє `argon2` під Node 22), перегляньте розклад.

**Відкат кроку (Node 20 назад):** `UPGRADE_PLATFORM.md`, розділ 4, п. Г (`setup_20.x`, `apt-get install --allow-downgrades nodejs=<версія-20.x>`, `systemctl restart medtablo`, healthcheck). Не перевірено на сервері.

## Крок 4. nginx: зона `apk_upload` і новий фрагмент (БЕЗ reload)

Основний конфіг сайту FastPanel не чіпаємо: наш фрагмент `/etc/nginx/medtablo-prod.conf` підключений рядком `include` у `…/fastpanel2-sites/display_itbe_usr/display.itbells.app.includes`. Детально: `deploy/README.md`, розділ 7, «FastPanel: підключення через `.includes`».

```bash
(
set -euo pipefail
cd /
test -d /etc/nginx/conf.d
KEEP=/var/backups/medtablo/keep-before-platform
test -d "$KEEP"
# the zone must be declared once in http{}, otherwise the new fragment fails nginx -t
printf 'limit_req_zone $binary_remote_addr zone=apk_upload:1m rate=6r/m;\n' > /etc/nginx/conf.d/medtablo-zones.conf
nginx -t
# keep the first (pre-upgrade) copy: a repeated run must not overwrite it
[ -e "$KEEP/medtablo-prod.conf.bak" ] || cp -p /etc/nginx/medtablo-prod.conf "$KEEP/medtablo-prod.conf.bak"
sudo -u medtablo -H git -C /opt/medtablo/src show "v1.1.0-platform:deploy/nginx-fastpanel.conf" > /root/nginx-fastpanel.conf.new
diff /etc/nginx/medtablo-prod.conf /root/nginx-fastpanel.conf.new || true
install -m 644 -o root -g root /root/nginx-fastpanel.conf.new /etc/nginx/medtablo-prod.conf
grep -c 'include /etc/nginx/medtablo-prod.conf;' /etc/nginx/fastpanel2-sites/*/display.itbells.app.includes
nginx -t
)
```

Очікується: `syntax is ok` двічі, `grep -c` = `1`. У `diff` мають з'явитись нові `location` для `/api/platform/`, `/api/android/apk/`, `/admin/` і `/organization/`. **`systemctl reload nginx` НЕ робимо** (нові `location` вказують на каталоги, яких ще немає: кабінет тимчасово перестав би відкриватись).
Якщо `nginx -t` помилка (`zero size shared memory zone`: зона не підхопилась; `duplicate`: чужий дубль): поверніть файл і зупиніться:
`install -m 644 -o root -g root /var/backups/medtablo/keep-before-platform/medtablo-prod.conf.bak /etc/nginx/medtablo-prod.conf && nginx -t`.
Якщо `conf.d` панель не підключає, зону додайте в блок `http` дозволеним способом (`deploy/README.md`, розділ 7, п. 4).
**Відкат кроку:** та сама команда `install …` (повертає v0.5-фрагмент); зону `/etc/nginx/conf.d/medtablo-zones.conf` можна лишити (нешкідлива).

## Крок 5. (рекомендовано) Репетиція міграцій на копії бази

Блок із `UPGRADE_PLATFORM.md`, крок 5 (з `REF=v1.1.0-platform`; замініть там `current/deploy/restore.sh` на `/opt/medtablo/src/deploy/restore.sh`). Створює тимчасову базу з дампа, виконує 10 нових міграцій у транзакціях і видаляє її. Очікується перелік 10 міграцій і `репетиція пройшла`. Помилка: **зупиніться**, прод не чіпали. Репетиція нічого не записує в бойову базу.

## Крок 6. Розгортання `deploy.sh` (міграції і перезапуск)

Скрипт зі старого `src` ще v0.5, але після `checkout` він перезапускає вже оновлену копію (`deploy/README.md`, розділ 5; на сервері не перевірено). Спочатку сухий прогін:

```bash
cd / && sudo -u medtablo -H /opt/medtablo/src/deploy/deploy.sh --ref v1.1.0-platform --dry-run
```

Очікується перелік кроків, нічого не змінюється. Потім справжній запуск (кілька хвилин збірки, старий реліз поки працює; простій лише секунди перезапуску):

```bash
cd / && sudo -u medtablo -H /opt/medtablo/src/deploy/deploy.sh --ref v1.1.0-platform
```

Що робить: збірка нового релізу в окремому каталозі (`npm ci`, `argon2` з коду, 4 застосунки), **ще один `predeploy`-бекап**, `prisma migrate deploy` (10 міграцій), перемикання `current`, перезапуск, health, **автовідкат при невдачі**. Очікується в кінці `розгорнуто: <час>-<коміт>, сервіс здоровий`.

**Одразу після успіху, без пауз**, перезавантажте nginx (інакше `/organization/` ще не віддається, а `/admin/` уже суперадмінка):

```bash
nginx -t && systemctl reload nginx
curl -s https://display.itbells.app/api/health
```

Очікується `{"status":"ok",…,"db":"ok",…}`.

Що дивитись, якщо `deploy.sh` впав (таблиця в `UPGRADE_PLATFORM.md`, крок 6):
- впало на збірці/`npm ci`/смоук-тесті: нового релізу немає, старий працює, база не змінена;
- впало на `migrate deploy`: база **може бути в проміжному стані**. НЕ запускайте скрипт повторно навмання; виведіть `sudo -u postgres psql -d medtablo -Atc 'select migration_name,finished_at from _prisma_migrations order by started_at desc limit 3'` і надішліть розробнику. Відновлення: розділ 4, п. Б (`UPGRADE_PLATFORM.md`);
- впало на health після перемикання: скрипт сам повернув старий реліз («автовідкат успішний»), міграції лишились (вони сумісні зі старим кодом); `journalctl -u medtablo -n 80 --no-pager` і надішліть.

**Ручний відкат коду:** `cd / && sudo -u medtablo -H /opt/medtablo/current/deploy/deploy.sh --rollback && /opt/medtablo/current/deploy/healthcheck.sh --retries 15`, потім поверніть nginx-фрагмент v0.5 (`install … medtablo-prod.conf.bak …`, `nginx -t && systemctl reload nginx`) і, якщо змінну `SUPERADMIN_BASE_PATH`/`CABINET_BASE_PATH` вважаєте за потрібне прибрати, `medtablo.env` із `/root/backup-prep-20261217/medtablo.env.orig` (порівняйте перед заміною: файл міг змінитись). Кабінет після відкату знову на `/admin/`. Повторний `--rollback` повертає назад. Відкат бази (лише за потреби): `UPGRADE_PLATFORM.md`, розділ 4, п. Б.

## Крок 7. Перевірки після розгортання

```bash
systemctl is-active medtablo postgresql nginx                     # три active
/opt/medtablo/current/deploy/healthcheck.sh
sudo -u postgres psql -d medtablo -Atc "select count(*), count(finished_at) from _prisma_migrations"   # 19|19
journalctl -u medtablo --since "10 min ago" -p warning --no-pager   # без Error
sudo -u nobody test -r /opt/medtablo/current/www/admin/index.html && echo "суперадмінка: статика читається"
sudo -u nobody test -r /opt/medtablo/current/www/organization/index.html && echo "кабінет: статика читається"
for u in / /admin/ /organization/login /api/health; do printf '%s ' "$u"; curl -s -o /dev/null -w '%{http_code}\n' "https://display.itbells.app$u"; done
curl -s -o /dev/null -w '%{http_code}\n' https://display.itbells.app/api/platform/auth/me      # 401 або 403, не 404
```

Очікується: `19|19`; усі чотири адреси `200`; `/api/platform/auth/me` не `404` (`404` = змінні платформи не підхопились: `journalctl -u medtablo | grep "platform routes"`). Ще вручну:
- **Табло** (відкрийте на ПК): показує розклад; змініть лікаря в кабінеті, на табло зміна за ≤ 5 с; після оновлення **перезавантажте відкриті табло** (F5).
- **Кабінет** `https://display.itbells.app/organization/login`: вхід адміна (усіх розлогінило, це нормально), «Журнал», «Екрани».
- **`https://display.itbells.app/admin/`** показує вхід суперадмінки (без назви клініки).
- **Тестова тривога** (лише коли справжньої немає): «Тест жовтий» → «Тест червоний» → «Відбій» на табло.
- WebSocket: `curl` із розділу 3 `UPGRADE_PLATFORM.md`, п. 9 (очікується `101`).
Невдача на табло чи вході в кабінет (500, табло без розкладу > 10 хв): **відкат кроку 6** вище. Невдача лише суперадмінки чи APK: не відкочуємо, пишемо розробнику.

Cloudflare (ви або людина з доступом): правила кешу для `/admin/*` і `/organization/*` (HTML без кешу), «Purge Everything» після оновлення, rate limit для `POST /api/platform/apk/releases` і `POST /api/platform/auth/*`: `deploy/cloudflare.md`, розділ 3. `curl -sI https://display.itbells.app/admin/ | grep -i cf-cache-status` не повинен бути `HIT` для `index.html`.

## Крок 8. Перший суперадмін

```bash
cd / && sudo -u medtablo -H node --env-file=/etc/medtablo/medtablo.env /opt/medtablo/current/apps/server/dist/create-superadmin.js --email <ваша-пошта>
```

Команда друкує **одне** посилання `https://display.itbells.app/admin/setup#token=…` (30 хв, спрацьовує один раз). Відкрийте його в браузері, задайте пароль (від 12 символів), відскануйте QR у застосунку-автентифікаторі й введіть код. Посилання нікому не надсилайте. Не вийшло: запустіть ще раз із `--force`.
**Відкат:** `sudo -u medtablo node --env-file=/etc/medtablo/medtablo.env /opt/medtablo/current/apps/server/dist/platform-recover.js disable <ваша-пошта>`. Швидко вимкнути всю платформу: прибрати `PLATFORM_KEY_SECRET=…` з `medtablo.env`, `systemctl restart medtablo` (табло й кабінет працюють).

## Крок 9. Заклад-пілот у модель платформи (`migrate-existing-org`)

Для закладу без філії й запису доступу: створює першу філію (назва = назва закладу), проставляє її поверхам і лікарям, видає доступ `medical` (`active`, без підписки, без дати закінчення). Лікарів, екрани, налаштування й користувачів не змінює (`docs/CLI.md`). Перед запуском свіжий бекап і визначення закладу:

```bash
cd /
sudo -u medtablo /opt/medtablo/current/deploy/backup.sh predeploy
sudo -u postgres psql -d medtablo -Atc 'select id, slug, name from "Organization" where "deletedAt" is null'
```

Очікується один рядок (на проді 1 заклад). Підставте його `id` або `slug` замість `<id-або-slug>`. Лімітів 50/5/50 і всіх чотирьох опцій (`queue`, `widget`, `api`, `branding`) повторно задаємо ЯВНО (це й типові значення; на проді 0 екранів і 1 користувач, тож «не менше за використання» виконується):

```bash
cd / && sudo -u medtablo -H env NODE_ENV=production node --env-file=/etc/medtablo/medtablo.env /opt/medtablo/current/apps/server/dist/migrate-existing-org.js --org <id-або-slug> --max-screens 50 --max-branches 5 --max-users 50 --options queue,widget,api,branding --dry-run
```

Очікується «буде зроблено», перша філія «створюється», кількість поверхів (на проді 3) і лікарів без філії збігається, ліміти не менші за використання. Код `3` (заклад не знайдено, ліміт менший, немає `--confirm`): **зупиніться**. Лише тоді те саме з `--confirm` замість `--dry-run`:

```bash
cd / && sudo -u medtablo -H env NODE_ENV=production node --env-file=/etc/medtablo/medtablo.env /opt/medtablo/current/apps/server/dist/migrate-existing-org.js --org <id-або-slug> --max-screens 50 --max-branches 5 --max-users 50 --options queue,widget,api,branding --confirm
```

Очікується «зроблено», «відбиток до/після збігається», `Готово: перенесено закладів 1`. Код `1`: нічого не записано, надішліть вивід. Повторний запуск безпечний («доступ medical уже є»). `--all` не використовуйте.

> **Власник пілота.** Скрипт власника **не призначає** (опції для цього немає). Роль «Власник» (змінює логотип і брендування закладу) призначається окремо в суперадмінці: «Клієнти» → пілот → «Користувачі» → **«Призначити власником»**. Користувач у закладі на проді один; **вам треба вирішити, хто він: уточніть у клініки, кому віддати цю роль** (`docs/QUESTIONS.md`). До призначення адміністратор не зможе змінити логотип. Після призначення обидва (колишній власник і новий) входять знову.

Перевірка: суперадмінка → «Клієнти» → пілот → «Доступи»: `medical`, «без підписки», опції й ліміти; одна філія; у кабінеті `GET /api/access` (F12 → мережа) дає `status: active`, `readOnly: false`; табло показують розклад як раніше; тестова тривога доходить.
**Відкат:** для коду нічого (старий код філії й доступ ігнорує). Стан бази повертається лише з дампа `predeploy` (`UPGRADE_PLATFORM.md`, розділ 4, п. Б). **НЕ закривайте доступ у суперадмінці як «відкат»**: стан `closed` остаточний (вимикає розклад і тривоги).

## Крок 10. Завершення

- [ ] `systemctl start medtablo-backup.service && ls -l /var/backups/medtablo` (новий `medtablo-daily-*.dump` і `.sha256`); потім `ls -l --time-style=full-iso /var/backups/medtablo/.last-success` (маркер для моніторингу).
- [ ] Не видаляйте `/var/backups/medtablo/keep-before-platform/` щонайменше тиждень; попередній реліз лишається в `/opt/medtablo/releases` для відкату.
- [ ] Перші 24 год: `/api/health` (`accessStatusJob.stale` = `false` за 2-3 хв і через добу), `journalctl -u medtablo -p warning`; зовнішній UptimeRobot на публічну адресу.
- [ ] Після будь-якої дії в FastPanel: `curl -sI https://display.itbells.app/api/health` і перевірка, що в `.includes` лишився рядок `include` (`deploy/README.md`, розділ 7).
- [ ] Повідомте розробника: що виконано, виводи перевірок, що розійшлось (для `docs/PROGRESS.md`).

## Питання власнику перед вікном

1. **Хто власник пілота** (кому призначити роль «Власник» у кабінеті закладу)?
2. Який e-mail для першого суперадміна (крок 8)?
3. Підтвердьте, що тег `v1.1.0-platform` залито на GitHub (`git-committer`): без нього `deploy.sh` не знайде ревізію.
4. Cloudflare: хто виконує правила кешу і rate limit (крок 7)?
