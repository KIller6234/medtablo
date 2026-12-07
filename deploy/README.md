# Розгортання МедТабло на VPS Contabo (Ubuntu 22.04 + FastPanel)

> Статус: скрипти написані й перевірені лише локально (`bash -n`, shellcheck, `systemd-analyze verify`, сценарії deploy/відкату
> з підставними npm/prisma/health, логіка бекапу з підставним pg_dump, команда першого адміна на тимчасовій БД).
> На справжньому сервері вони ще НЕ запускалися. Кроки, що залежать від інтерфейсу FastPanel, позначені
> «звірте в панелі»: назви пунктів меню у вашій версії можуть відрізнятися. Знайшли розбіжність: запишіть її.

Схема: браузер -> (Cloudflare, див. `deploy/cloudflare.md`) -> nginx FastPanel (HTTPS, статика табло та адмінки)
-> `/api/` і `/ws` на Node.js `127.0.0.1:3000` -> PostgreSQL 16 на `127.0.0.1:5432`.
Node.js працює під systemd (`deploy/medtablo.service`), сам піднімається після падіння.

Файли: `deploy.sh` (розгортання/оновлення/відкат), `backup.sh`, `restore.sh`, `healthcheck.sh`, `lib.sh` (спільне),
`medtablo.service`, `medtablo-backup.{service,timer}`, `ecosystem.config.cjs` (PM2, альтернатива), `nginx-site.conf`
(фрагмент для сайту у FastPanel), `cloudflare.md` (Cloudflare). Усі команди нижче виконуються на сервері; `sudo` потрібен там, де вказано.

## 0. Що знадобиться

SSH-доступ із правами sudo, доступ до FastPanel, домен `.com`, адреса git-репозиторію проєкту. Ключ Ukraine Alarm
(`UKRAINEALARM_TOKEN`) вносить замовник у `.env` сервера (ніколи не в git). `UKRAINEALARM_API_BASE` у проді лишати порожнім: ключ надсилається лише на `api.ukrainealarm.com`; інший хост дозволено тільки з `UKRAINEALARM_API_BASE_ALLOW_CUSTOM=true`.

Рекомендовано одразу: вхід SSH лише за ключем, `PermitRootLogin no`, `ufw allow 22,80,443/tcp` (і `ufw enable`; це лише до підключення Cloudflare — потім дозволити 80/443 тільки діапазонам Cloudflare за `deploy/cloudflare.md`, розділ 4),
`fail2ban`, `unattended-upgrades`; у FastPanel сильний пароль і 2FA. Порт 3000 і 5432 назовні не відкривати.

Cloudflare: у `.env` задайте `CLOUDFLARE_MODE=true` (лише коли домен справді проксується Cloudflare), налаштування Cloudflare, правила кешу, перевірка
заголовків і закриття джерела від прямого доступу описані в `deploy/cloudflare.md`. Закриття джерела від прямого доступу (файрвол лише для діапазонів Cloudflare І Authenticated Origin Pulls або секретний заголовок, `default_server` з 444) ОБОВ'ЯЗКОВЕ: без нього публічно не відкривайте. Без `CLOUDFLARE_MODE` за Cloudflare ліміти й журнал бачать адресу вузла Cloudflare.
Node.js 20 вийшов із підтримки в квітні 2026: питання про перехід на 22 є в QUESTIONS.md.

## 1. Користувач і каталоги

```bash
sudo adduser --system --group --home /opt/medtablo --shell /usr/sbin/nologin medtablo   # без входу в систему
sudo mkdir -p /etc/medtablo /var/backups/medtablo /opt/medtablo
sudo chown medtablo:medtablo /opt/medtablo
sudo chmod 755 /opt/medtablo            # nginx (користувач сайту) має читати /opt/medtablo/current/www
sudo install -d -o medtablo -g medtablo -m 700 /var/backups/medtablo
```

Команди від імені цього користувача запускаємо як `sudo -u medtablo <команда>` (оболонка йому не потрібна).

## 2. Node.js 20

