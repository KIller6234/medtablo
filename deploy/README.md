# Розгортання МедТабло на VPS Contabo (Ubuntu 22.04 / 24.04 + FastPanel)

Для `display.itbells.app` (Ubuntu 24.04, Cloudflare Origin-сертифікат) є коротка покрокова інструкція: `docs/DEPLOY_DISPLAY.md`.
Цей файл містить пояснення й загальний випадок.

> **Продакшн `display.itbells.app` уже працює** (v0.5, перше розгортання виконано 2026-12-08). Оновлення працюючого сервера до версії з
> платформою й суперадмінкою (нові змінні, міграції БД, Node 22, шляхи `/admin/` і `/organization/` на одному домені, бекап і відкат) описано в `docs/UPGRADE_PLATFORM.md`.
> Твердження про «ще не запускалось на сервері» нижче стосуються деталей, перелічених у розділі «Що поки не перевірено на сервері».

> Статус: скрипти написані й перевірені лише локально (`bash -n`, shellcheck, `systemd-analyze verify`, сценарії deploy/відкату
> з підставними npm/prisma/health, логіка бекапу з підставним pg_dump, команда першого адміна на тимчасовій БД).
> На справжньому сервері вони ще НЕ запускалися. Кроки, що залежать від інтерфейсу FastPanel, позначені
> «звірте в панелі»: назви пунктів меню у вашій версії можуть відрізнятися. Знайшли розбіжність: запишіть її.

Схема: браузер -> (Cloudflare, див. `deploy/cloudflare.md`) -> nginx FastPanel (HTTPS, статика табло та адмінки)
-> `/api/` і `/ws` на Node.js `127.0.0.1:3000` -> PostgreSQL 16 на `127.0.0.1:5432`.
Node.js працює під systemd (`deploy/medtablo.service`), сам піднімається після падіння.

Файли: `deploy.sh` (розгортання/оновлення/відкат), `backup.sh`, `restore.sh`, `healthcheck.sh`, `lib.sh` (спільне),
`medtablo.service`, `medtablo-backup.{service,timer}`, `ecosystem.config.cjs` (PM2, альтернатива), `nginx-site.conf`
(фрагмент для сайту у FastPanel), `cloudflare.md` (Cloudflare), `preflight.sh` (попередня перевірка сервера, лише читання). Усі команди нижче виконуються на сервері; `sudo` потрібен там, де вказано.

## Попередня перевірка сервера (`preflight.sh`)

Перед оновленням (і перед першим розгортанням) запустіть `deploy/preflight.sh`: він **нічого не змінює** (не пише файлів, не
перезапускає, не встановлює, не видаляє, не міняє базу) і не друкує жодних секретів: зі змінних `/etc/medtablo/*.env` показує
лише ІМЕНА й те, чи задані вони. Для кожного пункту виводить `[OK]`, `[WARN]`, `[FAIL]` або `[SKIP]` (з причиною), потім рядок
`PREFLIGHT: N OK, N WARN, N FAIL, N SKIP` і блок «Що зробити» з посиланням на крок `docs/UPGRADE_PLATFORM.md`. Код виходу 0, якщо немає `FAIL`.
`WARN` не блокує, але читайте його; `FAIL` виправте до оновлення; `SKIP` означає «не перевірялось» (причина в рядку).

Що перевіряється: ОС (Ubuntu 24.04), вільне місце (`/`, каталог PostgreSQL, `BACKUP_DIR`: ≥ 15% і ≥ 5 ГБ; менше 2 ГБ це `FAIL`),
пам'ять, swap, SSE4.2; Node (22 `OK`, 20 `WARN` «крок 1»), джерело Node (NodeSource чи nvm), той самий `node` у systemd-юніті,
`gcc`/`make`/`python3`; PostgreSQL (версія 16, слухає лише `127.0.0.1`, `pg_isready`); служби `medtablo`, `postgresql`, `nginx` і юніт
(`User=medtablo`, `EnvironmentFile`, `ReadWritePaths`, `InaccessiblePaths`); nginx (`server_name`, `/admin/`, `/organization/`, `/ws`,
зона `apk_upload`); env-файл (права, ІМЕНА обов'язкових змінних і ЩО БРАКУЄ); бекапи (`.last-success` ≤ 26 год, останній дамп, розмір, права
каталогу, таймер або cron), офсайт (`/etc/medtablo/offsite.env`: права й імена, `.offsite-last-success`); `ufw` (22/80/443 відкриті, 5432 закритий);
каталог APK; порти 3000 і 3100; версія застосунку.

```bash
# Від root (рекомендовано: тоді перевіряються ufw, nginx -t, права на каталоги і env-файл):
sudo bash /opt/medtablo/src/deploy/preflight.sh 2>&1 | tee /root/preflight-$(date +%F).txt
# Вивід безпечно надсилати розробнику: у ньому немає значень секретів, паролів, URL бази.

# Від користувача medtablo (без root частина пунктів дає SKIP):
sudo -u medtablo -H bash /opt/medtablo/src/deploy/preflight.sh

# Додаткові перевірки (кожна за окремим прапорцем):
sudo bash /opt/medtablo/src/deploy/preflight.sh --check-dump      # sha256 і pg_restore --list найновішого дампа (читає весь файл)
sudo bash /opt/medtablo/src/deploy/preflight.sh --online          # DNS і https://<домен>/api/health через Cloudflare (потрібна мережа)
sudo -u medtablo -H bash /opt/medtablo/src/deploy/preflight.sh --try-native   # argon2 і sharp під встановлений Node, у каталозі mktemp -d
```

Перегляд виводу: `... | less -R` або збережений файл `/root/preflight-<дата>.txt`; лише проблеми: `grep -E '^\[(WARN|FAIL)\]' /root/preflight-<дата>.txt`.
Файл у `/root` створює `tee` у вашій команді, сам скрипт нічого не пише.

**База (кількість міграцій, розмір).** Скрипт сам URL бази з файлу не читає. Передайте його ЗМІННОЮ СЕРЕДОВИЩА процесу (значення не потрапляє
ні в аргументи, ні у вивід; сесія psql лише для читання). Ніколи не робіть `cat`/`echo` цієї змінної:

```bash
sudo bash -c 'PF_DB_URL="$(sed -n "s/^DATABASE_URL=//p" /etc/medtablo/medtablo.env | tail -n 1)" bash /opt/medtablo/src/deploy/preflight.sh --db-url-env PF_DB_URL'
```

Очікується `застосовано 9` (прод `v0.5`); більше значить, що оновлення вже виконувалось. `--try-native` не запускається від root (скрипт
відмовляється: `npm install` під root небезпечний) і потребує доступу до npm-реєстру та `build-essential`; це єдина дія, що пише,
і тільки у власний каталог `mktemp -d`, який прибирається при виході. Що скрипт НЕ перевіряє: Cloudflare-правила (лише заголовки
відповіді з `--online`), роботу FastPanel, реальні табло, наявність активної повітряної тривоги (перевірте в адмінці вручну). Скрипт
перевірено лише на машині розробки (підставні програми й одна справжня машина без сервера); на VPS замовника його ще не запускали.

## 0. Що знадобиться

SSH-доступ із правами sudo, доступ до FastPanel, домен `.com`, адреса git-репозиторію проєкту. Ключ Ukraine Alarm
(`UKRAINEALARM_TOKEN`) вносить замовник у `.env` сервера (ніколи не в git). `UKRAINEALARM_API_BASE` у проді лишати порожнім: ключ надсилається лише на `api.ukrainealarm.com`; інший хост дозволено тільки з `UKRAINEALARM_API_BASE_ALLOW_CUSTOM=true`.

Рекомендовано одразу: вхід SSH лише за ключем, `PermitRootLogin no`, `ufw allow 22,80,443/tcp` (і `ufw enable`; це лише до підключення Cloudflare — потім дозволити 80/443 тільки діапазонам Cloudflare за `deploy/cloudflare.md`, розділ 4),
`fail2ban`, `unattended-upgrades`; у FastPanel сильний пароль і 2FA. Порт 3000 і 5432 назовні не відкривати.

Cloudflare: у `.env` задайте `CLOUDFLARE_MODE=true` (лише коли домен справді проксується Cloudflare), налаштування Cloudflare, правила кешу, перевірка
заголовків і закриття джерела від прямого доступу описані в `deploy/cloudflare.md`. Закриття джерела від прямого доступу (файрвол лише для діапазонів Cloudflare І Authenticated Origin Pulls або секретний заголовок, `default_server` з 444) ОБОВ'ЯЗКОВЕ: без нього публічно не відкривайте. Без `CLOUDFLARE_MODE` за Cloudflare ліміти й журнал бачать адресу вузла Cloudflare.
Проєкт вимагає Node.js 22 LTS (Node 20 вийшов із підтримки в квітні 2026); `deploy.sh` відмовиться працювати на старішому.

## 1. Користувач і каталоги

```bash
sudo adduser --system --group --home /opt/medtablo --shell /usr/sbin/nologin medtablo   # без входу в систему
sudo mkdir -p /etc/medtablo /var/backups/medtablo /opt/medtablo
sudo chown medtablo:medtablo /opt/medtablo
sudo chmod 755 /opt/medtablo            # nginx (користувач сайту) має читати /opt/medtablo/current/www
sudo install -d -o medtablo -g medtablo -m 700 /var/backups/medtablo
# Android-оновлення (ADR 0025, необов'язково): каталог APK поза web root, лише для користувача сервера
sudo install -d -o medtablo -g medtablo -m 750 /var/lib/medtablo/apk       # у medtablo.env: APK_STORAGE_DIR=/var/lib/medtablo/apk
# Каталог має існувати ДО старту: у medtablo.service є ReadWritePaths=/var/lib/medtablo/apk (інакше systemd не запустить сервіс).
# Інший шлях у APK_STORAGE_DIR вимагає такого самого шляху в ReadWritePaths юніта.
```

Команди від імені цього користувача запускаємо як `sudo -u medtablo <команда>` (оболонка йому не потрібна).

## 2. Node.js 22

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs git curl build-essential python3   # обов'язкові: argon2 збирається з коду (див. нижче)
node -v   # має бути v22.x
```

Обробка логотипа (ADR 0020) використовує `sharp`: готовий бінарник libvips приходить пакетами `@img/sharp-linux-x64` (опційні залежності, скрипти встановлення не потрібні, тому `npm ci --ignore-scripts` у `deploy.sh` працює). Потрібні Linux x64 з glibc 2.26+ (Ubuntu 22.04 підходить) і процесор з SSE4.2; Alpine/musl потребує іншого пакета. Ніяких системних бібліотек ставити не треба.

Готовий бінарник `argon2@0.45.2` на Node 20.20.2 падав із Segmentation fault (перевірено локально; на Node 22 не перевірялось, тому збірка з коду лишається обов'язковою). `npm rebuild argon2` у `deploy.sh`
це помічає й збирає бібліотеку з коду, тому без `build-essential` і `python3` розгортання не вдасться.

## 3. PostgreSQL 16

**Ubuntu 24.04:** PostgreSQL 16 є в стандартному архіві, репозиторій PGDG не потрібен:
`sudo apt-get update && sudo apt-get install -y postgresql-16 postgresql-client-16`.

**Ubuntu 22.04** (в архіві лише 14), репозиторій PGDG:

```bash
sudo apt-get install -y curl ca-certificates
sudo install -d /usr/share/postgresql-common/pgdg
sudo curl -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc --fail https://www.postgresql.org/media/keys/ACCC4CF8.asc
echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt jammy-pgdg main" \
  | sudo tee /etc/apt/sources.list.d/pgdg.list
sudo apt-get update && sudo apt-get install -y postgresql-16 postgresql-client-16
psql --version   # 16.x
```

Якщо FastPanel уже поставила власний PostgreSQL іншої версії, не змішуйте: узгодьте версію з нами (питання в QUESTIONS.md).
Перевірте, що сервер слухає лише localhost: `sudo -u postgres psql -c "show listen_addresses"` має дати `localhost`.

### База і користувач (мінімальні права)

```bash
DB_PASS="$(openssl rand -hex 24)"; echo "$DB_PASS"    # запишіть у менеджер паролів, у файлі історії не лишайте
sudo -u postgres psql <<SQL
CREATE ROLE medtablo LOGIN PASSWORD '$DB_PASS';
CREATE DATABASE medtablo OWNER medtablo;
REVOKE ALL ON DATABASE medtablo FROM PUBLIC;
SQL
unset DB_PASS
```

Пароль у hex (без спецсимволів): скрипти розбирають `DATABASE_URL` без %-кодування.

## 4. Файл змінних `/etc/medtablo/medtablo.env`

`.env.example` у корені репозиторію це шаблон для РОЗРОБКИ (локальна база, адреси localhost): у прод його не копіюйте.
Він лише довідник назв і пояснень усіх змінних. Для продакшену створіть файл із блоком нижче:

```bash
sudo install -m 640 -o root -g medtablo /dev/null /etc/medtablo/medtablo.env
sudoedit /etc/medtablo/medtablo.env
```

```
NODE_ENV=production
PORT=3000
HOST=127.0.0.1
DATABASE_URL=postgresql://medtablo:<пароль з кроку 3>@127.0.0.1:5432/medtablo
PUBLIC_URL=https://<ваш-домен>
CORS_ORIGINS=
SESSION_SECRET=<openssl rand -hex 32>
QUEUE_KEY_SECRET=<openssl rand -hex 32, ОКРЕМЕ значення>
UKRAINEALARM_TOKEN=<ключ Ukraine Alarm>
CLOUDFLARE_MODE=<true лише коли домен справді проксується Cloudflare, інакше false>
```

Кожен секрет згенеруйте окремим запуском `openssl rand -hex 32` на сервері й одразу вставте у файл.

- `QUEUE_KEY_SECRET` (не менше 32 символів) шифрує в базі ключі систем черги. Без нього сервер стартує, але зберегти ключ черги
  в адмінці не вдасться. **Не змінюйте його** після першого використання: збережені ключі перестануть розшифровуватися, і їх
  доведеться вводити заново. **Зробіть окрему копію** (менеджер паролів): у `pg_dump` і в бекапах цього файлу немає, тож після
  втрати сервера без цього значення ключі з відновленої бази прочитати не вдасться. Заміна лише у разі витоку: старе значення
  тимчасово перенесіть у `QUEUE_KEY_SECRET_PREVIOUS`, нове впишіть у `QUEUE_KEY_SECRET`, перезапустіть сервіс і заново
  збережіть налаштування черги в кожному закладі.
- `UKRAINEALARM_TOKEN` видає Ukraine Alarm; вноситься лише в цей файл. Без нього розклад працює, а карта показує «Немає даних».
  Той самий ключ не запускайте паралельно на іншому компʼютері чи сервері: ліміт запитів спільний.
- `NODE_ENV=production` юніт і PM2-конфіг задають самі, значення з файлу їх не перекриває.

Сервер у продакшені не стартує без `DATABASE_URL`, `SESSION_SECRET` (>= 32 символи) і `PUBLIC_URL`. `CORS_ORIGINS` лишіть порожнім:
табло й адмінка на тому самому домені. Файл не потрапляє в git і не показується в логах.

## 5. Клон репозиторію і перше розгортання

Доступ до репозиторію через deploy key (лише читання), НЕ через токен в адресі (`https://token@...` заборонено: токен потрапляє в
`.git/config` і в історію команд):

```bash
sudo -u medtablo install -d -m 700 /opt/medtablo/.ssh
sudo -u medtablo ssh-keygen -t ed25519 -N "" -f /opt/medtablo/.ssh/id_ed25519
sudo cat /opt/medtablo/.ssh/id_ed25519.pub        # додайте як Deploy key (read-only) у репозиторії
sudo -u medtablo ssh -o StrictHostKeyChecking=ask git@<хост-репозиторію> true   # звірте відбиток хоста з офіційним
sudo -u medtablo git clone --branch main git@<хост>:<організація>/<репозиторій>.git /opt/medtablo/src
```

`deploy.sh` на кожному запуску оновлює `src` до розгортаної ревізії (`git fetch` + `checkout --detach`) і перезапускає
вже оновлену свою копію, тому `deploy/*.sh` і файли юнітів у `src` завжди відповідають релізу. Файли в `/etc/systemd/system`
він не змінює: після оновлення порівняйте `diff /opt/medtablo/src/deploy/medtablo.service /etc/systemd/system/medtablo.service`
і за потреби скопіюйте заново та виконайте `sudo systemctl daemon-reload`.

Дозвіл на перезапуск і зупинку без пароля (лише ці дві команди; файл спершу перевіряється; зупинка потрібна, щоб невдале ПЕРШЕ розгортання не лишало сервіс працювати без `current`):

```bash
echo 'medtablo ALL=(root) NOPASSWD: /usr/bin/systemctl restart medtablo, /usr/bin/systemctl stop medtablo' | sudo tee /root/medtablo.sudoers.tmp >/dev/null
sudo visudo -cf /root/medtablo.sudoers.tmp && sudo install -m 440 -o root -g root /root/medtablo.sudoers.tmp /etc/sudoers.d/medtablo
sudo rm -f /root/medtablo.sudoers.tmp
```