```bash
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt-get install -y nodejs git curl build-essential   # build-essential: запасний варіант збірки argon2
node -v   # має бути v20.x
```

## 3. PostgreSQL 16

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

Шаблон: `.env.example` у корені репозиторію (там усі змінні без реальних значень). Для продакшену потрібні мінімум:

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
SESSION_SECRET=<node -e "console.log(require('crypto').randomBytes(32).toString('hex'))">
```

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
sudo -u medtablo git clone git@<хост>:<організація>/<репозиторій>.git /opt/medtablo/src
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
printf '%s\n' "$ADMIN_PW" | sudo -u medtablo sh -c 'cd /opt/medtablo/current && read -r SEED_ADMIN_PASSWORD && export SEED_ADMIN_PASSWORD && exec node --env-file=/etc/medtablo/medtablo.env --import tsx apps/server/src/seed-cli.ts'
unset ADMIN_PW; set -o history
```

Очікується `seed: done`. Ця команда перевірена на тимчасовій локальній БД (створився `admin` з роллю `admin`); на сервері не запускалась.
Після входу змініть демо-назви закладу й імпортуйте реальний розклад з Excel, демо-лікарів видаліть. Відоме обмеження:
окремого «чистого» початкового скрипта ще немає (питання в QUESTIONS.md).

## 7. Сайт у FastPanel і SSL

Звірте в панелі (інтерфейс може відрізнятися):

1. DNS: запис A домену на IP сервера (якщо перед сервером Cloudflare: `deploy/cloudflare.md`).
2. Створіть сайт на домені. Тип: звичайний/статичний сайт з власним кореневим каталогом (не PHP).
   Кореневий каталог: `/opt/medtablo/current/www`.
3. SSL: у картці сайту випустіть сертифікат Let's Encrypt, увімкніть редирект HTTP -> HTTPS.
4. У додатковій nginx-конфігурації сайту вставте вміст `deploy/nginx-site.conf` (заголовки безпеки, `/api/` і `/ws`
   на `127.0.0.1:3000`, правила кешу, `client_max_body_size 5m`). Збережіть: панель перевірить конфіг і перезавантажить nginx.
   Якщо панель не приймає директиву, не обходьте її; опишіть помилку.
5. Не відкривайте порт 3000 назовні: Node слухає лише `127.0.0.1`.
6. Заголовок HSTS у фрагменті має `includeSubDomains`: браузери вимагатимуть HTTPS для ВСІХ піддоменів домену на 180 днів.
   Якщо на піддоменах є щось лише на HTTP, приберіть `includeSubDomains` (у `deploy/nginx-site.conf` і в налаштуваннях сервера).

Якщо FastPanel має режим «Reverse proxy на порт» лише для всього сайту, статику з `www/` він не віддасть; тоді потрібен
сайт зі статичним коренем і додатковими `location` (як у фрагменті).

## 8. Запуск і перевірка

```bash
sudo systemctl start medtablo           # якщо deploy.sh вже перезапустив, це не потрібно
systemctl status medtablo --no-pager
journalctl -u medtablo -n 50 --no-pager
/opt/medtablo/current/deploy/healthcheck.sh                                  # напряму до Node
/opt/medtablo/current/deploy/healthcheck.sh https://<домен>/api/health      # через проксі й SSL
curl -sI https://<домен>/ | head -20    # 200, заголовки CSP/HSTS
```

Очікується `OK ...  {"status":"ok",...,"db":"ok"}`. Ендпоінт перевіряє процес і зʼєднання з БД; вік опитування тривог він
поки не перевіряє (модуля тривог на сервері ще немає). Зовнішній моніторинг: безкоштовний UptimeRobot на `https://<домен>/api/health`.