Установіть юніти (до першого розгортання вони не стартують, бо немає `current`; це нормально):

```bash
sudo cp /opt/medtablo/src/deploy/medtablo.service /etc/systemd/system/
sudo cp /opt/medtablo/src/deploy/medtablo-backup.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable medtablo
```

Спершу сухий прогін (нічого не змінює), потім перше розгортання:

```bash
sudo -u medtablo /opt/medtablo/src/deploy/deploy.sh --dry-run
sudo -u medtablo /opt/medtablo/src/deploy/deploy.sh --ref origin/main
```

**Не розгортайте й не перезапускайте сервер під час повітряної тривоги** (це стосується і оновлення, і відкату з розділу 10):
дочекайтеся відбою. Скрипт стан тривоги сам не перевіряє.

Скрипт: збирає реліз у `/opt/medtablo/releases/<час>-<коміт>` (`npm ci --ignore-scripts`, потім явне `npm rebuild` лише для
argon2, esbuild, prisma), збирає сервер в один файл `apps/server/dist/index.js` (`apps/server/build.mjs`: код `@medtablo/shared` вбудовано, у `node_modules` лишаються лише залежності сервера) поруч лежить `index.js.map` (для читабельних стеків; сервіс запускається з `--enable-source-maps`; карта лишається в `apps/server/dist/`, у `www/` копіюються лише збірки табло й адмінки, nginx її не віддає) і запускає його смоук-тест (`scripts/check-server-bundle.mjs`), залежності для розробки (`devDependencies`) у релізі навмисно лишаються: `prisma migrate deploy` потребує Prisma CLI; робить бекап БД (крім першого розгортання), застосовує міграції (`prisma migrate deploy`), перемикає `current`,
перезапускає сервіс і перевіряє `/api/health`. Якщо перевірка не пройшла, повертає попередній реліз, а зламаний видаляє.
Повторний запуск на тому самому коміті нічого не робить, лише якщо цей коміт активний і сервіс здоровий (`--force`: зробити знову).

## 6. Перший адміністратор

Окремої команди «створити адміна» в застосунку немає. Є сід (`apps/server/src/seed-cli.ts`): він створює заклад `org_demo`,
користувача `admin` і ДЕМО-розклад (13 лікарів) лише якщо розкладу ще немає. Пароль адміна (не менше 10 символів) вводиться
прихованим запитом і передається через stdin, а не в аргументах команди (аргументи видно в `ps`). Змінні середовища
підключає `node --env-file` (Node 20.6+; файл не виконується як shell):

```bash
set +o history                       # цей сеанс не пишеться в історію
read -rs -p "Пароль адміна: " ADMIN_PW; echo
printf '%s\n' "$ADMIN_PW" | sudo -u medtablo sh -c 'cd /opt/medtablo/current && read -r SEED_ADMIN_PASSWORD && export SEED_ADMIN_PASSWORD && exec env NODE_ENV=production node --env-file=/etc/medtablo/medtablo.env --import tsx apps/server/src/seed-cli.ts'
unset ADMIN_PW; set -o history
```

Очікується `seed: done`. Ця команда перевірена на тимчасовій локальній БД (створився `admin` з роллю `admin`); на сервері не запускалась.
Відоме обмеження: окремого «чистого» початкового скрипта ще немає (питання в QUESTIONS.md).
`NODE_ENV=production` у команді обовʼязковий: без нього сід додасть демо-тарифи платформи і демо-доступ на один рік,
після якого підключення нових екранів буде обмежене.

### Обовʼязково після сіду (до підключення екранів)

1. **Область тривог.** Сід записує демо-значення (область № 10, Київська). Увійдіть у кабінет (`https://<домен>/organization/login`),
   вкладка «Тривоги»: виберіть СВОЮ область (за потреби район або громаду) і натисніть «Зберегти». Інакше табло показуватиме
   тривоги чужої області й мовчатиме під час ваших.
2. **Пароль адміністратора.** Замініть пароль, заданий під час сіду (його бачив той, хто розгортав): в адмінці кнопка
   «Змінити пароль» угорі праворуч (потрібен поточний пароль; повторний запуск сіду пароль НЕ змінює). Тут же, на вкладці
   «Користувачі», заведіть окремі облікові записи персоналу (адміністратор, редактор, перегляд), щоб `admin` не був спільним.

3. Замініть демо-назву закладу, імпортуйте реальний розклад з Excel, видаліть демо-лікарів, перевірте адреси укриттів поверхів.

### Забутий пароль адміністратора

Звичайні зміни паролів робляться в адмінці: власний — кнопка «Змінити пароль», чужий — вкладка «Користувачі». Якщо ж увійти
не може жоден адміністратор, власник сервера задає новий пароль командою:

```bash
sudo -u medtablo node --env-file=/etc/medtablo/medtablo.env /opt/medtablo/current/apps/server/dist/reset-password.js admin
```

Пароль (10–128 символів) запитується двічі й не показується; в аргументах команди його немає. Очікується
`Password changed. All sessions of this user are signed out.` Блокування після невдалих спроб знімається, у «Журналі»
зʼявляється запис від `server-cli`. На сервері команда ще не запускалась.

### Суперадмінка платформи (поки не потрібна для роботи табло)

Шляхи (ADR 0027, один origin, без піддомену): суперадмінка `/admin/`, кабінет закладу `/organization/` (вхід `/organization/login`, брендований `/organization/<slug|uuid>`), табло `/`.
`deploy.sh` кладе збірки в `www/`: табло в корінь, `apps/superadmin/dist` у `www/admin/`, `apps/admin/dist` у `www/organization/`
(кабінет збирається з `ADMIN_BASE=/organization/`, це типове значення скрипта). Скрипт перевіряє `index.html` усіх трьох і те, що ассети
посилаються на свій базовий шлях. Старий кабінет із `/admin/` переїхав на `/organization/`; **переадресації немає**, бо `/admin/` тепер суперадмінка
(порядок переїзду і попередження закладу: `docs/UPGRADE_PLATFORM.md`, розділ «Переїзд кабінету»). Вебсервер віддає обидві зони фрагментом `deploy/nginx-site.conf`.
Доки змінні нижче не задано, маршрутів `/api/platform/*` немає, а табло й кабінет працюють як завжди.

Коли суперадмінку вмикатимуть, у `/etc/medtablo/medtablo.env` додаються дві змінні:

- `PLATFORM_KEY_SECRET`: окремий результат `openssl rand -hex 32`. Шифрує секрети одноразових кодів (TOTP) персоналу
  платформи. Зробіть копію, як для `QUEUE_KEY_SECRET`: після зміни чи втрати значення ніхто з персоналу не ввійде, доки
  кожному не виконають `reset`.
- `PLATFORM_SECRETS_KEY` (необов'язкова, ADR 0048): `openssl rand -base64 32`, значення не друкувати. Потрібна, щоб зберігати секрети в
  суперадмінці («Налаштування»); без неї сервер працює, секрети зберегти не можна. Копія **окремо від бекапів бази**.
- `PLATFORM_ORIGINS`: адреса суперадмінки. За ADR 0027 це той самий домен, що й `PUBLIC_URL` (наприклад `https://display.itbells.app`,
  без шляху): суперадмінка працює на `/admin/`, кабінет закладів на `/organization/`, окремого піддомену, DNS-запису чи
  server-блоку nginx не потрібно. Адреса не повинна збігатися з жодним записом `CORS_ORIGINS`, інакше сервер не стартує.
- `CABINET_ORIGIN`: адреса кабінету закладів, у цьому розгортанні така сама, як `PUBLIC_URL` (наприклад `https://display.itbells.app`),
  лише схема й хост (без шляху). У продакшені тільки `https`. З неї сервер складає одноразове посилання «Увійти в кабінет клієнта»
  для суперадмінки; без неї посилання відносне й працює лише коли суперадмінка й кабінет на одному origin (розробка через
  проксі). Береться тільки з конфігурації, ніколи із заголовка Host.

**Моніторинг, Telegram і allowlist (необов'язково, ADR 0024; не перевірено на VPS).** Змінні в `/etc/medtablo/medtablo.env`:

- `TELEGRAM_BOT_TOKEN` і `TELEGRAM_CHAT_ID`: обидві або жодної. Бота створює власник у @BotFather (команда `/newbot`), додає його в групу, а номер групи (від'ємне число) бере з `https://api.telegram.org/bot<токен>/getUpdates` після будь-якого повідомлення в групі (запит виконуйте на своєму комп'ютері, токен нікуди не вставляйте й не надсилайте). Токен секретний: тільки у файлі змінних (права 640), не в репозиторії, не в чаті. Без обох змінних сповіщення вимкнені. Сервер надсилає повідомлення, коли не працюють база даних, щоденна задача доступу (понад 26 год), опитування тривог, або масово відпали екрани; однакове повідомлення не частіше, ніж раз на `NOTIFY_DEDUP_MIN` хв (типово 60); відновлення це вікно не скидає, тож якщо збій повернувся раніше, нового повідомлення не буде. Екрани закритих і призупинених клієнтів у «масово офлайн» не рахуються.
- `PLATFORM_IP_ALLOWLIST`: адреси або мережі, з яких дозволено `/api/platform/*`, через кому (`203.0.113.0/24,198.51.100.7`). Порожньо = перевірки немає. Помилка в записі зупиняє старт (дивіться `journalctl -u medtablo`); надто широкі записи (IPv4 менше /16, IPv6 менше /32) і вимкнений `CLOUDFLARE_MODE` у продакшені дають попередження в журналі. За Cloudflare обовʼязково `CLOUDFLARE_MODE=true`, інакше перевіряється адреса Cloudflare, а не клієнта. Якщо випадково закрили собі вхід: виправте змінну у файлі й `sudo systemctl restart medtablo` (через API це не змінюється). За бажанням продублюйте ті самі адреси правилом Cloudflare WAF для піддомену суперадмінки.
- Стан платформи для власника і менеджера: `GET /api/platform/monitoring` (після входу в суперадмінку); публічний `/api/health` тепер містить `alerts` (статус опитування тривог). Екран моніторингу в самій суперадмінці ще не зроблено.

Обліковими записами персоналу керує лише власник сервера командами нижче (замініть email та імʼя). Пароль (не менше 12
символів) запитується двічі й не показується; в аргументах і у файлі змінних його не тримайте. Інструменти відмовляються
працювати без `PLATFORM_KEY_SECRET` (`disable` він не потрібен).

```bash
RUN='sudo -u medtablo node --env-file=/etc/medtablo/medtablo.env'
DIST=/opt/medtablo/current/apps/server/dist
$RUN $DIST/platform-create-user.js you@example.org 'Імʼя Прізвище' owner   # роль owner або manager
$RUN $DIST/platform-recover.js reset you@example.org     # загублений телефон або пароль: нові пароль і TOTP
$RUN $DIST/platform-recover.js disable you@example.org   # звільнення чи витік: вхід закрито
```

**Перший суперадмін.** Одразу після деплою (потрібні `PLATFORM_KEY_SECRET`, `PLATFORM_ORIGINS`, за потреби `PLATFORM_SETUP_URL`):

```bash
$RUN $DIST/create-superadmin.js --email you@example.org
```

Команда друкує в консоль одноразове посилання (дійсне 30 хв, спрацьовує один раз): відкрийте його, задайте пароль і
підтвердіть код із застосунку-автентифікатора. Посилання ніде більше не зберігається; загубили - запустіть команду ще раз з
`--force`. Якщо активний суперадмін уже є, команда відмовляє (код виходу 3); `--force` додає ще одного. Для звільнених і
загублених телефонів лишаються `reset`/`disable` вище в цьому розділі.
Посилання має вигляд `https://…/setup#token=…`: токен у фрагменті не потрапляє ні в лог проксі, ні в Referer. Команді потрібні ті самі змінні середовища, що й серверу (`--env-file=/etc/medtablo/medtablo.env`, як у `$RUN` вище, або `EnvironmentFile` у systemd). Якщо єдиного власника вимкнено (`disable`), нового можна створити без `--force`. `reset` для користувача, який не завершив налаштування, відмовляє: видайте посилання повторно з `--force`.

`create` і `reset` показують секрет TOTP лише один раз: одразу додайте його в застосунок-автентифікатор. `reset` і
`disable` завершують усі сеанси цієї людини й пишуть запис у журнал платформи. `reset` також знімає блокування і знову
вмикає вимкнений запис. На сервері ці команди ще не запускались.

## 7. Сайт у FastPanel і SSL

Звірте в панелі (інтерфейс може відрізнятися):

1. DNS: запис A домену на IP сервера (якщо перед сервером Cloudflare: `deploy/cloudflare.md`).
2. Створіть сайт на домені. Тип: звичайний/статичний сайт з власним кореневим каталогом (не PHP).
   Кореневий каталог: `/opt/medtablo/current/www`.
3. SSL: у картці сайту випустіть сертифікат Let's Encrypt (або вставте Cloudflare Origin-сертифікат, якщо домен проксується
   Cloudflare), увімкніть редирект HTTP -> HTTPS.
4. **Фрагмент nginx підключається через `.includes`, а не вставкою в конфіг сайту** (інцидент 2026-12-13, `docs/PROD_SURVEY_2026-12-17.md`): панель перегенерує основний конфіг і стирає ручні правки. Беріть `deploy/nginx-fastpanel.conf` (для чистого nginx без панелі лишається `deploy/nginx-site.conf`: у панелі він дає `"gzip" directive is duplicate`). Порядок нижче, у підрозділі «FastPanel: підключення через `.includes`».
   **Перед цим** оголосіть зони rate limit (директива `limit_req_zone` дозволена лише в блоці `http`, тому вона не входить
   у фрагмент і без неї `nginx -t` падає): `sudo install -m 644 /opt/medtablo/src/deploy/nginx-zones.conf /etc/nginx/conf.d/medtablo-zones.conf && sudo nginx -t`.
   (файл з `src` має бути з потрібної ревізії: після `git fetch` і `git checkout` або `deploy.sh`; на працюючому сервері, де `src` ще старий, вставте з нього лише рядок `limit_req_zone … zone=apk_upload` вручну, як у `UPGRADE_PLATFORM.md`, крок 4.)
   Якщо FastPanel не підключає `conf.d/*.conf`, додайте вміст `deploy/nginx-zones.conf` у `http` способом, який дозволяє панель
   (окремий файл у каталозі, що підключається до `http`); продовжуйте лише після `syntax is ok`. Зону оголошують один раз на сервер.
5. Не відкривайте порт 3000 назовні: Node слухає лише `127.0.0.1`.
6. Заголовок HSTS у фрагменті має `includeSubDomains`: браузери вимагатимуть HTTPS для ВСІХ піддоменів домену на 180 днів.
   Якщо на піддоменах є щось лише на HTTP, приберіть `includeSubDomains` (у `deploy/nginx-site.conf` і в налаштуваннях сервера).

Якщо FastPanel має режим «Reverse proxy на порт» лише для всього сайту, статику з `www/` він не віддасть; тоді потрібен
сайт зі статичним коренем і додатковими `location` (як у фрагменті).

### FastPanel: підключення через `.includes`

Файл `<домен>.includes` сайту FastPanel вмикається всередині блоку `server` і не перезаписується панеллю (на відміну від основного `<домен>.conf`). Тому наш фрагмент лежить окремо, а в `.includes` стоїть один рядок `include`.

Підключення (від `root`; `<користувач-сайту>` на проді `display_itbe_usr`, перевірте `ls /etc/nginx/fastpanel2-sites/`):

```bash
INC=/etc/nginx/fastpanel2-sites/<користувач-сайту>/display.itbells.app.includes
# 1. copy of what is there now (the original of 2026-12-17 is in /root/backup-nginx-20261217/)
cp -p "$INC" "/root/display.itbells.app.includes.$(date +%F-%H%M).bak"
# 2. our fragment as a root-owned file (never include it from /opt/medtablo: that tree is writable by the deploy user)
sudo -u medtablo -H git -C /opt/medtablo/src show "<тег>:deploy/nginx-fastpanel.conf" > /root/nginx-fastpanel.conf.new
install -m 644 -o root -g root /root/nginx-fastpanel.conf.new /etc/nginx/medtablo-prod.conf
# 3. the single include line (only if it is not there yet)
grep -qxF 'include /etc/nginx/medtablo-prod.conf;' "$INC" || echo 'include /etc/nginx/medtablo-prod.conf;' >> "$INC"
# 4. check, and only then reload
nginx -t && systemctl reload nginx
```

Очікується `syntax is ok` і `test is successful`. `nginx -t` не `successful`: **не перезавантажуйте**, поверніть попередній `/etc/nginx/medtablo-prod.conf` (з копії) і надішліть повний текст помилки. Помилка `directive is duplicate` означає, що в конфіг потрапив фрагмент для чистого nginx (`nginx-site.conf`) або дубль `include`: у конфігурації панелі нічого не видаляйте.

Перевірка після reload:

```bash
grep -c 'include /etc/nginx/medtablo-prod.conf;' /etc/nginx/fastpanel2-sites/*/display.itbells.app.includes   # 1
nginx -T 2>/dev/null | grep -n root_path                                      # наш set $root_path іде ПІСЛЯ панельного
curl -sI https://display.itbells.app/api/health | head -1                     # 200
curl -sI https://display.itbells.app/admin/ | head -1                         # 200
curl -sI https://display.itbells.app/organization/login | head -1             # 200
```

**Що робити після перегенерації конфігу панеллю** (зміна налаштувань сайту, перевипуск сертифіката, оновлення FastPanel). Ознака: сайт віддає `403`, або `/admin/` і `/organization/` не відкриваються, або `grep -c` вище дає `0`. Тоді:

1. `grep -c medtablo-prod.conf /etc/nginx/fastpanel2-sites/*/display.itbells.app.includes`: якщо `0`, повторіть пункт 3 команд вище (додати рядок `include`); файл `/etc/nginx/medtablo-prod.conf` панель не чіпає.
2. Якщо немає й самого `medtablo-prod.conf`: повторіть пункти 2 і 3.
3. `nginx -t && systemctl reload nginx`, потім перевірка вище.
4. Після **будь-якої** дії в панелі виконуйте `curl -sI https://display.itbells.app/api/health`: 4 доби `403` у грудні 2026 ніхто не помітив. Потрібен зовнішній моніторинг (UptimeRobot) саме на публічну адресу.

Чи переживає `.includes` перегенерацію, **не перевірено** (`PROD_SURVEY_2026-12-17.md`, «Ризики, що лишаються»). Аварійне повернення до стану до `include`: `cp -a /root/backup-nginx-20261217/display.itbells.app.includes.orig /etc/nginx/fastpanel2-sites/<користувач-сайту>/display.itbells.app.includes && nginx -t && systemctl reload nginx` (сайт повернеться до `403`, зате без нашого фрагмента; після цього відновіть робочий `include`).

### Зони `/admin/` і `/organization/`, брендована сторінка входу закладу

У `deploy/nginx-site.conf` для кожної зони є свої `location`: `= /<зона>/index.html` (`Cache-Control: no-store`), `^~ /<зона>/assets/` (рік, `immutable`, без запасного
`index.html`) і `^~ /<зона>/` із власним `try_files … /<зона>/index.html`. Тому брендована адреса `/organization/<slug|uuid>` і `/organization/login` віддають збірку
кабінету, а `/admin/…` збірку суперадмінки. Запити без кінцевого `/` переадресовуються на форму зі слешем. Умови:

- кабінет зібрано з `ADMIN_BASE=/organization/` (типове значення `deploy.sh`), суперадмінку з базою `/admin/`; `SUPERADMIN_BASE_PATH` і `CABINET_BASE_PATH` у `/etc/medtablo/medtablo.env` мають збігатися з цими шляхами (інші значення потребують зміни і збірок, і фрагмента nginx);
- `deploy.sh` приймає лише `ADMIN_BASE=/organization/`: фрагмент nginx прив'язаний до цього шляху (інакше скрипт зупиняється). Змінити шлях можна лише разом із фрагментом і `CABINET_DIR` у скрипті;
- змінна збірки `VITE_CABINET_BASE_PATH` (без кінцевого `/`, типово `/organization`) виводиться `deploy.sh` з `ADMIN_BASE` і передається в `npm run build`: плеєр показує за нею адресу кабінету на екрані підключення, суперадмінка посилається на неї; це змінна збірки, не сервера (`.env.example`);
- `PUBLIC_URL` задано: з нього суперадмінка складає адресу закладу;
- Cloudflare не кешує `/api/*` (`deploy/cloudflare.md`, розділ 3): `/api/public/branding/*` віддається з `no-store`.
- Cloudflare: додайте правило Rate Limiting для `/api/public/branding/*`, наприклад 60 запитів за хвилину з однієї IP-адреси
  (дія Block або Managed Challenge). Сервер сам обмежує 60 запитів/хв з адреси і 600/хв на весь процес (відповідь 429), але
  правило на краю відсікає сканування, доки трафік не дійшов до VPS.

**Заголовки зон** (однакові в кожному `location` зони, бо `add_header` у `location` скасовує успадковані): CSP як `apps/server/src/security-headers.ts`
(`default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'`:
без `unsafe-inline`, без `https:`), `X-Robots-Tag: noindex, nofollow, noarchive`, `Cross-Origin-Opener-Policy: same-origin`, HSTS, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy: no-referrer`.
Якщо змінюєте `security-headers.ts`, змініть обидві зони у фрагменті (тест `tests/deploy-nginx-zones.test.ts` порівнює їх із кодом сервера).
Табло на `/` лишилось із попередньою CSP.

**Чия CSP для `/api/platform` (рішення R1.4c).** Діє CSP бекенда (зона `superadmin` у `security-headers.ts`, разом із `X-Robots-Tag`): блок `location ^~ /api/platform/`
НЕ приховує її (`proxy_hide_header Content-Security-Policy` там немає) і не додає другу CSP від nginx, лише решту заголовків безпеки. Те саме для `= /api/platform/apk/releases`.
Для решти `/api/*` лишилось як було: CSP бекенда прихована, діє серверна CSP nginx. Причина: політика API суперадмінки має жити в одному місці (код сервера, тест `security-headers`),
і двох одночасних CSP не повинно бути (діяв би їхній перетин).

Перевірка після розгортання (на сервері не виконувалась):

```bash
curl -sI https://<домен>/organization/<uuid>              # 200, text/html, no-store, CSP без unsafe-inline, X-Robots-Tag, COOP
curl -sI https://<домен>/admin/                           # 200, збірка суперадмінки, ті самі заголовки
curl -sI https://<домен>/api/platform/auth/me        # рівно одна CSP (від сервера)
curl -s  https://<домен>/api/public/branding/<uuid>       # {"name":"...","logoUrl":...,"color":...}
```

## 8. Запуск і перевірка

```bash
sudo systemctl start medtablo           # якщо deploy.sh вже перезапустив, це не потрібно
systemctl status medtablo --no-pager
journalctl -u medtablo -n 50 --no-pager
/opt/medtablo/current/deploy/healthcheck.sh                                  # напряму до Node
/opt/medtablo/current/deploy/healthcheck.sh https://<домен>/api/health      # через проксі й SSL
curl -sI https://<домен>/ | head -20    # 200, заголовки CSP/HSTS
```

Очікується `OK ...  {"status":"ok",...,"db":"ok"}`. Ендпоінт перевіряє лише процес і зʼєднання з БД. Стан звʼязку з
Ukraine Alarm дивіться окремо: адмінка, вкладка «Тривоги». Зовнішній моніторинг: безкоштовний UptimeRobot на `https://<домен>/api/health`.

Перевірка «саме піднімається»: `sudo systemctl kill -s SIGKILL medtablo`, приблизно за 35 с `systemctl is-active medtablo` = `active`
(пауза перед перезапуском 30 с навмисна: щоб цикл падінь не перевищив ліміт запитів до Ukraine Alarm, 2 на хвилину).

## 9. Бекапи

Логотипи закладів (ADR 0016) зберігаються в PostgreSQL (таблиця `OrganizationLogo`), тож входять у `pg_dump`; окремого каталогу для файлів немає.

```bash
sudo systemctl enable --now medtablo-backup.timer      # щодня о 03:15
systemctl list-timers medtablo-backup.timer
sudo systemctl start medtablo-backup.service           # пробний запуск зараз
ls -l /var/backups/medtablo                            # файли -rw------- (600), поруч .sha256
```

`pg_dump` (custom-формат), кожен файл перевіряється (`pg_restore --list`, розмір) і отримує `.sha256`. Лишається 14 найновіших
щоденних і 5 найновіших «predeploy». Ротація за кількістю, тож якщо бекапи зупиняться, старі не зникнуть.
Бекапи лежать на тому самому сервері: це не захист від втрати VPS. Копіювання в інше місце: розділ «Офсайт-бекап» нижче (питання в QUESTIONS.md).
У дампі лікарі, облікові записи й хеші паролів: перед виносом із сервера ЗАШИФРУЙТЕ (наприклад `age -r <відкритий-ключ> файл.dump > файл.dump.age`
або `gpg --encrypt`), ключ зберігайте окремо від бекапів.
**Файли Android (APK).** Якщо задано `APK_STORAGE_DIR`, `backup.sh` кладе поруч з дампом архів `apk-<вид>-<час>.tar` (лише `*.apk`, без тимчасових файлів) із `.sha256` і ротує так само, як дампи (14 щоденних, 5 «predeploy»). Без архіву рядки релізів у базі посилатимуться на файли, яких нема, і оновлення екранів зупиниться (сервер тоді просто нічого не пропонує). Відновлення файлів вручну: `sudo -u medtablo tar --extract --file=<apk-...tar> --directory=/var/lib/medtablo/apk`; `restore.sh` каталог APK не чіпає. Не перевірено на VPS.
**Nginx і завантаження APK.** Розділ у `nginx-site.conf` дозволяє тіло до 95 МБ лише для `POST /api/platform/apk/releases` (решта API лишається на 5 МБ) і вимикає буферизацію завантаження APK для екранів. Сервер приймає файл до 90 МБ. Для цього шляху в `nginx-site.conf` є `limit_req` (6 запитів на хвилину, burst 2): зона `apk_upload` оголошена у `deploy/nginx-zones.conf` (блок `http`, див. розділ 7, п. 4), а таке саме правило rate limiting додайте в Cloudflare для `/api/platform/apk/releases` (за Cloudflare nginx бачить адреси Cloudflare, тож власний ліміт грубий). Cloudflare на безкоштовному тарифі пропускає запит до 100 МБ, тож 90 МБ проходить; якщо підняти ліміт, перевірте тариф. Не перевірено на VPS.
Як альтернатива таймеру, рядок cron для користувача `medtablo`: `15 3 * * * BACKUP_DIR=/var/backups/medtablo /opt/medtablo/current/deploy/backup.sh daily`.

### Моніторинг диска і бекапу в застосунку (R1.8a)

Поверх UptimeRobot сервер сам стежить за двома речами й пише в той самий Telegram-чат (`TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID`, без них сповіщень немає):

1. **Вільне місце.** Тривога, якщо вільного менше 15 % АБО менше 5 ГБ (`MONITOR_DISK_MIN_PERCENT`, `MONITOR_DISK_MIN_GB`). Перевіряються диски каталогів `MONITOR_DISK_PATH` (диск з даними, напр. `/var/lib/postgresql`), `APK_STORAGE_DIR` і `BACKUP_DIR`; береться найгірший.
2. **Вік бекапу.** `backup.sh daily` після успіху оновлює файл `$BACKUP_DIR/.last-success`; тривога, якщо він старший за 26 годин (`MONITOR_BACKUP_MAX_AGE_HOURS`). Бекап `predeploy` маркер не оновлює, щоб не маскувати зламаний таймер. Без маркера (старий скрипт) береться час найновішого `medtablo-daily-*.dump`; якщо каталог порожній, тривога лунає, коли сервер працює довше за поріг.

Додайте у `/etc/medtablo/medtablo.env` (сервіс `medtablo` читає каталог тим самим користувачем `medtablo`, що й `medtablo-backup.service`):

```
BACKUP_DIR=/var/backups/medtablo
MONITOR_DISK_PATH=/var/lib/postgresql
```

`MONITOR_DISK_PATH` лише для `statfs`, права на читання вмісту не потрібні. Якщо хоч один налаштований шлях диска не читається, статус диска не вищий за `unknown` (`ok` не показується, `low` лишається). Після перезапуску сервера «відновлено» для тривоги, що була до перезапуску, не надсилається (процес її не памʼятає). Порожній каталог бекапів вважається проблемою через 26 год від старішого з моментів: старт сервісу або остання зміна самого каталогу (часті деплої не маскують відсутній бекап; невдалі спроби `backup.sh`, що створюють файли в каталозі, зсувають цей момент: це відома неточність).

Без `BACKUP_DIR` стан бекапу «unknown» і сповіщень немає (це не помилка). Повторне повідомлення про ту саму проблему не раніше ніж через `NOTIFY_DEDUP_MIN` хвилин, а коли все знову гаразд, приходить одне повідомлення «відновлено». Перевірка раз на 5 хвилин, збій перевірки процес не валить. Стан видно лише в `GET /api/platform/monitoring` (відсотки, години, статуси `ok`/`low`/`stale`/`unknown`, без шляхів); публічний `GET /api/health` цих полів не має навмисно. Токен бота лише у цьому env-файлі: ні в логах, ні в БД, ні у відповідях.

Перевірка після оновлення: `sudo -u medtablo /opt/medtablo/current/deploy/backup.sh daily`, потім `ls -l --time-style=full-iso /var/backups/medtablo/.last-success` (свіжий час) і поле `backup` у `GET /api/platform/monitoring` (`"status":"ok"`). Не перевірено на VPS.

### Офсайт-бекап (R1.11)

Локальні бекапи лежать на тому самому VPS, тож втрата сервера знищує й їх. `deploy/offsite-backup.sh` щодня копіює останній
`medtablo-daily-*.dump` (і `apk-daily-*.tar`, якщо є) на Hetzner Storage Box. **Чому rsync, а не borg:** Storage Box підтримує
rsync через SSH без жодного ПЗ на боці сховища, а `backup.sh` уже робить окремі файли з `.sha256` і власною ротацією: rsync лише
переносить їх, і відновлення потребує тільки `age`/`gpg` і звичайного `pg_restore`, без репозиторію borg і його пароля (менше
рухомих частин у аварії). Втрата дедуплікації неістотна: дамп невеликий, 30 копій вміщаються в мінімальний тариф.

Що робить скрипт: перевіряє локальну `.sha256` дампу; **шифрує до відправки** (за замовчуванням `age`, відкритим ключем; приватний
ключ на сервері не потрібен і не має там бути); копіює `*.age` і `*.age.sha256` через rsync (SSH, порт 23, `StrictHostKeyChecking=yes`);
рахує sha256 на Storage Box і порівнює з локальним; лишає на боці сховища 30 останніх копій кожного виду (`OFFSITE_KEEP`);
лише після всього цього атомарно пише `$BACKUP_DIR/.offsite-last-success` (права 600). Будь-яка помилка дає код виходу ≠ 0 і
маркер не оновлюється. Захист від паралельного запуску: `flock` на `$BACKUP_DIR/.offsite.lock`. У командному рядку й логах секретів
немає (лише імена файлів і розміри). `offsite-backup.sh --dry-run` перевіряє налаштування й локальні файли та показує, що буде
зроблено; нічого не шифрує, не копіює й не підключається.

**Що потрібно від власника** (до першого запуску; без цього скрипт нічого не робить):

1. Замовити Hetzner Storage Box, у його налаштуваннях увімкнути SSH-підтримку (rsync по SSH) і створити підкаталог, напр. `medtablo`
   (скрипт сам виконає `mkdir -p`).
2. Згенерувати окремий SSH-ключ для сервера і додати його ПУБЛІЧНУ частину у `authorized_keys` Storage Box (інструкція Hetzner:
   «SSH Keys»). Окремий ключ, не робочий.
3. Згенерувати пару age **на своєму комп'ютері, не на сервері**: `age-keygen -o medtablo-backup.key`; на сервер піде лише рядок
   `age1...` (відкритий ключ). Файл `medtablo-backup.key` зберігайте окремо (менеджер паролів + офлайн-копія): без нього копії
   не розшифрувати. (Якщо вже користуєтеся gpg: `OFFSITE_ENCRYPTION=gpg`, відкритий ключ імпортований у зв'язку ключів користувача `medtablo`.)
4. Секрети (приватний SSH-ключ, адреси) нікуди не пересилайте й не кладіть у репозиторій чи чат: їх вносить на сервері той, хто його адмініструє.

**Налаштування на сервері** (виконує людина з доступом; користувач `medtablo`):

```bash
sudo apt install -y rsync age openssh-client
sudo install -d -m 700 -o medtablo -g medtablo /etc/medtablo/offsite
sudo install -m 600 -o medtablo -g medtablo /dev/null /etc/medtablo/offsite/id_ed25519
sudoedit /etc/medtablo/offsite/id_ed25519          # вставте ПРИВАТНИЙ ключ SSH для Storage Box
sudo install -m 600 -o medtablo -g medtablo /dev/null /etc/medtablo/offsite.env
sudoedit /etc/medtablo/offsite.env                 # вміст нижче
# Відбиток хоста: спершу у тимчасовий файл, звірка з відбитком від Hetzner (docs.hetzner.com, Storage Box, SSH), лише потім у known_hosts
sudo -u medtablo ssh-keyscan -p 23 uNNNNNN.your-storagebox.de > /tmp/offsite-hostkeys
ssh-keygen -lf /tmp/offsite-hostkeys               # порівняйте відбитки з тими, що публікує Hetzner; не збігаються: НЕ продовжуйте
sudo install -m 600 -o medtablo -g medtablo /tmp/offsite-hostkeys /etc/medtablo/offsite/known_hosts && rm /tmp/offsite-hostkeys
# Каталог журналу, який може писати medtablo
sudo install -d -m 750 -o medtablo -g medtablo /var/log/medtablo
```

```
OFFSITE_HOST=uNNNNNN.your-storagebox.de
OFFSITE_USER=uNNNNNN
OFFSITE_PORT=23
OFFSITE_PATH=medtablo
OFFSITE_SSH_KEY=/etc/medtablo/offsite/id_ed25519
OFFSITE_KNOWN_HOSTS=/etc/medtablo/offsite/known_hosts
OFFSITE_AGE_RECIPIENT=age1...відкритий-ключ...
OFFSITE_KEEP=30
OFFSITE_MAX_AGE_HOURS=36
```

Формат: один `КЛЮЧ=значення` на рядок, без пробілів навколо `=` і без коментарів у кінці рядка (рядки не з `OFFSITE_*` ігноруються, файл як shell не виконується, при повторі ключа діє останній). Шляхи лише з літер, цифр і `. _ - /`; `OFFSITE_PATH` відносний. Для gpg: `OFFSITE_ENCRYPTION=gpg` і `OFFSITE_GPG_RECIPIENT=<повний відбиток, 40 символів 0-9 A-F>`.

Скрипт відмовляється стартувати, якщо `offsite.env` ширший за 600 або належить іншому користувачеві. Шлях до файлу можна змінити
змінною `OFFSITE_ENV_FILE` (лише для тестів). **Запуск після щоденного бекапу** (cron користувача `medtablo`, бекап о 03:15):
`30 3 * * * umask 027; /opt/medtablo/current/deploy/offsite-backup.sh >> /var/log/medtablo/offsite.log 2>&1` (журнал 640) (або свій systemd-таймер).

**Як перевірити** (після налаштування, у присутності розробника):

```bash
sudo -u medtablo /opt/medtablo/current/deploy/offsite-backup.sh --dry-run      # що буде зроблено; нічого не копіює
sudo -u medtablo /opt/medtablo/current/deploy/offsite-backup.sh                # справжній запуск; код виходу 0
ls -l --time-style=full-iso /var/backups/medtablo/.offsite-last-success        # свіжий час
# На своєму комп'ютері: завантажте *.dump.age і *.sha256 зі Storage Box, звірте sha256sum -c,
# розшифруйте приватним ключем (age -d -i medtablo-backup.key файл.dump.age > файл.dump) і зробіть pg_restore --list файл.dump
```

Раз на квартал повторюйте останній крок (відновлення з офсайт-копії на тестовій базі, див. наступний розділ): копія, яку ніхто
не розшифровував, не вважається бекапом.

**Свіжість і «бекап іще йде».** Скрипт відмовляється відправляти дамп старший за `OFFSITE_MAX_AGE_HOURS` (36 год): значить, зламався `backup.sh`, а застарілу копію не слід видавати за свіжу. Якщо найновіший дамп іще без `.sha256` (щоденний бекап ще виконується), скрипт зупиняється з помилкою (fail closed) і нічого не копіює; запустіть його знову пізніше, інший (старіший) дамп замість нього не береться. У маркер `.offsite-last-success` пишеться час, ім'я відправленого дампу і його mtime. Помилки ssh/rsync/age у журналі маскують хост, користувача й шляхи ключів. Повторна передача перезаписує файл на Storage Box; перерваний обмін лишається в прихованому `.rsync-partial`, а ротація рахує лише копії з `.sha256`.

**Моніторинг:** R1.8a поки стежить лише за `.last-success`; маркер `.offsite-last-success` у моніторинг НЕ додано (подальший крок:
така сама перевірка віку, напр. тривога за 50 годин). До того контролюйте код виходу cron/логу.

**Ізоляція від процесу Node.** Юніт `medtablo.service` має `InaccessiblePaths=/etc/medtablo/offsite /etc/medtablo/offsite.env`: приватний
SSH-ключ Storage Box і конфіг офсайту процесу Node (він розбирає ZIP/PNG/APK) недоступні. `BACKUP_DIR` навмисно НЕ закрито:
моніторинг читає маркери `.last-success` і `.offsite-last-success` (вік бекапу). `offsite-backup.sh` запускається з cron/окремого
юніта, а `medtablo-backup.service` є окремим юнітом без цього обмеження, тож вони ключ бачать. Перевірка на сервері (після
`systemctl daemon-reload && systemctl restart medtablo`): `sudo nsenter -t $(systemctl show -p MainPID --value medtablo) -m ls /etc/medtablo/offsite`
має дати «No such file or directory» (не перевірено на реальному VPS). Якщо вашого користувача `medtablo` використовують і cron, і Node,
обмеження діє лише на юніт Node, а не на інші процеси цього користувача.

**Подальший крок (не вимагається зараз).** Тримайте бекапи під ОКРЕМИМ OS-користувачем (наприклад `medtablo-backup`: власник
`/etc/medtablo/offsite*` і `BACKUP_DIR`, для Node лише читання маркерів) і дайте йому піддоступ Storage Box без права видалення
(або вмикайте знімки Hetzner Storage Box), щоб зламаний сервер не міг стерти зовнішні копії.

**Чесно про перевірку.** Скрипт перевірено лише локально: `bash -n`, тести на підставних `ssh`/`rsync`/`age`/`gpg`
(`tests/deploy-offsite-backup.test.ts`: dry-run, успіх, збій rsync/ssh/шифрування, розбіжність sha256, права env, паралельний запуск,
ротація, відсутність секретів у виводі). **Не перевірено на сервері й з реальним Hetzner Storage Box**: зокрема що на боці Storage Box
доступні команди `mkdir -p`, `ls`, `rm`, `sha256sum` у його обмеженій оболонці (за документацією Hetzner мають бути), порт 23, поведінка rsync.
Перший справжній запуск робіть під наглядом.

### Перевірка відновлення на тестовій базі (зробіть один раз після першого бекапу і раз на квартал)

Прод-базу це не чіпає:

```bash
sudo -u postgres psql -c "CREATE DATABASE medtablo_restore_test OWNER medtablo;"
F=$(ls -t /var/backups/medtablo/medtablo-daily-*.dump | head -1)
sudo -u medtablo /opt/medtablo/current/deploy/restore.sh "$F" --verify-only
sudo -u medtablo /opt/medtablo/current/deploy/restore.sh "$F" --target-db medtablo_restore_test
# Очікується: «таблиць у public = N, застосованих міграцій = M», M > 0. Звірте з продом:
sudo -u postgres psql -d medtablo_restore_test -c 'select count(*) from "Doctor"'
sudo -u postgres psql -c "DROP DATABASE medtablo_restore_test;"
```

### Відновлення прод-бази після аварії

```bash
sudo systemctl stop medtablo
sudo -u medtablo /opt/medtablo/current/deploy/restore.sh /var/backups/medtablo/<файл>.dump --production
sudo systemctl start medtablo && /opt/medtablo/current/deploy/healthcheck.sh
```

Скрипт спершу перевіряє файл (контрольна сума, це дамп МедТабло), відмовляється працювати при увімкненому застосунку, просить ввести
назву бази, робить страхувальну копію `medtablo-prerestore-*.dump` (без неї не продовжує) і лише тоді відновлює однією транзакцією.
Якщо бази зовсім немає: створіть її (крок 3), потім команда вище.

### Повернення дампу, зробленого ДО міграцій платформи

Стосується дампів, знятих до будь-якої з міграцій `20261208120000_platform_data_model`, `20261208130000_role_owner`,
`20261208130100_platform_suoq_part_a`.

`restore.sh --production` відновлює поверх наявної схеми. Старий дамп не знає про нові таблиці, які посилаються на `Organization`,
тому видалити старі обʼєкти не вдасться: відновлення зупиниться з помилкою, а база лишиться як була. Відновіть дамп у НОВУ порожню
базу і поміняйте бази місцями (поточна збережеться під іншою назвою). Замініть `medtablo` на назву своєї бази, якщо вона інша:

```bash
sudo systemctl stop medtablo
sudo -u postgres psql -c "CREATE DATABASE medtablo_restore OWNER medtablo;"
sudo -u postgres psql -c "REVOKE ALL ON DATABASE medtablo_restore FROM PUBLIC;"
sudo -u medtablo /opt/medtablo/current/deploy/restore.sh /var/backups/medtablo/<файл>.dump --target-db medtablo_restore
sudo -u postgres psql -c "ALTER DATABASE medtablo RENAME TO medtablo_before_restore;"
sudo -u postgres psql -c "ALTER DATABASE medtablo_restore RENAME TO medtablo;"
```

Разом із даними поверніть і код попереднього релізу (`deploy.sh --rollback`, розділ 10), потім `sudo systemctl start medtablo`
і `healthcheck.sh`. Ці кроки ще не відрепетировані: перевірте їх на копії до оновлення прод-сервера.

## 10. Оновлення і відкат

```bash
sudo -u medtablo /opt/medtablo/src/deploy/deploy.sh --ref <тег-або-origin/main>
sudo -u medtablo /opt/medtablo/current/deploy/deploy.sh --rollback    # назад на попередній реліз (лише код)
```

Відкат НЕ скасовує міграції БД. Якщо оновлення зіпсувало дані, відновіть із `medtablo-predeploy-*.dump` (розділ 9).

**Увага, суперадмінка.** Код релізів до міграції платформи не фільтрує журнал за типом автора. Якщо у базі вже є записи про дії
персоналу платформи, після відкату лише коду адміністратор закладу побачить їх у своєму журналі (разом з email та IP).
Коли суперадмінкою вже користуються, не відкочуйтесь на такий реліз без повернення бази з дампу.
**Увага, роль «Власник».** Релізи до міграції `20261208130000_role_owner` не знають цієї ролі: після відкату лише коду
користувач з роллю власника не зможе увійти (і список користувачів його закладу не відкриється). Якщо власника вже
призначено, перед відкатом запишіть логіни власників і тимчасово зробіть їх адміністраторами:

```bash
sudo -u postgres psql -d medtablo -c "SELECT login FROM \"User\" WHERE role = 'owner';"
sudo -u postgres psql -d medtablo -c "UPDATE \"User\" SET role = 'admin' WHERE role = 'owner';"
```

Після повернення на новий реліз поверніть роль кожному записаному логіну:
`sudo -u postgres psql -d medtablo -c "UPDATE \"User\" SET role = 'owner' WHERE login = '<логін>';"`.

Невдале розгортання саме повертає попередній реліз і не псує `--rollback`; повторний `--rollback` повертає назад.
Так само обробляється збій самої команди перезапуску. Якщо невдало вперше (попереднього релізу немає), скрипт прибирає `current` і ЗУПИНЯЄ сервіс (`STOP_CMD`), а в журналі пише про це; якщо зупинити не вдалося, він просить зупинити вручну: `sudo systemctl stop medtablo`.
Старі релізи (5 останніх) лежать у `/opt/medtablo/releases`. Під час повітряної тривоги не оновлюйте й не відкочуйте.

### Оновлення з версії v0.3 (тег `v0.3-mvp`)

Виконуйте по порядку, не під час тривоги.

1. У `/etc/medtablo/medtablo.env` (`sudoedit`): видаліть `ALERTS_TOKEN` (старе джерело тривог, значення більше не
   використовується й до нового сервісу не підходить), додайте `UKRAINEALARM_TOKEN` і `QUEUE_KEY_SECRET` (розділ 4).
2. Розгорніть: `sudo -u medtablo /opt/medtablo/src/deploy/deploy.sh --ref <тег-або-origin/main>`.
3. Оновіть юніт (`deploy.sh` цього не робить):

   ```bash
   sudo cp /opt/medtablo/current/deploy/medtablo.service /etc/systemd/system/
   sudo systemctl daemon-reload && sudo systemctl restart medtablo
   /opt/medtablo/current/deploy/healthcheck.sh --retries 15
   ```

4. Якщо зон `deploy/nginx-zones.conf` на сервері ще немає (`ls /etc/nginx/conf.d/medtablo-zones.conf`), встановіть їх (розділ 7, п. 4).
   FastPanel: замініть раніше вставлений фрагмент nginx повним вмістом нового `/opt/medtablo/current/deploy/nginx-site.conf`
   (змінилися `/ws`, логотип, `sw-kill.js`). `deploy.sh` налаштування панелі не змінює.
5. Адмінка, вкладка «Тривоги»: перевірте область, заново виберіть район або громаду (стара привʼязка до громади видаляється
   міграцією) і стан звʼязку з Ukraine Alarm.
6. Перезавантажте вже відкриті табло (F5 у браузері на ПК; на Android TV закрийте й відкрийте застосунок): відкрита сторінка
   інакше працює на старому коді. Те саме з відкритими вкладками адмінки.

## Аварійне вимкнення Service Worker (kill switch)

Табло ставить `sw.js` (кеш оболонки для старту без інтернету, ADR 0012). Якщо новий воркер зламав екрани, не чекаючи виправлення:

Nginx віддає табло з `/opt/medtablo/current/www` (туди `deploy.sh` копіює збірку):

```bash
cd /opt/medtablo/current/www
sudo -u medtablo cp -n sw.js /var/backups/medtablo/sw.js.orig   # копія ПОЗА каталогом сайту: файли в webroot публічні
sudo -u medtablo cp sw-kill.js sw.js
curl -s https://<домен>/sw.js | grep -c '"kill":true'            # очікується 1
```

`sw.js` віддається з `no-cache`, плеєр перевіряє його щогодини, при появі мережі й при показі сторінки: кожне табло встановить kill-версію,
видалить кеші `medtablo-shell-*`, зніме реєстрацію й перезавантажить сторінку вже без воркера (до 1 години). Kill-версія перезавантажує
лише ті сторінки, які ще були під старим воркером, тож якщо `sw.js` довго лишається kill-версією, табло не перезавантажуються в циклі.

Потім розгорніть виправлений реліз звичайним порядком (розділ 10): новий реліз має власний робочий `sw.js`, і табло зареєструють
його заново. Увага: змінений файл лишається в старому релізі; якщо `--rollback` повертає на нього, спершу поверніть оригінал
(`sudo -u medtablo cp /var/backups/medtablo/sw.js.orig <каталог того релізу>/www/sw.js`). Після інциденту видаліть копію:
`sudo -u medtablo rm /var/backups/medtablo/sw.js.orig`.

## 11. PM2 замість systemd (лише якщо потрібно)

**Правило: на сервері працює рівно ОДИН екземпляр застосунку: або systemd, або PM2, ніколи обидва**, і без cluster-режиму.
Реєстр підключених табло й ліміт запитів до Ukraine Alarm живуть у памʼяті одного процесу: з двома частина екранів не отримає
змін, а ліміт ключа буде перевищено.

Перехід на PM2: спершу приберіть юніт systemd (так випадковий запуск `deploy.sh` без змінних не підніме другий екземпляр):

```bash
sudo systemctl disable --now medtablo
sudo rm /etc/systemd/system/medtablo.service && sudo systemctl daemon-reload
sudo npm i -g pm2
sudo -u medtablo -H pm2 start /opt/medtablo/current/deploy/ecosystem.config.cjs
sudo -u medtablo -H pm2 save
sudo -u medtablo -H pm2 startup      # виконайте команду, яку він надрукує
```

Кожен запуск `deploy.sh` (і `--rollback`) тоді робіть так:

```bash
sudo -u medtablo -H env RESTART_CMD="pm2 restart medtablo" STOP_CMD="pm2 stop medtablo" /opt/medtablo/src/deploy/deploy.sh --ref <тег-або-origin/main>
```

> Безпека: `RESTART_CMD` і `STOP_CMD` виконуються як є (розбиваються на слова) від імені користувача розгортання. Вони ніколи не повинні надходити з недовіреного джерела (введення користувача, файл із репозиторію, змінна CI, яку можуть змінити сторонні): задавайте їх лише в оболонці оператора або у файлі, який належить root.

## Що поки не перевірено на сервері

Установка пакетів, SQL створення БД, `deploy.sh` від початку до кінця (`npm ci`, `prisma migrate deploy`, збірка), `systemd`-юніти
в роботі, реальний `pg_dump`/`pg_restore`, налаштування сайту й nginx-фрагмента у FastPanel, Let's Encrypt, перший вхід в адмінку.
Перший прогін робіть у присутності розробника, фіксуйте розбіжності.

Також не перевірено на реальному VPS: чекліст закриття доступу до origin (Origin lock-down: ufw лише для діапазонів Cloudflare,
Authenticated Origin Pulls або секретний заголовок, default server з 444, SSL Full strict) з `deploy/cloudflare.md`, фрагмент nginx
(`nginx -t`) і ефект `InaccessiblePaths` у `medtablo.service`. Без lock-down `CF-Connecting-IP` можна підробити через чужий акаунт
Cloudflare, тож лімітам за IP довіряти не можна: пройдіть чекліст до публічного розгортання.