Перевірка «саме піднімається»: `sudo systemctl kill -s SIGKILL medtablo`, за ~3 с `systemctl is-active medtablo` = `active`.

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
Бекапи лежать на тому самому сервері: це не захист від втрати VPS. Налаштуйте копіювання в інше місце (питання в QUESTIONS.md).
У дампі лікарі, облікові записи й хеші паролів: перед виносом із сервера ЗАШИФРУЙТЕ (наприклад `age -r <відкритий-ключ> файл.dump > файл.dump.age`
або `gpg --encrypt`), ключ зберігайте окремо від бекапів.
Як альтернатива таймеру, рядок cron для користувача `medtablo`: `15 3 * * * BACKUP_DIR=/var/backups/medtablo /opt/medtablo/current/deploy/backup.sh daily`.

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

## 10. Оновлення і відкат

```bash
sudo -u medtablo /opt/medtablo/src/deploy/deploy.sh --ref <тег-або-origin/main>
sudo -u medtablo /opt/medtablo/current/deploy/deploy.sh --rollback    # назад на попередній реліз (лише код)
```

Відкат НЕ скасовує міграції БД. Якщо оновлення зіпсувало дані, відновіть із `medtablo-predeploy-*.dump` (розділ 9).
Невдале розгортання саме повертає попередній реліз і не псує `--rollback`; повторний `--rollback` повертає назад.
Так само обробляється збій самої команди перезапуску. Якщо невдало вперше (попереднього релізу немає), скрипт прибирає `current` і ЗУПИНЯЄ сервіс (`STOP_CMD`), а в журналі пише про це; якщо зупинити не вдалося, він просить зупинити вручну: `sudo systemctl stop medtablo`.
Старі релізи (5 останніх) лежать у `/opt/medtablo/releases`.

## Аварійне вимкнення Service Worker (kill switch)

Табло ставить `sw.js` (кеш оболонки для старту без інтернету, ADR 0012). Якщо новий воркер зламав екрани, не чекаючи виправлення:

```bash
cd /var/www/medtablo/apps/player/dist    # каталог, який віддає nginx для табло (у вас шлях може бути іншим)
mkdir -p /var/backups/medtablo && cp sw.js /var/backups/medtablo/sw.js.orig   # копія ПОЗА каталогом сайту: файли в webroot публічні
cp sw-kill.js sw.js
```

`sw.js` віддається з `no-cache`, плеєр перевіряє його щогодини, при появі мережі й при показі сторінки: кожне табло встановить kill-версію,
видалить кеші `medtablo-shell-*`, зніме реєстрацію й перезавантажить сторінку вже без воркера (до 1 години). Потім розгорніть виправлений реліз
звичайним порядком (`npm run build`): `sw.js` знову стане робочим, і табло зареєструють його заново. Перевірка: `curl -s $D/sw.js | grep -c '"kill":true'` дає 1. Kill-версія перезавантажує лише ті сторінки, які ще були під старим воркером, тож якщо `sw.js` довго лишається kill-версією, табло не перезавантажуються в циклі (кожне зареєструє kill-воркер, той знімає себе і нічого не чіпає).

## 11. PM2 замість systemd (лише якщо потрібно)

`sudo npm i -g pm2`, потім від `medtablo`: `pm2 start /opt/medtablo/current/deploy/ecosystem.config.cjs && pm2 save`, `pm2 startup`
(виконайте команду, яку він надрукує). Тоді в `deploy.sh` задайте `RESTART_CMD="pm2 restart medtablo"` і `STOP_CMD="pm2 stop medtablo"`, а `medtablo.service` не вмикайте.

> Безпека: `RESTART_CMD` і `STOP_CMD` виконуються як є (розбиваються на слова) від імені користувача розгортання. Вони ніколи не повинні надходити з недовіреного джерела (введення користувача, файл із репозиторію, змінна CI, яку можуть змінити сторонні): задавайте їх лише в оболонці оператора або у файлі, який належить root.

## Що поки не перевірено на сервері

Установка пакетів, SQL створення БД, `deploy.sh` від початку до кінця (`npm ci`, `prisma migrate deploy`, збірка), `systemd`-юніти
в роботі, реальний `pg_dump`/`pg_restore`, налаштування сайту й nginx-фрагмента у FastPanel, Let's Encrypt, перший вхід в адмінку.
Перший прогін робіть у присутності розробника, фіксуйте розбіжності.
