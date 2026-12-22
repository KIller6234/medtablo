# Оновлення працюючого продакшну до версії з платформою (суперадмінкою)

Для `display.itbells.app`, який **уже працює** на версії `v0.5` (з `main`, 2026-12-08). Це не перше розгортання (його
описує `docs/DEPLOY_DISPLAY.md`), а оновлення живого сервера: табло показують розклад, у базі є дані закладу.

> **Стан документа (2026-12-11):** інструкція підготовлена, **на сервері нічого не виконувалось і нічого не викочувано**.
> Що перевірено локально: усі нові міграції застосовано до тимчасової бази (PostgreSQL 16.16, Prisma 7.10.1) поверх
> даних у стані `v0.5`, схема збігається з міграціями (`prisma migrate diff` порожній), `argon2` і `sharp` працюють на
> Node 22.23. Усе, що торкається самого сервера (Node 22 з NodeSource, FastPanel, nginx, Cloudflare, systemd), **не
> перевірялось**: позначено «не перевірено».
>
> **Друга редакція (2026-12-11, відповіді замовника):** окремого піддомену `super.<домен>` НЕ буде. Суперадмінка на `display.itbells.app/admin/`, кабінет закладу переїжджає на `display.itbells.app/organization/` (ADR 0027; див. розділ «Переїзд кабінету з /admin/ на /organization/»). Шляхи ці працюють лише після задач R1.4a–c (`docs/PLAN.md`): без них оновлення за цим документом не виконувати. Пошта: ukraine.com.ua, дані надасть замовник. IP-allowlist не вмикаємо.

Правила ті самі, що в `docs/DEPLOY_DISPLAY.md`:

- Усе виконуєте ви, під `root`, по одному блоку за раз. Результат не такий, як «Очікується»: зупиніться й не йдіть далі.
- Вміст `/etc/medtablo/medtablo.env`, приватні ключі й паролі нікому не надсилайте. Команди нижче секретів не виводять.
- **Не оновлюйте, не перезапускайте й не відкочуйте під час повітряної тривоги.**
- **`npm run db:seed` (`seed-cli`) НІКОЛИ не запускайте на продакшні.** Сід створює демо-заклад, демо-лікарів і пароль адміна; на живій базі це псує дані. Перший адмін і демо-дані при першому розгортанні (`DEPLOY_DISPLAY.md`, крок 7) були одноразовими. Нові заклади створює суперадмінка, наявний заклад переводить у модель платформи крок 9, пароль скидає `reset-password`.
- Дату й вікно оновлення погоджує власник (вечір або вихідний; `docs/QUESTIONS.md`, п. 1). Оновлення погоджене, дати ще немає.
- Табло під час перезапуску показують останній стан із кешу (до 24 год), тому коротка зупинка сервера (секунди) для людей
  непомітна. Стан тривоги тепер зберігається в БД (R2.2, ADR 0039, таблиця `AlertState`): після перезапуску сервер до першого опитування показує останню відому тривогу (якщо її підтверджено не раніше 30 хв до старту) і не довше 30 хв без підтвердження; тривога, що скінчилась під час зупинки, закінчується першим опитуванням із «ВІДБІЙ». Тривога, що **почалась** під час зупинки, з'явиться на табло лише після першого успішного опитування (кілька секунд, після 429 довше). Усе одно не оновлюйте під час тривоги.

## Що змінюється для закладу

- **Табло й адмінка працюють як раніше.** Заклад без запису про «доступ» (Entitlement) нічого не втрачає: за ADR 0021 стан
  `none` означає «як було» (кабінет повний, тривоги й черга працюють). Перевірено за кодом (`access-mode.ts`,
  `entitlements/check.ts`, `enforce.ts`); тести цих правил існують (`access-mode.test.ts`, `check.test.ts`), я їх не запускав; на сервері не перевірялось.
- **Нова роль «Власник».** Після оновлення логотип закладу й брендування сторінки входу може змінювати лише користувач із
  роллю «Власник» (раніше логотип міняв адміністратор). У пілота власника поки немає: до призначення адміністратор не
  зможе змінити логотип. Це крок 10 нижче.
- **Кабінет закладу змінює адресу:** було `display.itbells.app/admin/`, стає `display.itbells.app/organization/login`. Закладки, збережені посилання і раніше надіслані листи зі старою адресою перестануть працювати; усі користувачі входять один раз знову. Докладно: розділ «Переїзд кабінету…» нижче. Табло на це не впливають.
- Табло раз на добу в 03:00–05:00 саме перезавантажує сторінку (нічне оновлення, увімкнене за замовчуванням, не під час тривоги): розділ «Нічне оновлення табло».
- Нове: суперадмінка (`https://display.itbells.app/admin/`), оновлення застосунку Android «по повітрю» (APK), моніторинг із сповіщеннями в
  Telegram (за бажанням), запрошення користувачів і скидання пароля листом (потрібен SMTP, поки немає: листи не надсилаються).
- Node.js 20 → 22 LTS (рішення власника, прийнято; див. крок 1).

## Що має бути зроблено розробкою ДО початку (блокери)

Без цього оновлення або не вдасться, або вийде неповним. Це робить розробник, не оператор сервера.

| № | Що | Чому |
|---|---|---|
| Б1 | **Лишилось:** злити гілку `superadmin-mvp` у `main` і поставити тег релізу (далі `<РЕВІЗІЯ>`, наприклад `v0.6`); виконує `git-committer`. Міграція `20261209140000_apk_release` уже закомічена в гілці `superadmin-mvp`; перед тегом переконайтеся, що всі міграції з кроку 5 є в коміті, який отримає тег (`git ls-tree --name-only <РЕВІЗІЯ>:apps/server/prisma/migrations/`) | `deploy.sh` будує реліз із `git archive` коміту: усе, чого немає в коміті з тегом, на сервер не потрапить; до злиття в `main` реліз зі сервера отримати неможливо (прод-клон стежить за `main`) |
| Б2 | **Закрито (R1.10 + R1.4c):** `deploy.sh` збирає й копіює обидві збірки: `apps/superadmin/dist` у `www/admin/`, `apps/admin/dist` (збірка з `ADMIN_BASE=/organization/`) у `www/organization/`, табло в корінь `www/`; перевіряє `index.html` усіх трьох і що ассети посилаються на свій базовий шлях. Фрагмент `deploy/nginx-site.conf` має окремі `location /admin/` і `/organization/`. Не перевірено на сервері | Без цього `/admin/` і `/organization/` нічого не покажуть; перевірка після розгортання: розділ «Крок 7» |
| Б3 | **Закрито (R1.10):** `deploy/medtablo.service` містить `ReadWritePaths=/var/lib/medtablo/apk`; після оновлення юніта drop-in кроку 3 не потрібен. Раніше: у `deploy/medtablo.service` не було `ReadWritePaths` для каталогу APK, а там `ProtectSystem=strict` (файлова система лише для читання). Без дозволу завантаження APK завершиться помилкою запису. Додати `ReadWritePaths=/var/lib/medtablo/apk` в юніт; доти діє тимчасовий drop-in із кроку 3 | Виявлено читанням `medtablo.service` і `apps/server/src/apk/store.ts` (запис через `createWriteStream`, `rename`); на сервері не перевірялось |
| Б4 | **Закрито (R1.10):** зона оголошена у новому `deploy/nginx-zones.conf` (контекст `http`), який ставиться в `/etc/nginx/conf.d/medtablo-zones.conf` (крок 4, п. 1); `nginx-site.conf` самої зони не містить (директива в `server{}` заборонена). Раніше: оновлений `nginx-site.conf` посилався на зону `apk_upload`, якої в поточному nginx сервера немає: `nginx -t` впаде, доки зону не оголошено в блоці `http` (крок 4) | Зона має бути оголошена один раз; фрагмент сам її не створює |
| Б5 | Код шляхів `SUPERADMIN_BASE_PATH`/`CABINET_BASE_PATH`, окремих cookie й збірок під `/admin/` та `/organization/` (R1.4a–c) | Без нього розділи про переїзд кабінету нижче не виконати. Також потрібна нова версія релізу, зібрана на Node 22 (R1.12) |

## 0. Передумови й чекліст перед початком

Позначайте виконане. Пункт не виконано: не починайте.

**Перший крок: попередня перевірка сервера.** Запустіть `deploy/preflight.sh` (лише читання: нічого не змінює й не друкує секретів): `sudo bash /opt/medtablo/src/deploy/preflight.sh 2>&1 | tee /root/preflight-$(date +%F).txt`. Він за один прохід перевіряє ОС, диск, пам'ять, Node, PostgreSQL, службу, nginx, імена змінних у `medtablo.env`, бекапи й офсайт, файрвол, порти й для кожного `WARN`/`FAIL` у блоці «Що зробити» вказує крок цього документа. Усі `FAIL` виправте до початку; вивід можна надіслати розробнику (значень секретів у ньому немає). Докладно, прапорці `--online`, `--check-dump`, `--try-native`, `--db-url-env`: `deploy/README.md`, розділ «Попередня перевірка сервера». На справжньому сервері скрипт ще не запускали; команди нижче лишаються для ручної перевірки.

- [ ] Погоджено вікно обслуговування (рекомендовано: будній день зранку або ввечері, не під час прийому; 30–60 хв із запасом). Заклад знає, що табло можуть кілька секунд показувати кешований стан.
- [ ] Немає активної повітряної тривоги (адмінка → «Тривоги», стан без активної тривоги); попередньо переконайтеся, що наступну годину не очікується.
- [ ] Є SSH-доступ із `sudo`, доступ до FastPanel і до Cloudflare (зона `itbells.app`) або людина, яка може внести там зміни.
- [ ] Є готовий реліз: тег `<РЕВІЗІЯ>` у `main` на GitHub (див. блокер Б1). Прод-клон `/opt/medtablo/src` стежить за `main` через deploy key лише для читання.
- [ ] Збережено поза сервером копію `/etc/medtablo/medtablo.env` (менеджер паролів) — зокрема значення `QUEUE_KEY_SECRET`.
- [ ] Вільне місце, пам'ять, процесор, версії:

```bash
cd /
df -h / /var/backups /opt
free -h
grep -m1 -o sse4_2 /proc/cpuinfo || echo "НЕМАЄ SSE4.2: sharp не запуститься, зупиніться"
node -v; psql --version; lsb_release -ds
sudo -u postgres psql -d medtablo -Atc 'select migration_name from _prisma_migrations order by migration_name desc limit 3'
sudo -u postgres psql -d medtablo -Atc 'select count(*) from _prisma_migrations where finished_at is not null'
ss -tlnp | grep -E ':(3000|5432)\s'
systemctl is-active medtablo postgresql nginx
```

Очікується:

| Що | Результат |
|---|---|
| `df -h` | вільно не менше 2 ГБ на `/` (кожен реліз із `node_modules` важить сотні МБ; збираються 4 застосунки) |
| `free -h` | вільної пам'яті не менше 1,5 ГБ (збірка Vite). Мало: надішліть вивід, обговоримо swap |
| SSE4.2 | рядок `sse4_2` (потрібен бібліотеці обробки зображень `sharp`, яка з'явилась після `v0.5`) |
| `node -v` | `v20.x` (зараз), після кроку 1 `v22.x` |
| міграції | першим рядком `20261206130000_alerts_provider_ukrainealarm`, кількість `9`. Інакше продакшн не такий, як припущено в цьому документі: зупиніться, перелік міграцій нижче треба перевірити заново |
| `ss` | 3000 слухає лише `127.0.0.1`, 5432 лише `127.0.0.1` (PostgreSQL не відкритий назовні) |
| `is-active` | три рядки `active` |

> Припущення: на продакшні після `v0.5` (2026-12-08) нічого не розгортали. Підтвердження — перший рядок виводу про міграції.

## 1. Бекап перед оновленням

Мета: мати копію, яку точно можна відновити, і копію поза сервером.

### 1.1 Дамп бази з перевіркою

```bash
cd /
sudo -u medtablo /opt/medtablo/current/deploy/backup.sh predeploy
ls -lt /var/backups/medtablo | head -5
```

Скрипт робить `pg_dump` у форматі custom, перевіряє розмір і те, що `pg_restore --list` читає дамп, і пише `.sha256`.
Очікується `готово: <N> байт, контрольна сума записана`. Далі зробіть із цього файлу окрему копію, яку ротація
(лишаються 5 останніх `predeploy`) не видалить, і перевірте суму:

```bash
(
set -euo pipefail
cd /var/backups/medtablo
F=$(ls -t medtablo-predeploy-*.dump | head -1)
KEEP=/var/backups/medtablo/keep-before-platform
sudo -u medtablo install -d -m 700 "$KEEP"
sudo -u medtablo cp -p "$F" "$F.sha256" "$KEEP"/
( cd "$KEEP" && sudo -u medtablo sha256sum -c "$F.sha256" )
sudo -u medtablo pg_restore --list "$KEEP/$F" | head -5
echo "копія: $KEEP/$F"
)
```

Очікується `<файл>: OK`. Це **дамп у стані `v0.5`** (до міграцій платформи): відновлювати його треба за процедурою «нова база і
підміна» (див. розділ «План відкату», п. Б).

### 1.2 Пробне відновлення в окрему базу (рекомендовано, один раз)

Підтверджує, що саме цей дамп відновлюється. Робочу базу не чіпає:

```bash
(
set -euo pipefail
cd /
F=$(ls -t /var/backups/medtablo/medtablo-predeploy-*.dump | head -1)
sudo -u postgres psql -q -v ON_ERROR_STOP=1 -c 'CREATE DATABASE medtablo_restore_test OWNER medtablo'
sudo -u medtablo /opt/medtablo/current/deploy/restore.sh "$F" --target-db medtablo_restore_test --yes
sudo -u postgres psql -d medtablo_restore_test -Atc 'select count(*) from "Doctor"'
sudo -u postgres psql -d medtablo -Atc 'select count(*) from "Doctor"'
sudo -u postgres psql -q -c 'DROP DATABASE medtablo_restore_test'
)
```

Очікується: `застосованих міграцій = 9`, два однакові числа лікарів.

### 1.3 Файли, що не входять у дамп

- **Каталог APK (`APK_STORAGE_DIR`).** На поточному проді його **ще немає** (функція оновлення Android не вмикалась), копіювати
  нічого. Він створюється на кроці 3. Після того як там з'являться файли, `backup.sh` нової версії щоразу кладе поруч із дампом архів
  `apk-<вид>-<час>.tar` (+ `.sha256`). `restore.sh` каталог APK **не відновлює**: розпакуйте вручну
  (`sudo -u medtablo tar --extract --file=<apk-...tar> --directory=/var/lib/medtablo/apk`).
- **Файл змінних і поточний реліз:**

```bash
(
set -euo pipefail
cd /
KEEP=/var/backups/medtablo/keep-before-platform
install -d -m 700 -o medtablo -g medtablo "$KEEP"
install -m 600 -o medtablo -g medtablo /etc/medtablo/medtablo.env "$KEEP/medtablo.env.bak"
cur=$(readlink -f /opt/medtablo/current)
echo "поточний реліз: $cur"
printf '%s\n' "$cur" > "$KEEP/current-release.txt"
cp -p /etc/systemd/system/medtablo*.service /etc/systemd/system/medtablo-backup.timer "$KEEP"/
# nginx on the FastPanel server: our fragment and the site's .includes file (PROD_SURVEY_2026-12-17.md)
cp -p /etc/nginx/medtablo-prod.conf "$KEEP/medtablo-prod.conf.bak"
cp -p /etc/nginx/fastpanel2-sites/*/display.itbells.app.includes "$KEEP/display.itbells.app.includes.bak"
( cd "$KEEP" && sha256sum medtablo.env.bak medtablo-prod.conf.bak display.itbells.app.includes.bak > configs.sha256 && sha256sum -c configs.sha256 )
ls -l "$KEEP"
)
```

Сам каталог релізу не копіюйте: `deploy.sh` лишає 5 останніх релізів, а відкат — це перемикання symlink `current` (розділ відкату).
`medtablo.env.bak` містить секрети: він лежить у каталозі 700 для користувача `medtablo`; поза сервер його виносьте лише
зашифрованим (`age`/`gpg`), ніколи не в чат.

### 1.4 Копія поза сервер

Локальні копії не захищають від втрати VPS (сховище: Hetzner Storage Box, облікових даних ще немає: `docs/QUESTIONS.md`, п. 3). Мінімум перед
оновленням: скопіюйте на свій комп'ютер файл дампу з `keep-before-platform` **зашифрованим**:

```bash
# на сервері: шифрування відкритим ключем age (ключ age зберігайте окремо від копій)
F=$(ls -t /var/backups/medtablo/keep-before-platform/medtablo-predeploy-*.dump | head -1)
age -r <ВАШ_ВІДКРИТИЙ_КЛЮЧ_AGE> -o /root/medtablo-before-platform.dump.age "$F"
sha256sum /root/medtablo-before-platform.dump.age
# далі скопіюйте /root/medtablo-before-platform.dump.age на свій комп'ютер звичним способом (scp/sftp),
# звірте sha256sum там і видаліть файл із /root
```

(Якщо `age` не встановлено: `apt-get install -y age`; можна `gpg --encrypt`.) Не копіюйте `medtablo.env.bak` у незашифрованому вигляді.

Постійна щоденна копія на Hetzner Storage Box: `deploy/offsite-backup.sh` (R1.11), налаштування й перевірка в `deploy/README.md`, розділ
«Офсайт-бекап». Скрипт ще не запускався на сервері й з реальним Storage Box; до оновлення платформи вистачить ручної копії вище.

## 2. Порядок оновлення

Порядок підібрано так, щоб сервіс перезапускався **один раз** (на кроці 6). Кроки 1–5 нічого не зупиняють (кроки 8–10 виконуються вже після перезапуску) (крок 1 може один раз
перезапустити сервіс на старій версії). Отримання релізу, міграції БД і перезапуск виконує одна команда `deploy.sh` у кроці 6; усе, що потрібне новій версії до запуску (змінні, каталог APK, nginx), готується перед нею.

### Крок 1. Node.js 22 LTS

Навіщо: Node 20 вийшов із підтримки в квітні 2026 (рішення власника: перехід на 22). **Що очікувати:** `apt` замінить `nodejs`
20 на 22 у `/usr/bin/node`; працюючий процес (завантажений у пам'ять) не чіпається, доки сервіс не перезапуститься. Ubuntu 24.04
може сама перезапустити служби через `needrestart` (тоді `medtablo` перезапуститься вже на Node 22): це нормально, але ще одна
причина робити крок у вікні обслуговування.

```bash
cd /
node -v
curl -fsSL https://deb.nodesource.com/setup_22.x -o /root/nodesource_setup22.sh && bash /root/nodesource_setup22.sh
apt-get install -y nodejs build-essential python3
node -v    # має бути v22.x
```

`build-essential` і `python3` лишаються обов'язковими: `argon2` збирається з коду (на Node 20.20 готовий бінарник падав із
Segmentation fault; чи падає він на Node 22, на сервері не перевірялось: `deploy.sh` збирає з коду в будь-якому разі).

**Перевірте, що СТАРИЙ реліз працює на Node 22 (це ваша точка відкату):**

```bash
systemctl restart medtablo
/opt/medtablo/current/deploy/healthcheck.sh --retries 15
journalctl -u medtablo -n 30 --no-pager
```

Очікується `OK (...)`, в журналі немає `Error`/`Segmentation`. Потім відкрийте кабінет (на СТАРОМУ релізі це ще `https://display.itbells.app/admin/`), увійдіть
(це використовує `argon2` зі старого релізу під Node 22), перегляньте розклад. Якщо вхід падає або сервіс не стартує:
поверніть Node 20 (розділ відкату, п. Г) і зупиніться: оновлення Node 22 не готове, питання розробнику.

**Порядок для Node 22 (не міняти):** (1) бекап, розділ 1; (2) Node 22 на сервері й перевірка, що СТАРИЙ реліз на ньому працює (цей крок); (3) змінні (крок 2); (4) реліз збирається `deploy.sh` ВЖЕ на Node 22 (нативні модулі `argon2`/`sharp` збираються під ту версію Node, на якій збірка; не збирайте реліз до заміни Node і не міняйте Node після збірки); (5) перезапуск. Відкат на Node 20 і чому реліз тоді треба збирати заново: розділ 4, п. Г.

**Що перевіряє розробка локально (виконано):** на Node 22.23.2 `argon2@0.45.2` рахує й перевіряє хеш argon2id, `sharp@0.35.x`
обробляє зображення, Prisma 7.10.1 застосовує міграції. Повний `npm run check` на Node 22 у цій перевірці **не запускався**. Що
треба змінити в репозиторії (опис, код не змінювався; робить розробка):

| Файл | Що змінити |
|---|---|
| `package.json` → `engines.node` | **Зроблено (R1.12):** `>=22` |
| `deploy/deploy.sh` (рядки 81–82) | **Зроблено (R1.12):** перевірка `-ge 22` і повідомлення про Node.js 22 |
| `deploy/README.md` розділ 2, `docs/DEPLOY_DISPLAY.md` крок 3 | **Зроблено (R1.12):** `setup_22.x`, `v22.x` |
| `docs/ADMIN_GUIDE.md` (таблиця «Що ще не зроблено»), `docs/SECURITY.md` (юніт «safe for Node 20») | оновити стан; захист юніта (`SystemCallFilter` тощо) перевірити на Node 22 через `systemd-analyze security` і запуск без помилок |
| `CLAUDE.md` («Server: Node.js 20 LTS»), `START.md`, `.claude/skills/devops/SKILL.md` | `START.md` **зроблено (R1.12)**; `CLAUDE.md` і `.claude/skills/devops/SKILL.md` лишаються тімліду (поза списком файлів devops) |
| CI | каталогу `.github/workflows/` у репозиторії **немає** (CI не створено): оновлювати нічого; при створенні використати `node-version: 22` |
| `@types/node` | уже `^22.20.7`: змін не треба |

### Крок 2. Нові змінні `/etc/medtablo/medtablo.env`

Навіщо: сервер читає їх лише при старті; без них суперадмінка вимкнена (табло й адмінка працюють). Сервер у продакшні **не стартує**
з некоректними значеннями (див. колонку «Якщо не так»); тоді `deploy.sh` сам повертає старий реліз (старий код про нові змінні не знає і нічого не ламає).

Секрет генеруйте на сервері й дописуйте у файл, не виводячи на екран (блок нижче нічого не друкує і не перезаписує наявного):

```bash
(
set -euo pipefail
f=/etc/medtablo/medtablo.env
if grep -q '^PLATFORM_KEY_SECRET=' "$f"; then echo "PLATFORM_KEY_SECRET уже є: нічого не змінюю"; exit 0; fi
printf '\nPLATFORM_KEY_SECRET=%s\n' "$(openssl rand -hex 32)" >> "$f"
echo "PLATFORM_KEY_SECRET дописано"
)
sudoedit /etc/medtablo/medtablo.env
```

У редакторі додайте рядки (піддомену немає: усе на `display.itbells.app`, ADR 0027):

```
PLATFORM_ORIGINS=https://display.itbells.app
CABINET_ORIGIN=https://display.itbells.app
SUPERADMIN_BASE_PATH=/admin
CABINET_BASE_PATH=/organization
APK_STORAGE_DIR=/var/lib/medtablo/apk
```

Перевірте, що значення `CLOUDFLARE_MODE` саме `true` (домен за Cloudflare) (очікується, що `PUBLIC_URL`, `PLATFORM_ORIGINS` і `CABINET_ORIGIN` тепер ОДНАКОВІ; стара перевірка «не збігається» скасована задачею R1.4a: на релізі без R1.4a сервер із такими значеннями не стартує):

```bash
grep -c '^CLOUDFLARE_MODE=true' /etc/medtablo/medtablo.env      # очікується 1
grep -E '^(PUBLIC_URL|PLATFORM_ORIGINS|CABINET_ORIGIN|SUPERADMIN_BASE_PATH|CABINET_BASE_PATH|APK_STORAGE_DIR)=' /etc/medtablo/medtablo.env   # тут немає секретів
```

**Повна таблиця нових змінних** (порівняно з `v0.5`; джерело: `.env.example`, `apps/server/src/config.ts`):

| Змінна | Призначення | Обов'язкова? | Приклад (не реальне значення) | Як отримати | Якщо не задано / задано невірно |
|---|---|---|---|---|---|
| `PLATFORM_KEY_SECRET` | Шифрує секрети одноразових кодів (TOTP) персоналу платформи | Так, для суперадмінки | `<64 hex-символи>` | `openssl rand -hex 32`, **окреме** значення (не копіювати `SESSION_SECRET`/`QUEUE_KEY_SECRET`) | Не задано: маршрутів `/api/platform/*` немає (у журналі `platform routes are off`), табло й адмінка працюють. Менше 32 символів або `<...>`: сервер не стартує. **Не змінювати** після першого входу: усім суперадмінам доведеться робити `reset` TOTP. Зробіть копію в менеджері паролів |
| `PLATFORM_SECRETS_KEY` | Головний ключ шифрування секретів розділу «Налаштування» суперадмінки (пароль пошти, ключ оплати, ключ Ukraine Alarm, токен Telegram) | Ні для старту; **так, щоб зберігати секрети в суперадмінці** | `<base64 від 32 байтів>` | `openssl rand -base64 32` (не друкувати в чат; дописати у файл так само, як `PLATFORM_KEY_SECRET` вище: `printf '\nPLATFORM_SECRETS_KEY=%s\n' "$(openssl rand -base64 32)" >> /etc/medtablo/medtablo.env`) | Не задано: сервер стартує, але секрети зберегти не можна (сторінка й API кажуть чому). Невірний формат: сервер не стартує (значення в повідомленні не друкується). **Копія окремо від бекапів бази** (менеджер паролів): без ключа збережені секрети не прочитати, їх доведеться ввести наново. Заміна: нижче |
| `PLATFORM_SECRETS_KEY_PREVIOUS` | Старий ключ лише на час заміни | Ні | `<base64 від 32 байтів>` | Попереднє значення `PLATFORM_SECRETS_KEY` | Лише відкриває старі значення; див. заміну нижче |
| `PLATFORM_ORIGINS` | Адреса(и) інтерфейсу суперадмінки (перевірка `Origin`), через кому | Так, для суперадмінки | `https://display.itbells.app` | Та сама адреса, що `PUBLIC_URL` (без піддомену) | Не задано: суперадмінка вимкнена. Не «чистий» origin (шлях, `*`): **сервер не стартує**. Збіг із `PUBLIC_URL` тепер допустимий (R1.4a) |
| `CABINET_ORIGIN` | Адреса кабінету для посилання «Увійти як клієнт» | Фактично так | `https://display.itbells.app` | Збігається з `PUBLIC_URL` | Не задано: посилання відносне. Не `https`: сервер не стартує |
| `SUPERADMIN_BASE_PATH` | Шлях суперадмінки в браузері | Ні (типово `/admin`) | `/admin` | — | Збіг або вкладеність із `CABINET_BASE_PATH`, `/api`, `/ws`, `/assets`: сервер не стартує. Змінювати лише разом із збіркою й nginx |
| `CABINET_BASE_PATH` | Шлях кабінету закладу | Ні (типово `/organization`) | `/organization` | — | те саме; збірка кабінету робиться під цим шляхом |
| `PLATFORM_SETUP_URL` | Адреса сторінки першого налаштування в одноразовому посиланні | Ні | `https://display.itbells.app/admin/setup` | Не потрібна: типово `PLATFORM_ORIGINS` + `SUPERADMIN_BASE_PATH` + `/setup` | Не https (окрім localhost) або поза `PLATFORM_ORIGINS`: команда `create-superadmin` відмовить |
| `PLATFORM_IP_ALLOWLIST` | Перелік IP/мереж, з яких дозволено `/api/platform/*` | **Не використовуємо** (рішення власника: лише пароль і TOTP; порожньо = вимкнено) | `203.0.113.0/24,198.51.100.7` | Не потрібна | Помилка запису: сервер не стартує. З `CLOUDFLARE_MODE=false` у проді перевіряється адреса Cloudflare, а не клієнта. **Не вмикайте в день оновлення**, доки не перевірили вхід: можна відрізати себе (виправлення: змінна у файлі й `systemctl restart medtablo`) |
| `PLATFORM_SUPPORT_EMAIL`, `PLATFORM_SUPPORT_PHONE` | Контакт підтримки, який бачить клієнт із закритим доступом (табло й кабінет) | Не обов'язково; порожньо або без рядка = текст «адміністратор платформи» | `help@example.org`, `+380 44 123 45 67` | Не потрібна | Некоректний формат: сервер не стартує; порожнє значення (`PLATFORM_SUPPORT_EMAIL=`) не помилка |
| `TELEGRAM_BOT_TOKEN` | Токен бота для сповіщень про збої | Ні | `<число>:<35 символів>` | @BotFather, `/newbot` (необов'язково; рішення власника в `QUESTIONS.md`, «Вирішено»); **секрет**: лише у цьому файлі | Є лише одна з двох змінних: сповіщення вимкнені, одне попередження в журналі. Хибний формат: сервер не стартує (значення не показується) |
| `TELEGRAM_CHAT_ID` | Номер групи (від'ємне) або `@канал` | Ні (разом із токеном) | `-100…` | З `getUpdates` бота (запит із вашого комп'ютера) | див. вище |
| `NOTIFY_DEDUP_MIN` | Хвилин між однаковими сповіщеннями (1–1440) | Ні | `60` | — | Типово 60; поза діапазоном: сервер не стартує |
| `BACKUP_DIR` | Каталог бекапів для моніторингу (там `backup.sh` пише маркер `.last-success`) | Ні | `/var/backups/medtablo` | Той самий, що в `backup.sh` | Порожньо: стан бекапу «unknown», без сповіщень |
| `MONITOR_BACKUP_MAX_AGE_HOURS` | Через скільки годин без успішного щоденного бекапу слати тривогу (1–720) | Ні | `26` | — | Поза діапазоном: сервер не стартує |
| `MONITOR_DISK_MIN_PERCENT` / `MONITOR_DISK_MIN_GB` | Поріг вільного місця: тривога, якщо менше за відсоток (1–90) АБО за ГБ | Ні | `15` / `5` | — | Поза діапазоном: сервер не стартує |
| `MONITOR_DISK_PATH` | Додатковий каталог, диск якого перевіряється (диск з базою) | Ні | `/var/lib/postgresql` | — | Порожньо: перевіряються лише `APK_STORAGE_DIR` і `BACKUP_DIR` |
| `SMTP_HOST`, `SMTP_FROM` (+ `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`) | Пошта: запрошення, скидання пароля, підтвердження пошти, строк доступу | Ні (потрібні обидві `HOST` і `FROM`) | `mail.adm.tools`, `465`, `display@itbells.app` | Хостинг ukraine.com.ua (`QUESTIONS.md`, п. 4); пароль лише в env; SPF/DKIM/DMARC: розділ «Пошта» нижче | Без них листи не надсилаються (у відповіді «не надіслано»); посилання передавайте іншим способом. Перевірка: `send-test-mail` (`ADMIN_GUIDE.md`) |
| `APK_STORAGE_DIR` | Каталог завантажених APK (поза web root) | Ні | `/var/lib/medtablo/apk` | Створюється на кроці 3 | Порожньо: функція OTA-оновлення Android **вимкнена** у проді (маршрути завантаження й видачі APK не працюють) |
| `PLATFORM_USER_PASSWORD` | Пароль для CLI-інструментів без терміналу | Ні | — | — | **Не задавайте**: пароль не тримають у файлі змінних |
| `VITE_SWITCHER` | Збірка адмінки: перемикач продукт/філія | Ні | — | — | Не задана: у продакшн-збірці перемикач прихований (так і треба до рішень власника: права на філії КК-6, блокування в перемикачі, унікальність номера поверху R2.3b). Сам перемикач уже фільтрує поверхи, лікарів і імпорт за філією (R2.3, ADR 0030). Це змінна збірки, не сервера: в `medtablo.env` її не додавати |

**`PLATFORM_SECRETS_KEY`: створення й заміна (ADR 0048).** Створення: один раз, значення не виводити й не вставляти в чат. Заміна ключа: (1) у файлі змінних `PLATFORM_SECRETS_KEY_PREVIOUS=<старий>`, `PLATFORM_SECRETS_KEY=<новий>`; (2) `systemctl restart medtablo`; (3) `platform-secrets-cli` (`docs/CLI.md`, «platform:rotate-secrets»), очікувати код `0`; (4) прибрати `PLATFORM_SECRETS_KEY_PREVIOUS`, перезапустити. Просто підмінити значення без цих кроків не можна: збережені секрети стануть «не читаються». Відкриті налаштування (реквізити) від ключа не залежать. Нова база на новому сервері з дампу: перенесіть і ключ, інакше введіть секрети наново.


Зауваження про «`APK_MAX_BYTES`»: це **не змінна середовища**, а константа в коді (90 МіБ, `apps/server/src/apk/store.ts`); задавати її
у файлі змінних не потрібно і не вийде.

Незмінні змінні (`DATABASE_URL`, `PUBLIC_URL`, `SESSION_SECRET`, `QUEUE_KEY_SECRET`, `UKRAINEALARM_TOKEN`, `CLOUDFLARE_MODE`,
`CORS_ORIGINS`) лишаються. Нове в перевірках: `CORS_ORIGINS` із `*` тепер відхиляється (у вас порожній: нічого не змінюється).

### Крок 3. Каталог APK і юніт systemd

Навіщо: `ProtectSystem=strict` робить файлову систему лише читаною; каталог APK треба створити **до** перезапуску й дозволити запис.

**Спершу створіть каталог (`install -d`), і лише потім замінюйте `medtablo.service` або додавайте drop-in.** Нові юніт чи drop-in з `ReadWritePaths` для неіснуючого каталогу не дадуть сервісу стартувати (помилка `226/NAMESPACE`). Не замінюйте `ReadWritePaths` на `-` (це послабить перевірку).

```bash
(
set -euo pipefail
install -d -m 755 /var/lib/medtablo
install -d -o medtablo -g medtablo -m 750 /var/lib/medtablo/apk
mkdir -p /etc/systemd/system/medtablo.service.d
cat > /etc/systemd/system/medtablo.service.d/apk.conf <<'EOF'
[Service]
ReadWritePaths=/var/lib/medtablo/apk
EOF
systemctl daemon-reload
systemctl cat medtablo | grep -n ReadWritePaths
ls -ld /var/lib/medtablo/apk
)
```

Очікується рядок `ReadWritePaths=/var/lib/medtablo/apk` і права `drwxr-x--- medtablo medtablo`. Каталог має існувати **до** старту,
інакше systemd не запустить сервіс (помилка простору імен). Drop-in можна прибрати, коли новий `medtablo.service` (з `ReadWritePaths`, блокер Б3 закрито) встановлено в `/etc/systemd/system/`. Не перевірено на сервері.

Нові версії `medtablo.service`/`medtablo-backup.*` у релізі порівняйте з встановленими й за потреби скопіюйте (`deploy.sh` юніти не оновлює):

```bash
for f in medtablo.service medtablo-backup.service medtablo-backup.timer; do diff "/opt/medtablo/src/deploy/$f" "/etc/systemd/system/$f" && echo "$f без змін"; done
```

(Каталог `src` стане новим після `git fetch` у кроці 6; до того порівняйте після оновлення й за потреби скопіюйте і виконайте `systemctl daemon-reload`.)

### Крок 4. nginx для `display.itbells.app` (нові `location` для APK)

Навіщо: завантаження APK до 90 МіБ потребує окремого ліміту тіла запиту й вимкненої буферизації; решта API лишається 5 МБ.

1. Оголосіть зони `apk_upload` і `widget` (віджет для сайту, ADR 0040) по одному разу у блоці `http` (інакше `nginx -t` падає). У FastPanel місце може відрізнятись: звірте в панелі.
   Зазвичай у nginx підключається `conf.d/*.conf`:

```bash
(
set -euo pipefail
test -d /etc/nginx/conf.d
# те саме, що в deploy/nginx-zones.conf релізу (src на цей момент ще старий, тому рядок вписано тут)
printf 'limit_req_zone $binary_remote_addr zone=apk_upload:1m rate=6r/m;\nlimit_req_zone $binary_remote_addr zone=widget:1m rate=30r/s;\n' > /etc/nginx/conf.d/medtablo-zones.conf
nginx -t
)
```

   Якщо `conf.d` не підключається панеллю: `nginx -t` на наступному кроці скаже «zone … not found»; тоді додайте цей рядок у `http` іншим дозволеним
   способом і не продовжуйте без `syntax is ok`.

   **Для віджета замініть обидва файли:** `conf.d/medtablo-zones.conf` (п. 1) і фрагмент сайту (п. 2). Старий фрагмент не має `location ^~ /widget/`, і віджет не відкриється (`preflight.sh` попереджає).

2. Оновіть наш фрагмент для FastPanel. На проді він підключений так (відновлено 2026-12-17, `docs/PROD_SURVEY_2026-12-17.md`): файл root `/etc/nginx/medtablo-prod.conf`, один рядок
   `include /etc/nginx/medtablo-prod.conf;` у файлі `display.itbells.app.includes` сайту FastPanel. **Основний конфіг сайту не редагуйте** (панель його перегенерує і стирає вставки),
   а файл `deploy/nginx-site.conf` у панелі не використовуйте (для чистого nginx без панелі: у панелі він дає `"gzip" directive is duplicate`). Беремо `deploy/nginx-fastpanel.conf` з тегу, а не з поточного релізу:

```bash
(
set -euo pipefail
cd /
KEEP=/var/backups/medtablo/keep-before-platform
test -d "$KEEP"
# keep the very first (pre-upgrade) copy: a repeated run must not overwrite it with an already changed file
[ -e "$KEEP/medtablo-prod.conf.bak" ] || cp -p /etc/nginx/medtablo-prod.conf "$KEEP/medtablo-prod.conf.bak"
sudo -u medtablo -H git -C /opt/medtablo/src fetch --tags --prune origin
sudo -u medtablo -H git -C /opt/medtablo/src show "<РЕВІЗІЯ>:deploy/nginx-fastpanel.conf" > /root/nginx-fastpanel.conf.new
diff /etc/nginx/medtablo-prod.conf /root/nginx-fastpanel.conf.new || true
install -m 644 -o root -g root /root/nginx-fastpanel.conf.new /etc/nginx/medtablo-prod.conf
grep -c 'include /etc/nginx/medtablo-prod.conf;' /etc/nginx/fastpanel2-sites/*/display.itbells.app.includes
nginx -t
)
```

   `grep -c` має вивести `1` (рядок `include` на місці; якщо `0`, додайте його за кроком 8 `docs/DEPLOY_DISPLAY.md`, пункт 6). `diff` має показати нові `location = /api/platform/apk/releases`,
   `location ^~ /api/android/apk/`, `location ^~ /api/platform/`, зону `/admin/` (тепер суперадмінка, три `location` із власними заголовками), зону `/organization/` (кабінет) і заміну
   `location ~ ^/ws(/|$)` на пару `= /ws` та `^~ /ws/` (на панелі regex-`location` програє панельному regex для статики), а також `set $root_path` без змін. Якщо
   `nginx -t` не `successful`, поверніть попередній файл: `install -m 644 -o root -g root /var/backups/medtablo/keep-before-platform/medtablo-prod.conf.bak /etc/nginx/medtablo-prod.conf` і не
   продовжуйте; якщо `nginx -t` пише `directive is duplicate`, нічого не видаляйте в конфігурації панелі: надішліть повний текст помилки. **`systemctl reload nginx` на цьому кроці НЕ робіть:** нові `location` вказують на каталоги, які створить лише `deploy.sh` у кроці 6, і до того кабінет на `/admin/` перестане відкриватися. Перезавантаження nginx виконується відразу після кроку 6 (розділ «Переїзд кабінету…», порядок у вікні).

Перевірено локально: `nginx -t` і живі запити (проксі, зони, заголовки) до тимчасового nginx із конфігом, що відтворює панельний блок сайту. Не перевірено на сервері: прийняття фрагмента панеллю, переживання `.includes` перегенерації панеллю.

Якщо після будь-якої дії в FastPanel сайт знову віддає 403 або зникли `/admin/`, `/organization/`: перевірте, чи на місці рядок `include` (`grep -c medtablo-prod.conf /etc/nginx/fastpanel2-sites/*/display.itbells.app.includes`, має бути `1`); процедура відновлення: `deploy/README.md`, розділ 7 («FastPanel: підключення через `.includes`»).

### Крок 5. Репетиція міграцій на копії бази (рекомендовано)

Навіщо: **міграція, що впала посередині, не відкочується сама**. У локальній перевірці (Prisma 7.10.1, PostgreSQL 16) тестова міграція з двох
операторів, другий з яких падає, залишила наслідки першого оператора в базі й запис «не завершено» у `_prisma_migrations`.
Тому спершу виконуємо ті самі SQL-файли на копії реальних даних в одній транзакції на файл: помилка відкотить файл, прод не зачеплено.

```bash
(
set -euo pipefail
cd /
REF=<РЕВІЗІЯ>
F=$(ls -t /var/backups/medtablo/medtablo-predeploy-*.dump | head -1)
sudo -u postgres psql -q -v ON_ERROR_STOP=1 -c 'CREATE DATABASE medtablo_upgrade_test OWNER medtablo'
sudo -u medtablo /opt/medtablo/current/deploy/restore.sh "$F" --target-db medtablo_upgrade_test --yes
applied=$(sudo -u postgres psql -d medtablo -Atc 'select migration_name from _prisma_migrations' | sort)
all=$(sudo -u medtablo -H git -C /opt/medtablo/src ls-tree --name-only "$REF:apps/server/prisma/migrations/" | grep -E '^[0-9]{14}_' | sort)
new=$(comm -13 <(echo "$applied") <(echo "$all"))
[ -n "$new" ] || { echo "нових міграцій немає: зупиніться й перевірте ревізію"; exit 1; }
echo "нові міграції:"; echo "$new"
for m in $new; do
  echo "== $m"
  sudo -u medtablo -H git -C /opt/medtablo/src show "$REF:apps/server/prisma/migrations/$m/migration.sql" \
    | sudo -u postgres psql -q -d medtablo_upgrade_test -v ON_ERROR_STOP=1 --single-transaction -f -
done
sudo -u postgres psql -d medtablo_upgrade_test -Atc 'select "actorType", count(*) from "AuditLog" group by 1'
sudo -u postgres psql -q -c 'DROP DATABASE medtablo_upgrade_test'
echo "репетиція пройшла"
)
```

Очікується перелік нових міграцій: **10 нових, 19 каталогів разом** (9 уже в проді, 10 нових; якщо в релізі їх більше, вони теж виконаються), далі `репетиція пройшла`. Помилка: **зупиніться й надішліть вивід**, прод не чіпайте. Репетиція не записує міграції в `_prisma_migrations` (робить `deploy.sh` у кроці 6), бо це лише перевірка SQL. Не перевірено на сервері.

Що вже перевірено розробкою (на реальній прод-базі не виконувалось нічого):

| № | Міграція | Перевірено | Як |
|---|---|---|---|
| 1 | `20261208120000_platform_data_model` | 2026-12-11 | тимчасова база PostgreSQL 16.16 зі станом `v0.5` і даними «як у проді», `prisma migrate deploy`, потім у явній транзакції `BEGIN…COMMIT`; `prisma migrate diff` порожній; автотест `tests/migration-platform.test.ts` |
| 2 | `20261208130000_role_owner` | 2026-12-11 | те саме |
| 3 | `20261208130100_platform_suoq_part_a` | 2026-12-11 | те саме; автотест `tests/migration-suoq-part-a.test.ts` |
| 4 | `20261209100000_invitations_and_reset` | 2026-12-11 | те саме |
| 5 | `20261209140000_apk_release` | 2026-12-11 | те саме |
| 6 | `20261215100000_user_email_verified` | 2026-12-15 | dev-база (PostgreSQL з `embedded-postgres`), 2 користувачі з різними `createdAt`: `emailVerifiedAt = createdAt`, `migrate diff` порожній |
| 7 | `20261215120000_floor_doctor_branch` | 2026-12-15 | dev-база, автотест `tests/migration-floor-doctor-branch.test.ts`; лише додавання nullable-колонок, індексів і зовнішнього ключа |
| 8 | `20261215120100_floor_doctor_branch_backfill` | 2026-12-15 | dev-база за способом цього кроку: заклад із 2 філіями (3 поверхи, 13 лікарів) і заклад без філій; повторний запуск змінює 0 рядків |
| 9 | `20261215150000_auditlog_impersonated_index` | 2026-12-15 | dev-база (`npm run db:migrate`), автотест `tests/migration-auditlog-impersonated-index.test.ts`, `EXPLAIN` на 200 400 рядках журналу |
| 10 | `20261217100000_alert_state` | 2026-12-17 | dev-база (`npm run db:migrate`: застосована як єдина нова), `prisma migrate diff` між базою і `schema.prisma`: «No difference detected»; автотест `tests/migration-alert-state.test.ts` (усі попередні міграції з даними, потім ця: нова лише таблиця `AlertState`, наявні рядки не змінились, `CHECK`-обмеження відхиляють чужі значення) |
| 11 | `20261219100000_widget_key` | 2026-12-19 | автотести на тимчасовому PostgreSQL: `tests/migration-widget-key.test.ts` (усі попередні міграції з даними, потім ця: нова лише таблиця `WidgetKey`, `CHECK`-обмеження), `prisma migrate diff` між базою після всіх міграцій і `schema.prisma`; **на dev-базі й на прод-базі не застосовувалась** |

Докладніше про кожну (що робить, чому безпечна): розділ 5.

### Крок 6. Отримання релізу, міграції, перезапуск (`deploy.sh`)

Одна команда виконує: `git fetch` + checkout `<РЕВІЗІЯ>` у `/opt/medtablo/src` → збірка нового релізу в окремому каталозі
(`npm ci`, перезбірка `argon2`, генерація Prisma, збірка 4 застосунків, перевірка зібраного сервера) → **бекап `predeploy`** → `prisma migrate deploy` →
перемикання symlink `current` → перезапуск → перевірка здоров'я (автовідкат на попередній реліз, якщо не пройшла).

```bash
cd / && sudo -u medtablo -H /opt/medtablo/src/deploy/deploy.sh --ref <РЕВІЗІЯ> --dry-run
cd / && sudo -u medtablo -H /opt/medtablo/src/deploy/deploy.sh --ref <РЕВІЗІЯ>
```

Перший рядок лише описує кроки. Другий займає кілька хвилин (збірка йде, поки старий реліз працює: простою немає). Простій лише
в момент перезапуску: секунди. Очікується в кінці `розгорнуто: <час>-<коміт>, сервіс здоровий`.

`prisma migrate deploy` застосовує **лише** непримінені міграції з каталогу `apps/server/prisma/migrations` (команди `migrate dev` і
`migrate reset` на проді не використовуються ніколи). Очікуваний час усіх десяти міграцій: частки секунди на SQL; у локальному тесті
з 50 000 рядків журналу вся команда зайняла ≈3 с разом із запуском Prisma. На прод-базі з малим журналом пілота — так само.

Що робити, якщо скрипт завершився помилкою:

| Де впало | Що це означає | Дії |
|---|---|---|
| `npm ci`/збірка/`check-server-bundle` | Нового релізу немає, старий працює, база не змінена | Надішліть вивід; повторюйте тільки після виправлення |
| `migrate deploy` | База **може бути в проміжному стані** (див. крок 5). Старий реліз ще активний | Не запускайте `deploy.sh` повторно «наосліп». `sudo -u postgres psql -d medtablo -Atc 'select migration_name,finished_at from _prisma_migrations order by started_at desc limit 3'` і надішліть вивід. Відновлення: розділ відкату, п. Б |
| Health після перемикання | Скрипт сам повернув старий реліз («автовідкат успішний») | `journalctl -u medtablo -n 80 --no-pager`; надішліть; міграції лишились застосованими (вони сумісні зі старим кодом) |

Після успіху (порівняння юнітів і nginx з кроків 3–4, якщо ще не робили):

```bash
for f in medtablo.service medtablo-backup.service medtablo-backup.timer; do diff "/opt/medtablo/current/deploy/$f" "/etc/systemd/system/$f" && echo "$f без змін"; done
diff /opt/medtablo/current/deploy/nginx-fastpanel.conf /etc/nginx/medtablo-prod.conf && echo "nginx без змін"
```

Є різниця в юніті: `cp` новий файл у `/etc/systemd/system/`, `systemctl daemon-reload`, `systemctl restart medtablo`. Після оновлення **перезавантажте відкриті табло**
(F5 на ПК; на приставці закрийте й відкрийте застосунок): відкрита сторінка працює на старому коді, а Service Worker нової збірки підхопиться сам.

### Крок 7. Cloudflare і nginx: шляхи `/admin/` і `/organization/` (без нового піддомену)

Нових записів DNS, сертифіката й сайту FastPanel **не потрібно**: усе на наявному `display.itbells.app` (ADR 0027). Що зробити:

1. **nginx:** фрагмент із кроку 4 (`/etc/nginx/medtablo-prod.conf`, підключений рядком `include` у `.includes` сайту) уже містить обидва `location`; після кроку 6 виконайте `nginx -t && systemctl reload nginx`, а потім `grep -c 'medtablo-prod.conf' /etc/nginx/fastpanel2-sites/*/display.itbells.app.includes` (має бути `1`) і `curl -sI https://display.itbells.app/api/health | head -1` (`200`). Основний конфіг сайту FastPanel не редагуйте. Перевірте читання статики користувачем nginx:

```bash
sudo -u nobody test -r /opt/medtablo/current/www/admin/index.html && echo "суперадмінка: статика читається"
sudo -u nobody test -r /opt/medtablo/current/www/organization/index.html && echo "кабінет: статика читається"
```

   (Каталог сайту: `/opt/medtablo/current/www/`; табло в корені, суперадмінка в `www/admin/`, кабінет у `www/organization/`.)
2. **Cloudflare → Caching → Cache Rules:** наявні правила для `display.itbells.app` не змінюються. Переконайтеся (`curl -sI`), що `/admin/` і `/organization/` віддають `cf-cache-status` `DYNAMIC` або `BYPASS` (не `HIT`) для `index.html`; хешовані файли під `/admin/assets/` і `/organization/assets/` кешуються нормально. Перегляньте правила, що згадують шлях `/admin/` (challenge, rate limit, allowlist): тепер це суперадмінка, а кабінет закладу на `/organization/`. Правила кешу `/admin/*` і `/organization/*` (HTML без кешу, ассети кешуються) і «Purge Everything» після оновлення: `deploy/cloudflare.md`, розділ 3.
3. **Cloudflare → Security:** Rocket Loader, Email Obfuscation, Web Analytics вимкнені (як було). Правило **Rate limiting** для `POST /api/platform/apk/releases` (≈6 запитів на хвилину) лишається: nginx за Cloudflare бачить лише адреси Cloudflare, його `limit_req` грубий. IP-allowlist/WAF «лише IP власника» не вмикаємо (рішення власника).
4. Заголовок HSTS має `includeSubDomains`: питання про інші сайти в зоні відкрите для власника (`QUESTIONS.md`, п. 2).

Перевірка: `curl -sI https://display.itbells.app/admin/ | head -5` → `200`; `curl -sI https://display.itbells.app/organization/login | head -5` → `200`; `curl -s -o /dev/null -w '%{http_code}\n' https://display.itbells.app/api/platform/auth/me` → `401` або `403` (не `404`: маршрути платформи вимкнені, перевірте крок 2 і `journalctl -u medtablo | grep "platform routes"`). Не перевірено.

### Крок 8. Перший суперадмін

Потрібні `PLATFORM_KEY_SECRET` і `PLATFORM_ORIGINS` у файлі змінних (крок 2) і перезапуск після них (крок 6).
**На продакшні використовуйте зібраний файл, а не `npm run create-superadmin`:** `npm`-команда призначена для розробки (читає `.env` із репозиторію), а прод-змінні лежать у `/etc/medtablo/medtablo.env`.

```bash
cd / && sudo -u medtablo -H node --env-file=/etc/medtablo/medtablo.env /opt/medtablo/current/apps/server/dist/create-superadmin.js --email <ваша-пошта>
```

Команда друкує в консоль **одне** одноразове посилання вигляду `https://display.itbells.app/admin/setup#token=…` (дійсне 30 хв, спрацьовує
один раз, ніде більше не зберігається). Відкрийте його в браузері, задайте пароль (від 12 символів), відскануйте QR у застосунку-автентифікаторі
й введіть код. Не вдалося: запустіть команду ще раз із `--force`. Якщо активний суперадмін уже є, команда відмовляє (код виходу 3). Не надсилайте посилання нікому
й нікуди (воно дає створити пароль власника платформи).

### Крок 9. Міграція наявного закладу в модель платформи

Навіщо: пілот створено до платформи, тож у нього немає філії й запису доступу (Entitlement). Міграція R2.3 не створює філій, тож `branchId` поверхів і лікарів у закладу без філій лишається порожнім. Команда `migrate-existing-org` (R2.4, `docs/CLI.md`, скрипт перевірено лише на dev і в тестах, **на проді не запускали**) для закладу без доступу `medical`: створює першу філію (назва = назва закладу), проставляє її поверхам і лікарям, видає доступ `medical` (`active`, без підписки, без дати закінчення, усі чотири опції, ліміти 50/5/50 або більші за використання) і пише рядок у журнал. Лікарів, поверхи, екрани, налаштування й користувачів не змінює (перевіряє відбиток до/після, інакше відкочує все). Виконується ПІСЛЯ кроку 6 (міграції вже застосовано).

**ПЕРЕД запуском скрипта** зробіть свіжий бекап: `sudo -u medtablo /opt/medtablo/current/deploy/backup.sh predeploy`.

Дізнайтесь id або slug пілота (команда не змінює базу):

```bash
sudo -u postgres psql -d medtablo -Atc 'select id, slug, name from "Organization" where "deletedAt" is null'
```

Потім пробний запуск (нічого не пише) і справжній (у production без `--confirm` команда лише покаже план і вийде з кодом 3):

```bash
cd / && sudo -u medtablo -H env NODE_ENV=production node --env-file=/etc/medtablo/medtablo.env /opt/medtablo/current/apps/server/dist/migrate-existing-org.js --org <id-або-slug> --dry-run
cd / && sudo -u medtablo -H env NODE_ENV=production node --env-file=/etc/medtablo/medtablo.env /opt/medtablo/current/apps/server/dist/migrate-existing-org.js --org <id-або-slug> --confirm
```

1. **`--dry-run`**: прочитайте вивід. Очікується: «буде зроблено», перша філія «створюється», кількість поверхів і лікарів без філії збігається з реальною, ліміти не менші за кількість екранів і користувачів, у списку опцій є `queue`, якщо заклад користується чергою. Заклад не знайдено (код 3), «ліміт менший за використання»: зупиніться.
2. Лише потім з `--confirm`. Очікується «зроблено», «відбиток до/після збігається», `Готово: перенесено закладів 1`. Помилка (код `1`): нічого не записано, надішліть вивід розробнику.
3. Повторний запуск безпечний: скаже «пропущено, доступ medical уже є» і нічого не змінить (одну відкриту підписку на заклад і продукт гарантує також індекс `Entitlement_open_key`).
4. Опції можна звузити (`--options queue`), а ліміти змінити пізніше в суперадмінці («Доступи»). `--all` на проді не використовуйте, доки в базі лише пілот: краще вказувати заклад явно.
5. Перевірка: суперадмінка → «Клієнти» → пілот → «Доступи» показує `medical`, «без підписки», опції й ліміти; одна філія; `GET /api/access` у кабінеті дає `status` `active`, `readOnly: false`; табло показують розклад як раніше (екран, прив'язаний до поверху, і екран «усі поверхи»); тестова тривога доходить (розділ 3, пункти 6, 8, 12). Кабінет без `VITE_SWITCHER` працює з першою філією.

Що перевірено: логіку на вбудованій базі зі станом `v0.5` (автотести: до/після, ідемпотентність, відкат при помилці) і одноразовий прогін на локальній dev-базі. Скрипт на проді не запускали, збірку під Node 22 і права користувача `medtablo` на VPS не перевіряли.

**Ліміти.** Після скрипта діють ліміти доступу: за замовчуванням 50 екранів, 5 філій, 50 користувачів (не менше за поточне використання). До скрипта лімітів не було, тож нові екрани, користувачі й філії понад них будуть відхилятися. Змінити: суперадмінка → клієнт → «Доступи» (або заздалегідь `--max-screens/--max-branches/--max-users`).

**Відкат.** Дані закладу скрипт не змінює (лікарі, поверхи, екрани, налаштування, користувачі); філію й доступ старий код ігнорує, тож для відкату застосунку (`deploy.sh --rollback`) нічого робити не треба. Повернути саме стан бази можна лише з дампа `predeploy` (`pg_restore`, розділ 4). **НЕ закривайте доступ у суперадмінці як «відкат»:** стан `closed` остаточний (ADR 0021), вимикає кабінет (лише перегляд), показ розкладу на табло й тривоги, і повернути його можна лише новим доступом.

Якщо скрипт ще не запускали: заклад працює як раніше (стан `none`, ADR 0021: усе дозволено, жодна опція не обмежена), запис можна видати вручну в суперадмінці (крок 10).

> **Примітка для виконавця (крок 6, `deploy.sh` і змінні збірки).** Шляхи в збірках задають змінні збірки, а не `medtablo.env`: кабінет збирається з `ADMIN_BASE` (типово `/organization/`), суперадмінка живе під `/admin/` (`SUPERADMIN_BASE`), а збірка табло отримує `VITE_CABINET_BASE_PATH` і `VITE_SUPERADMIN_BASE_PATH`, щоб Service Worker табло не віддавав свою оболонку замість цих двох сторінок. `deploy.sh` передає їх сам; якщо змінюєте `SUPERADMIN_BASE_PATH` або `CABINET_BASE_PATH` у `medtablo.env`, ті самі шляхи мають бути в збірці й в nginx, інакше сторінки не відкриються. Після кроку 6 це перевіряє розділ «Крок 7» (кожен `index.html` посилається на ассети свого шляху). Правки самого `deploy.sh` робить devops-engineer; тут лише нагадування.

### Крок 10. Пілот: власник і доступ

1. Суперадмінка → «Клієнти» → картка закладу-пілота → розділ «Користувачі» → **«Призначити власником»** для адміністратора закладу (обраний власником заклад
   вирішує сам; попередній власник стає адміністратором, обидва мають увійти знову). Без цього адміністратор не зможе змінювати логотип і брендування.
2. Розділ «Доступи». Після кроку 9 там уже є доступ `medical` («без підписки»), нового видавати не треба. Якщо крок 9 не виконували, картка скаже «Доступів ще не видавали»: **це нормальний стан, заклад працює як раніше**. Видавати доступ не обов'язково. Якщо видаєте
   («Видати доступ», продукт МедТабло), то:
   - **обов'язково ввімкніть опцію «Черга»**, якщо заклад користується чергою: перевірка в адмінці (`Settings.queue.enabled`), або
     `sudo -u postgres psql -d medtablo -Atc "select \"organizationId\", \"queue\"->>'enabled' from \"Settings\""`. Без опції опитування черги зупиняється, вкладка показує «Опцію вимкнено»;
   - ліміт екранів не менший за кількість уже підключених: `sudo -u postgres psql -d medtablo -Atc "select count(*) from \"Screen\" where \"tokenHash\" is not null"` (наявні екрани ліміт не відключає, але нові
     не під'єднаються);
   - для пілота розумно обрати «Без підписки» (без дати закінчення). Доступ із датою закінчення сам перейде в «Прострочений» за наступну добу, а через 7 діб у «Призупинений»
     (кабінет лише для перегляду): це робить щоденна задача о 00:05 за київським часом. Рішення про тривалість приймає власник.

## Переїзд кабінету з /admin/ на /organization/

Рішення власника 2026-12-11 (ADR 0027). Кабінет пілотної клініки зараз працює на `display.itbells.app/admin/`. Після оновлення там буде суперадмінка, а кабінет переїде на `display.itbells.app/organization/login`. Окремий редірект зі старого `/admin/` неможливий: цей шлях тепер займає суперадмінка. Це **найважливіша зміна для людей** у цьому оновленні, хоча табло вона не чіпає.

### Що зламається

| Що | Як проявиться | Що робити |
|---|---|---|
| Закладки й збережені посилання на `…/admin/` | Відкриється сторінка входу суперадмінки (без назви клініки) | Попередити клініку заздалегідь; на сторінці входу суперадмінки є малопомітне посилання «Вхід для закладів» на `/organization/login`; нові закладки |
| Раніше надіслані листи (запрошення діють 7 діб, скидання пароля 1 год) зі старою адресою | Посилання веде на суперадмінку, не працює | Перед оновленням перевірте відкриті запрошення й за потреби відкличте та надішліть після оновлення (запит нижче); листи ConsoleTransport і так не надсилались |
| Сеанси користувачів закладу | Усі виходять з кабінету (cookie перейменовано, `SameSite=Strict`, інший `Path`) | Попередити: після оновлення увійти один раз знову; збережені в браузері паролі можуть не підставитись, бо адреса інша |
| Service Worker і кеш табло на ПК, де реєстратура також відкриває кабінет | У браузері, де відкривали і табло, і кабінет, може показатись старе або табло замість кабінету | Виконано в R1.4c: SW не перехоплює `/admin/` і `/organization/`, не кешує їхній `index.html`, а при активації нової версії видаляє зі свого кешу старі записи під цими шляхами (оновлення SW приходить саме, але не раніше ніж екран перезавантажиться; нічне перезавантаження табло ввімкнене). Якщо трапилось: Ctrl+F5; у F12 → Application → Service Workers → Unregister; очистити дані сайту |
| nginx: `location /admin/` | Тепер віддає збірку суперадмінки, `/organization/` збірку кабінету | Фрагмент з тегу релізу (крок 4); перезавантаження nginx одразу після `deploy.sh` (див. порядок) |
| Cloudflare: правила, що згадують `/admin/` | Можуть застосуватись до суперадмінки замість кабінету | Переглянути правила (крок 7, п. 2) |
| Екран підключення ТВ і підказки в плеєрі/Android з адресою кабінету | Показували стару адресу | Виконано в R1.4c: екран із кодом показує `<origin>/organization/login` (збірка плеєра може змінити шлях змінною `VITE_CABINET_BASE_PATH`); в застосунку Android адреси кабінету в коді немає, змін не потрібно. Перевірити після оновлення на екрані з кодом |
| `USER_GUIDE`, листи-шаблони, скріншоти | Посилання на `/admin/` застаріли | R1.9a; роздати оновлену інструкцію |
| e2e-тести і скрипти, що ходять за `/admin/` | Падають | R1.4b (e2e під нові шляхи) |

Запит відкритих запрошень (до оновлення; нічого не змінює):

```bash
sudo -u postgres psql -d medtablo -Atc 'select count(*) from "Invitation" where "usedAt" is null and "revokedAt" is null and "expiresAt" > now()'
sudo -u postgres psql -d medtablo -Atc 'select count(*) from "PasswordResetToken" where "usedAt" is null and "expiresAt" > now()'
```

### Порядок у вікні обслуговування

1. Крок 4: покласти новий nginx-фрагмент, `nginx -t`, **без reload**.
2. Крок 6: `deploy.sh` (збирає обидві збірки, міграції, перезапуск).
3. Одразу `nginx -t && systemctl reload nginx` (кроки 6 і 3 поспіль, без пауз). Кабінет недоступний від перезапуску до reload (хвилини); табло працюють із кешу.
4. Перевірка розділу 3, пункти 5, 11, 16.

### Як попередити клініку (текст можна надіслати листом)

> З [дата] адреса кабінету розкладу зміниться: замість `display.itbells.app/admin/` відкривайте `display.itbells.app/organization/login`. Оновіть закладки. Після оновлення потрібно один раз увійти знову (логін і пароль ті самі). Табло на екранах працюватимуть без зупинки. Старі листи-запрошення зі старою адресою не спрацюють: напишіть нам, надішлемо нові.

Попередити за кілька днів і ще раз у день оновлення.

### Чек-ліст після переїзду

- [ ] `https://display.itbells.app/organization/login` відкривається, вхід адміна закладу працює, «Журнал» і «Екрани» відкриваються;
- [ ] `https://display.itbells.app/organization/<uuid клініки>` показує назву й логотип клініки;
- [ ] `https://display.itbells.app/admin/` показує вхід суперадмінки БЕЗ назви клініки, є посилання «Вхід для закладів»;
- [ ] у `F12 → Application → Cookies` у кабінеті cookie `__Secure-medtablo_cabinet`, у суперадмінці `__Secure-medtablo_platform`, обидва `HttpOnly`, `Secure`, `SameSite=Strict`;
- [ ] у кабінеті `GET /api/platform/auth/me` не віддає сесію суперадміна (401/403);
- [ ] екран підключення ТВ показує нову адресу кабінету;
- [ ] `curl -sI` обох шляхів: `X-Robots-Tag: noindex`, CSP, `index.html` не кешується;
- [ ] кнопка «Увійти в кабінет» із суперадмінки відкриває `/organization/impersonate` (лист і посилання входу «від імені клієнта»);
- [ ] у Cloudflare активне правило WAF (Rate limiting) для `POST /api/platform/auth/*` (`deploy/cloudflare.md`, розділ 3): Security → Events показує його спрацювання під час тесту або правило має статус Active;
- [ ] відкриті табло на ПК працюють; після F5 розклад є.

### Відкат переїзду

Лише коду й конфігурації (база сумісна): `deploy.sh --rollback` (старий реліз із кабінетом на `/admin/`), повернути старий nginx-фрагмент (`install -m 644 -o root -g root /var/backups/medtablo/keep-before-platform/medtablo-prod.conf.bak /etc/nginx/medtablo-prod.conf`; рядок `include` у `.includes` лишається як є, а якщо панель його стерла, відновіть з `display.itbells.app.includes.bak` або з `/root/backup-nginx-20261217/`) і `/etc/medtablo/medtablo.env` (`medtablo.env.bak`: без `SUPERADMIN_BASE_PATH`/`CABINET_BASE_PATH`), `nginx -t && systemctl reload nginx`, `systemctl restart medtablo`. Користувачі входять ще раз (cookie знову інше). Листи, надіслані після переїзду, містять `/organization/` і після відкату не працюватимуть: повідомте клініку. Відкат Node окремо: розділ 4, п. Г.

## Пошта: SPF, DKIM, DMARC

Пошта на хостингу ukraine.com.ua; дані SMTP отримано (`QUESTIONS.md`, п. 4), їх вносять в env на сервері. Без них діє `ConsoleTransport` (листи не надсилаються, посилання в журналі лише поза production). **Нагадування:** перед першим листом налаштуйте записи DNS для домену відправника (адреса в `SMTP_FROM`), інакше листи потраплятимуть у спам:

- **SPF:** TXT-запис домену з дозволом серверів хостингу (значення дає хостинг; один запис SPF на домен);
- **DKIM:** ключ підпису в панелі хостингу + TXT-запис `<селектор>._domainkey` у DNS;
- **DMARC:** TXT `_dmarc` (почніть із `p=none` і адресою звітів, потім посильніть);
- записи вносять там, де лежить DNS домену (Cloudflare або хостинг); записи пошти в Cloudflare **не** проксіюються (хмарка сіра);
- перевірте тестовим листом на зовнішню скриньку: у заголовках `SPF=pass`, `DKIM=pass`, `DMARC=pass`.

Відправка реалізована (Д4). Змінні, тестовий лист (`send-test-mail`) і повтори: `ADMIN_GUIDE.md`, розділ «Пошта: налаштування й перевірка».

## Нічне оновлення табло

Рішення власника: плеєр перезавантажує сторінку раз на добу у вікні 03:00–05:00 за Києвом (випадкова хвилина, щоб екрани не завантажувались разом), **не під час тривоги** (також тестової й 60 с «Відбою»). Налаштування вмикає й вимикає `admin` у «Вигляд»; **за замовчуванням увімкнено**. Навіщо: екран, що давно відкритий, підхоплює нову збірку й звільняє пам'ять без втручання. Що очікувати після оновлення: першої ночі кожне табло один раз коротко перезавантажиться, розклад одразу з кешу. Реалізує R1.8b; до його виконання поведінка лишається як є (не перевірено на сервері).

## Бекапи поза сервером (Hetzner Storage Box)

Рішення власника: копії поза сервером у Hetzner Storage Box (rsync або borg по SSH, шифрування перед копіюванням). Скрипт `deploy/offsite-backup.sh` готує R1.11; **облікових даних ще немає, нічого не запускати й не підключати** (`QUESTIONS.md`, п. 3). До того: ручна копія перед оновленням (розділ 1.4).

## 3. Перевірка після оновлення

Виконуйте в такому порядку.

| № | Що | Як | Очікується |
|---|---|---|---|
| 1 | Служби | `systemctl is-active medtablo postgresql nginx` | три `active` |
| 2 | Здоров'я програми | `/opt/medtablo/current/deploy/healthcheck.sh` і `curl -s https://display.itbells.app/api/health` | `200`, `{"status":"ok","time":"…","db":"ok","accessStatusJob":{"enabled":true,"lastRunAt":…,"lastSuccessAt":…,"stale":false},"alerts":{"status":"ok","hasData":true,"snapshotAgeSec":<невелике число>}}`. `lastRunAt`/`lastSuccessAt` спершу `null`: задача стартує через хвилину після запуску сервера; за 2–3 хв там час, `stale:false`. `alerts.status`: `ok` (або `starting` перші секунди); `no_token` = немає `UKRAINEALARM_TOKEN`; `degraded`/`no_data` = проблеми з Ukraine Alarm (на статус 200 не впливає) |
| 3 | Міграції | `sudo -u postgres psql -d medtablo -Atc "select count(*), count(finished_at) from _prisma_migrations"` | два однакові числа: `9 + N нових` (на момент складання `19`, `19`) |
| 4 | Журнал | `journalctl -u medtablo --since "10 min ago" -p warning --no-pager` | немає `Error`; допустимі лише попередження про вимкнені опційні функції (`telegram incomplete`, надто широкий allowlist, `platform routes are off` якщо суперадмінку ще не вмикали) |
| 5 | Кабінет закладу | `https://display.itbells.app/organization/login`: вхід адміна (усі входять заново, cookie нове) (перевіряє `argon2` на Node 22), «Екрани», «Користувачі», «Журнал» | усе відкривається; у журналі закладу немає записів «Підтримка платформи» (їх бачить лише суперадмінка) |
| 6 | Табло | відкрийте табло на ПК або подивіться на приставку | показує розклад; змініть лікаря в адмінці: на табло ≤ 5 с |
| 7 | Екрани лишились підключеними | адмінка → «Екрани», стовпчик «остання активність»; або `sudo -u postgres psql -d medtablo -Atc "select count(*) filter (where \"lastSeenAt\" > now() - interval '3 minutes'), count(*) from \"Screen\" where \"tokenHash\" is not null"` | за 2–3 хв після перезапуску перше число зрівнюється з другим (екрани перепідключаються самі: WebSocket із паузами, запас опитування раз на ≤ 30 с). Екран, що не повернувся за 5 хв: закрийте й відкрийте застосунок на ньому |
| 8 | Тестова тривога | адмінка → «Тривоги»: «Тест жовтий», потім «Тест червоний», потім «Відбій» (лише коли справжньої тривоги немає) | на всіх екранах закладу повноекранне попередження відповідного кольору з позначкою «ТЕСТ», сирена (на приставці/ПК після кліку), далі «Відбій» і знову розклад |
| 9 | WebSocket через Cloudflare | команда `curl … /ws/player` із кроку 9 `docs/DEPLOY_DISPLAY.md` | `HTTP/1.1 101 Switching Protocols` |
| 10 | Заголовки/кеш | `curl -sI https://display.itbells.app/`, `/sw.js`, `/api/health` | як у `DEPLOY_DISPLAY.md` (CSP і HSTS по одному разу, `/api` і `sw.js` не кешуються) |
| 11 | Суперадмінка | `https://display.itbells.app/admin/`: вхід (пароль + код TOTP) | відкривається «Дашборд» (клієнти, екрани, стан тривог), сторінка «Клієнти» показує пілот |
| 12 | Доступ пілота (Entitlement) | суперадмінка → клієнт → «Доступи»; у кабінеті закладу (`F12` → мережа) `GET /api/access` | немає запису (крок 9 не виконано): `{"status":"none","endsAt":null,"readOnly":false,"suspendsAt":null,"options":["queue","widget","api","branding"]}` — «як раніше». Є запис: статус, період і опції збігаються з тим, що ви видали; **опція `queue` є, якщо заклад користувався чергою**. Вкладка «Черга» в кабінеті доступна, «Перевірити зараз» працює |
| 13 | Щоденна задача доступу | `/api/health` → `accessStatusJob`; наступного дня після 00:05 за Києвом `lastSuccessAt` свіжіший | `stale:false`; `stale:true` = задача не відпрацьовувала 26 год: надішліть журнал |
| 14 | Бекап | `systemctl start medtablo-backup.service && ls -l /var/backups/medtablo` | новий `medtablo-daily-*.dump` + `.sha256`; `apk-daily-*.tar` лише коли в каталозі APK є файли |
| 16 | Нічне оновлення | `/organization/` → «Вигляд»: налаштування нічного оновлення увімкнене (R1.8b); наступного ранку табло показують розклад | табло не зависло, перезавантаження було у вікні 03:00–05:00, не під час тривоги |
| 15 | APK (за потреби) | суперадмінка → «Android» → завантаження файлу | файл з'являється в `/var/lib/medtablo/apk`; помилка запису = перевірте крок 3 (`ReadWritePaths`) |

Як устроєно «немає запису доступу» (відповідь на питання «що буде в продакшні без запису»): `access-mode.ts` блокує запис лише за причин
`suspended`/`closed`; причина `no_access` (запису немає) **нічого не блокує**; `entitlements.options()` без запису повертає `null`, тобто
жодна опція не обмежена; ліміти без запису й без `maxScreens/maxUsers/maxBranches` у закладу не діють; вимикає тривоги лише явний `closed`. Підтверджено читанням коду
(тести `access-mode.test.ts`, `check.test.ts` існують), але не живою перевіркою на проді: тому пункти 12 і 8 виконуйте обов'язково.

## 4. План відкату

### А. Коли відкочуватись, а коли ні

**Відкочуйте** (код), якщо після оновлення:

- `deploy.sh` не зміг (автовідкат уже зробив своє, перевірте `healthcheck.sh`);
- `/api/health` не `ok` понад 5 хв або `db: down`;
- табло не отримують розклад або не оновлюються понад 10 хв, масово «Немає зв'язку»;
- вхід у кабінет закладу неможливий (500) після Node 22 і повернення Node 20 не допомогло;
- тестова тривога не доходить до екранів, а старий реліз її доносив.

**Не відкочуйте, виправляйте вперед**, якщо зламалось лише: суперадмінка, завантаження APK, Telegram, пошта, попередження в журналі. Табло від них не залежать.
Швидко вимкнути платформу без відкату: видалити з `/etc/medtablo/medtablo.env` рядок `PLATFORM_KEY_SECRET=…` (або `PLATFORM_ORIGINS`) і `systemctl restart medtablo`: маршрутів платформи не буде, табло й кабінет працюють.

### Б. Відкат коду і коли потрібне відновлення бази

Міграції **адитивні** (розділ 5): нові таблиці й колонки з `DEFAULT`/`NULL`, жодного `DROP`/`RENAME`. Старий реліз їх ігнорує, тому **відкат лише коду
без відкату бази зазвичай безпечний**, і саме це роблять першим:

```bash
cd / && sudo -u medtablo -H /opt/medtablo/current/deploy/deploy.sh --rollback
/opt/medtablo/current/deploy/healthcheck.sh --retries 15
```

Файл `previous` вказує на реліз, що працював до оновлення (він лишається серед 5 останніх). Повторний `--rollback` повертає назад.

Але є **винятки, коли старий код після відкату працює неправильно**, поки в базі нові дані:

| Ситуація | Що буде зі старим кодом `v0.5` | Що робити |
|---|---|---|
| Є користувач із роллю `owner` (пілоту призначили власника) | Не зможе увійти, а список користувачів закладу не відкриється (`deploy/README.md`, розділ 10) | До відкату: `sudo -u postgres psql -d medtablo -c "SELECT login FROM \"User\" WHERE role='owner'"` (запишіть логіни), потім `UPDATE "User" SET role='admin' WHERE role='owner'`. Після повернення на новий реліз відновіть роль кожному логіну. Значення `owner` у типі `Role` лишається, це нешкідливо |
| У журналі є записи платформи й сеансів підтримки («Підтримка платформи») | Старий код не фільтрує журнал за автором: адміністратор закладу побачить їх з email і IP | Якщо суперадмінкою вже користувались, не відкочуйтесь без повернення бази |
| У клієнта є доступ зі статусом `suspended`/`closed` | Старий код доступи ігнорує: кабінет знову повний, тривоги в `closed` знову показуються | Врахуйте бізнес-наслідок; зазвичай прийнятно під час аварійного відкату |
| Видалення запису журналу, який створено суперадмінкою або сеансом підтримки | Тригер у базі відхилить `DELETE`/`UPDATE` таких рядків (журнал незмінний); старий код такого не робить, але видалення закладу з таким журналом тригер може відхилити | Рідкісний випадок; лише повідомити розробнику |

**Потрібне відновлення бази (`pg_restore`)** лише якщо:

1. міграція впала посередині (проміжний стан, крок 6), або
2. дані пошкоджено (не код, а зміст бази), або
3. одне з винятків вище не виправляється командою SQL.

Дамп `predeploy` знято **до** міграцій платформи, тому звичайне `restore.sh --production` не спрацює (воно відновлює поверх наявної схеми, а нові таблиці
посилаються на `Organization`): користуйтесь процедурою «нова база і підміна» з `deploy/README.md` (розділ «Повернення дампу, зробленого ДО міграцій платформи»; список міграцій
у ній там вказано три, фактично застосовуються всі нові з розділу 5 цього документа). Спершу збережіть поточний стан, щоб не втратити нічого:

```bash
sudo -u medtablo /opt/medtablo/current/deploy/backup.sh prerestore       # дамп нового стану (для повернення/розбору)
sudo systemctl stop medtablo
sudo -u postgres psql -c "CREATE DATABASE medtablo_restore OWNER medtablo;"
sudo -u postgres psql -c "REVOKE ALL ON DATABASE medtablo_restore FROM PUBLIC;"
sudo -u medtablo /opt/medtablo/current/deploy/restore.sh /var/backups/medtablo/keep-before-platform/<файл>.dump --target-db medtablo_restore
sudo -u postgres psql -c "ALTER DATABASE medtablo RENAME TO medtablo_after_upgrade;"
sudo -u postgres psql -c "ALTER DATABASE medtablo_restore RENAME TO medtablo;"
sudo -u medtablo /opt/medtablo/current/deploy/deploy.sh --rollback    # код попереднього релізу (якщо ще не зроблено)
sudo systemctl start medtablo && /opt/medtablo/current/deploy/healthcheck.sh --retries 15
```

Назви баз підставте свої, якщо вони інші. **Ці кроки на сервері не відрепетирувані.** Репетицію відновлення дампу в нову базу ви виконуєте в кроці 1.2.

### В. Дані, створені після оновлення

Відкат лише коду їх **зберігає** (вони просто не використовуються старим кодом): клієнти, доступи, користувачі платформи, релізи APK, зміни розкладу, зроблені в кабінеті
за цей час. Відновлення з дампа `predeploy` їх **втрачає**: усе, що закладу змінили після дампа (лікарі, екрани, налаштування) зникне. Тому:
(а) перед відновленням завжди робіть `backup.sh prerestore` (зберегти новий стан); (б) повідомте заклад і перегляньте, що змінювалось після часу дампа
(`sudo -u postgres psql -d medtablo_after_upgrade -Atc "select \"createdAt\", action, entity from \"AuditLog\" where \"createdAt\" > '<час дампа>' order by 1"`) і внесіть це знову.
Файли APK не залежать від бази: каталог `/var/lib/medtablo/apk` лишається, але без рядків у базі вони не видаються.

### Г. Повернення Node 20

Лише якщо Node 22 дав проблеми (наприклад, `argon2` падає). Нативні модулі релізу збираються під ту версію Node, на якій реліз зібрано, тому
**реліз треба збирати на тій версії Node, на якій він запускатиметься**. Порядок: повернути Node 20 → повернути старий реліз (`--rollback`, він зібраний на Node 20) → за потреби
перезібрати новий реліз під Node 20 командою `deploy.sh --ref <РЕВІЗІЯ> --force`.

```bash
cd /
curl -fsSL https://deb.nodesource.com/setup_20.x -o /root/nodesource_setup20.sh && bash /root/nodesource_setup20.sh
apt-cache madison nodejs | head -5                       # знайдіть версію 20.x
apt-get install -y --allow-downgrades nodejs=<версія-20.x-з-переліку>
node -v
sudo -u medtablo -H /opt/medtablo/current/deploy/deploy.sh --rollback    # якщо ще на новому релізі
systemctl restart medtablo && /opt/medtablo/current/deploy/healthcheck.sh --retries 15
```

Не перевірено на сервері (розгортання пакета NodeSource «вниз»).

## 5. Безпека міграцій

**Які міграції нові.** Продакшн розгорнуто з `main` на `v0.5` (коміт `318fc3c`, 2026-12-08; PROGRESS: «міграцій нових немає», тест відновлення: «9 міграцій»).
`main` після цього змінювався лише документами й `CHANGELOG.md` (перевірено `git diff 318fc3c main`). Останню міграцію в проді підтверджує перевірка з розділу 0
(`20261206130000_alerts_provider_ukrainealarm`). Нових міграцій, які застосує оновлення: **10** (19 каталогів разом із 9 у проді).

**Як перевірено.** (1) Прочитано повний SQL кожної міграції. (2) Створено тимчасову базу PostgreSQL 16.16, до неї застосовано 9 міграцій `v0.5`, додано дані «як у проді»
(заклад, 2 користувачі, поверх, екран, налаштування з `queue.enabled`, 50 000 записів журналу, записи сервера `alert`/`password_reset`), потім `prisma migrate deploy` із 5 новими (перші п'ять; решту п'ять перевірено окремо, див. їхні рядки таблиці: `20261215100000`, пара `20261215120000`/`…120100`, `20261215150000` і `20261217100000` на dev-базі й у `tests/migration-*.test.ts`):
успішно, ≈3 с разом із запуском Prisma. Записи журналу перенесено правильно (`actorType`: 2 `system`, 50 000 `client`), заклад отримав унікальний `uuid`, каталог із
5 продуктів створено, `owner` додано до `Role`, 0 рядків у `Entitlement`. (3) `prisma migrate diff` між базою після міграцій і поточним `schema.prisma`: порожньо
(схема і міграції збігаються). (4) Окремо кожну з 5 міграцій виконано в явній транзакції `BEGIN…COMMIT` (як у кроці 5) на базі без даних: успішно (≈0,4 с разом). База тимчасова, прибрана. Перевірка на
реальній прод-базі **не виконувалась**.

| Міграція | Що робить | Безпечна? | Ризик / примітка |
|---|---|---|---|
| `20261208120000_platform_data_model` | 6 нових `ENUM`; 5 нових таблиць (`Product`, `Plan`, `Entitlement`, `PlatformUser`, `PlatformSession`); до `AuditLog` колонки `actorType NOT NULL DEFAULT 'client'`, `before`, `after`, `reason`, `organizationId` стає **nullable** (послаблення); до `Organization` `contacts NOT NULL DEFAULT '{}'`, `edrpou`; нові індекси (4 на `AuditLog`, 2 на `Organization`, 1 на `Screen`, решта на нових таблицях) і частковий унікальний індекс відкритого доступу; `CHECK` на нові поля й `AuditLog_client_organization_check`; **`UPDATE AuditLog`** (рядки сервера `alert`/`password_reset` → `actorType='system'`); функція й **тригери незмінності** `AuditLog` (лише рядки `platform`); `INSERT` 5 продуктів | Так | Без `DROP`/`RENAME`. `NOT NULL`-колонки мають постійний `DEFAULT` (метадані, без перезапису таблиці). Нові `CHECK` не порушуються наявними рядками: `edrpou` NULL; `contacts` = `{}`; наявні записи журналу мають `actorType='client'` і непорожній `organizationId` (раніше `NOT NULL`). `CHECK` і створення індексів сканують `AuditLog` під коротким блокуванням: пілот має тисячі рядків (мілісекунди); на мільйони рядків були б секунди. `UPDATE` зачіпає лише службові записи. Тригери не діють на наявні рядки (`client`/`system`). Backfill не потрібен. Не ідемпотентна (`CREATE` без `IF NOT EXISTS`, `INSERT` без `ON CONFLICT`): виконується один раз Prisma; після частково проваленого запуску повторювати не можна (див. крок 6, п. Б) |
| `20261208130000_role_owner` | `ALTER TYPE "Role" ADD VALUE 'owner' BEFORE 'admin'` | Так | Миттєво (метадані), без блокування читання. Значення назавжди лишається в типі (видалити не можна): нешкідливо. Окрема міграція навмисно: нове значення не можна використати в тій самій транзакції. Старий код **не знає** `owner`: див. таблицю винятків відкату |
| `20261208130100_platform_suoq_part_a` | 1 новий `ENUM`; нові таблиці `Branch`, `ImpersonationTicket`; нові колонки: `AuditLog.impersonatedBy`, `Entitlement.branchIds/kind NOT NULL DEFAULT`, `Organization.brandColor/displayName/maxBranches/maxScreens/maxUsers/slug` (nullable), **`Organization.uuid UUID NOT NULL DEFAULT gen_random_uuid()`**, `PlatformUser.canImpersonate NOT NULL DEFAULT false`, `Screen.branchId`, `Session.impersonatedBy`; `Entitlement.endsAt` стає **nullable** (послаблення); унікальні індекси; складений зовнішній ключ `Screen(branchId, organizationId) → Branch`; унікальний частковий індекс «один власник на заклад»; `CHECK` на нові поля; заміна функції тригера (`CREATE OR REPLACE`) | Так | `uuid` має «мінливий» `DEFAULT` → PostgreSQL один раз **переписує таблицю `Organization`** (у проді це кілька рядків, мілісекунди) і дає кожному закладу власний `uuid` (у тесті перевірено). `gen_random_uuid()` вбудована в PostgreSQL 13+ (у вас 16), розширення не потрібне. Зовнішній ключ `Screen.branchId` при `NULL` не перевіряється, наявні екрани проходять. Унікальний індекс власника: у проді власників немає, порушення неможливе. `CHECK` на нових (порожніх) колонках проходять. Незворотних змін немає |
| `20261209100000_invitations_and_reset` | `User.email` (nullable) + `CHECK` + індекс; нові таблиці `Invitation`, `PasswordResetToken`, `PlatformSetupToken` з `CHECK` і індексами | Так | Нові таблиці порожні, `User.email` `NULL` задовольняє `CHECK`. Блокування `User` мінімальне |
| `20261209140000_apk_release` | Нова таблиця `ApkRelease` з `CHECK` і трьома індексами | Так | Тільки нова таблиця, наявних не чіпає. Міграція закомічена в гілці `superadmin-mvp`; у `main` і в реліз потрапить зі злиттям (блокер Б1), а код сервера на неї посилається |
| `20261215100000_user_email_verified` | `User`: 4 нові nullable-колонки (`emailVerifiedAt`, `emailVerifyTokenHash`, `emailVerifyExpiresAt`, `emailVerifySentAt`) без `DEFAULT`, `CHECK` на хеш токена, унікальний індекс; **один `UPDATE "User" SET "emailVerifiedAt" = "createdAt"`** (backfill: усі наявні користувачі вважаються підтвердженими, тож прапорець `REQUIRE_VERIFIED_EMAIL` нікого не заблокує) | Так | Додавання nullable-колонок без `DEFAULT` — лише метадані; `UPDATE` пропорційний кількості користувачів (десятки рядків, мілісекунди). `CHECK` для наявних рядків виконується (усі `NULL`). Репетиція 2026-12-15 на dev-базі (PostgreSQL з `embedded-postgres`, 2 користувачі з різними `createdAt`): після `migrate deploy` `emailVerifiedAt = createdAt` у обох, токенів немає, `migrate diff` порожній. Старий код колонок не знає: відкат застосунку безпечний. Прапорець типово вимкнено; вмикати лише після SMTP (QUESTIONS п. 4) |
| `20261215120000_floor_doctor_branch` | `Floor` і `Doctor`: колонка `branchId` (nullable, без `DEFAULT`), 2 індекси `(organizationId, branchId)`, складений зовнішній ключ `(branchId, organizationId) → Branch(id, organizationId)` з `ON DELETE/UPDATE RESTRICT` (рядок може вказувати лише на філію власного закладу) | Так | Лише метадані: nullable-колонки без `DEFAULT` не переписують таблиці. Зовнішній ключ при `NULL` не перевіряється, тому наявні рядки проходять; перевірка/індекси сканують `Floor`/`Doctor` (десятки–сотні рядків, мілісекунди). Без `DROP`/`RENAME`. Унікальність `(organizationId, number)` поверху лишається: номер поверху унікальний у межах закладу, а не філії (ADR 0030). Старий код колонок не знає: відкат застосунку безпечний |
| `20261215120100_floor_doctor_branch_backfill` | Окремий крок: `UPDATE "Floor"` і `UPDATE "Doctor"` ставлять `branchId` = найстаріша філія закладу (`createdAt`, потім `id`); лікар іде у філію свого поверху, лікар без поверху: у першу філію | Так | **Ідемпотентна**: чіпає лише рядки з `branchId IS NULL`, повторний запуск змінює 0 рядків (перевірено). Закладу **без жодної філії** нічого не створює й не чіпає: його поверхи й лікарі лишаються `NULL`, кабінет показує їх без фільтра, а коли філію додадуть, `NULL` вважається першою філією. Час і блокування пропорційні кількості рядків (проду: сотні). Репетиція 2026-12-15 на dev-базі (крок 5): заклад із 2 філіями, 3 поверхи, 13 лікарів і заклад без філій (1 поверх, 1 лікар): до й після 2 заклади, 4 поверхи, 14 лікарів, 2 філії; усі 3 поверхи й 13 лікарів у першій філії, заклад без філій лишився з `NULL`; повторний запуск: 0 оновлених рядків; `migrate dev` без розбіжностей. Перевірка на реальній прод-базі не виконувалась. Прод до першого релізу без `VITE_SWITCHER`: у закладів без філій нічого не змінюється, у закладів із філіями кабінет без перемикача працює з першою філією |
| `20261215150000_auditlog_impersonated_index` | Частковий індекс `AuditLog("impersonatedBy","createdAt") WHERE "impersonatedBy" IS NOT NULL` (журнал суперадмінки й блок подій дашборда фільтрують за ним) і `DROP INDEX IF EXISTS "Screen_lastSeenAt_idx"` (колонку переписують кожні ~120 с на екран, індекс блокував HOT-оновлення, а запити online/offline його не потребують) | Так | Дані не змінюються; `CREATE INDEX IF NOT EXISTS` і `DROP INDEX IF EXISTS` ідемпотентні. Створення індексу блокує запис у `AuditLog` на час побудови (частковий індекс майже порожній: мілісекунди; сканування таблиці пропорційне її розміру, пілот: тисячі рядків). Репетиція 2026-12-15: dev-база (`npm run db:migrate`) і тест `tests/migration-auditlog-impersonated-index.test.ts`; `migrate diff` порожній (Prisma ігнорує частковий індекс, як `User_owner_key`). EXPLAIN на 200 400 рядках `AuditLog`: `WHERE impersonatedBy = …` Parallel Seq Scan 36 мс (1706 буферів) → Index Scan 0,07 мс (2 буфери); фільтр журналу з `OR`: Index Scan по `createdAt` з відкиданням 18 тис. рядків (6 мс, коли службові рядки свіжі; тим гірше, чим давніші) → BitmapOr по двох індексах 0,19 мс. Старий код індексів не потребує: відкат застосунку безпечний |
| `20261217100000_alert_state` | Нова таблиця `AlertState` (R2.2, ADR 0039): рядок на регіон провайдера, що в тривозі (`regionId` PK, `status` R/Y/P, `startedAt`, `startedSource`, `lastConfirmedAt`, `updatedAt`), `CHECK` на id регіону, статус і джерело, один індекс на `lastConfirmedAt`; без `organizationId` (спільна для всіх закладів регіону). Наявних таблиць не чіпає, дані не читає й не змінює | Так (лише додавання) | Миттєво: нова порожня таблиця. Старий код її ігнорує, тож відкат застосунку безпечний; таблиця може лишитись. Сервер пише в неї лише під час тривоги (зміна стану відразу, підтвердження не частіше ніж раз на 2 хв); без тривог рядків немає. Помилка запису в БД не зупиняє тривоги (працює з пам'яті, один рядок попередження в журналі раз на 5 хв). Не ідемпотентна (`CREATE TABLE` без `IF NOT EXISTS`): виконується один раз Prisma, у репетиції (крок 5) у транзакції. Репетиція 2026-12-17: dev-база, `migrate diff` порожній, автотест на тимчасовому PostgreSQL. Не перевірено на прод-базі |
| `20261219100000_widget_key` | Нова таблиця `WidgetKey` (Д5, ADR 0040): публічні ключі віджета розкладу; FK на `Organization` (`ON DELETE CASCADE`), унікальний `publicKey`, `CHECK` на формат ключа, довжину назви й кількість сайтів. Наявних таблиць не змінює, даних не читає й не пише | Так (лише додавання) | Миттєво: нова порожня таблиця. Старий код її ігнорує, відкат застосунку безпечний. Не ідемпотентна (`CREATE TABLE` без `IF NOT EXISTS`): виконується один раз Prisma. **Разом із нею на сервері оновіть `/etc/nginx/conf.d/medtablo-zones.conf` (зона `widget`) ДО нового фрагмента сайту, інакше `nginx -t` падає** (`docs/DEPLOY_DISPLAY.md`, крок 8) |

**Очікуються нові міграції.** Із запланованих рішенням власника 2026-12-11 готові: `emailVerifiedAt` на користувачі (R2.1) і `branchId` на `Floor` та `Doctor` з окремим backfill у першу філію (R2.3): обидві вже в таблиці вище. **R2.2 (збереження стану тривоги в БД, `20261217100000_alert_state`) теж готова** і внесена в таблицю вище; з нею всі заплановані рішенням власника міграції написані. Старий код нову таблицю ігнорує, тож відкат застосунку безпечний. Обмеження «стан тривоги лише в пам'яті сервера» знято (розділ 6).
Ще можливі міграції (R2.3b: унікальність номера поверху в межах філії, ADR 0031; R2.5 і R2.6 лише за потреби) потребують рішення власника й до оновлення не заплановані.

### НЕБЕЗПЕЧНО

**Небезпечних міграцій не виявлено.** Критерії, за якими перевірено кожну: немає `DROP`/`RENAME` колонок і таблиць, немає зміни типу колонки, нових `NOT NULL` без `DEFAULT`
на наявних таблицях, `CHECK`, який наявні рядки могли б порушити, і довгих блокувань великих таблиць.

Зауваження, які не є «небезпечними», але про які варто знати:

1. **Не атомарність при збої.** Міграція, що впала посередині, лишає проміжний стан (перевірено локально, Prisma 7.10.1). Імовірність низька (SQL відпрацьований на копії даних),
   але саме тому є бекап (розділ 1) і репетиція (крок 5).
2. **`AuditLog`: нові `CHECK` і індекси скануватимуть таблицю.** Якщо в проді журнал значно більший за очікуваний (сотні тисяч рядків і більше), вікно блокування записів журналу
   зросте до секунд. Перевірте розмір перед оновленням: `sudo -u postgres psql -d medtablo -Atc 'select count(*) from "AuditLog"'`.
3. **Тригери незмінності.** Після міграції рядки журналу від платформи й сеансів підтримки не можна змінити або видалити нікому, навіть адміністратору БД, без вимкнення тригера. Це задумано (вимога СА-13).
4. **Назад дороги немає через `DROP`:** відкат схеми міграціями не передбачено; «відкат» = старий код (сумісний) або відновлення з дампа (розділ 4).

## 6. Відомі ризики й що не перевірено

| Що | Стан |
|---|---|
| Реальні телевізори й приставки з новою збіркою табло та новим застосунком Android (оновлення по повітрю, рухомий рядок) | **Не перевірено.** Нова збірка табло на Xiaomi Mi Box S і ТВ-пристроях замовника не запускалась; у `docs/QUESTIONS.md` п. 9 (відкладено: у клініці неттоп Windows) |
| Node 22 на VPS: збірка `argon2` з коду, робота старого й нового релізу | Локально на Node 22.23.2 працює, на VPS **не перевірено** |
| `sharp` (нова нативна залежність після `v0.5`) на процесорі VPS | Потрібен SSE4.2 (перевірка в розділі 0); на VPS **не перевірено** |
| Скрипти `deploy.sh`, `backup.sh` (нова частина з APK), `restore.sh`, `healthcheck.sh` на VPS у цій версії | Перевірені лише локально (rootfs Ubuntu 24.04, підставні програми); на справжньому VPS нова версія **не запускалась** |
| `restore.sh` не відновлює каталог APK | Так задумано: розпаковка архіву вручну; **не перевірено** |
| Каталог APK не потрапляє в `pg_dump`; копія поза сервер не налаштована | Офсайт-бекап: Hetzner Storage Box, скрипт R1.11, облікових даних ще немає (`QUESTIONS.md`, п. 3) |
| Блокери Б1–Б5 (злиття й тег, збірка суперадмінки, `ReadWritePaths`, зона `apk_upload`, шляхи) | Б2–Б5 закриті в коді (див. таблицю блокерів); лишається Б1 (злиття `superadmin-mvp` у `main` і тег). Закрите на сервері **не перевірялось** |
| nginx-фрагмент у FastPanel із `location` для `/admin/` і `/organization/`, політика CSP для обох частин (R1.4c, написано, `nginx -t` не запускався: nginx на машині розробки немає) | **Не перевірено**; після відкриття суперадмінки перегляньте консоль браузера на помилки CSP |
| Cloudflare: Cache/Rate-limit правила для двох шляхів, обмеження 100 МБ на тіло запиту для APK | **Не перевірено** (доступу до Cloudflare немає); тариф потрібно підтвердити (`QUESTIONS.md`, п. 3) |
| Файрвол (`ufw`) і закриття джерела для всіх, крім Cloudflare | **Не ввімкнено** на проді (`docs/ADMIN_GUIDE.md`); лишається окремим завданням. Вхід у суперадмінку захищають пароль і TOTP (+ `PLATFORM_IP_ALLOWLIST`) |
| Збереження сеансів адміністраторів після оновлення | Таблиця `Session` лише отримала необов'язкову колонку, сеанси мають лишитись чинними; **не перевірено** (у гіршому разі треба увійти знову) |
| SMTP | Відправку перевірено лише з локальним тестовим сервером; на справжньому `mail.adm.tools` ще ні. Після оновлення виконайте `send-test-mail` і перевірте SPF/DKIM/DMARC. Черга повторів у пам'яті: перезапуск її очищає |
| Переїзд кабінету на `/organization/` | Сеанси скидаються, старі закладки й листи не працюють; код R1.4a–c не написаний; **не перевірено** |
| Стан тривоги після перезапуску (R2.2, ADR 0039; обмеження «лише в пам'яті» **знято**) | Перезапуск під час тривоги показує попередження одразу (стан із таблиці `AlertState`, не довше 30 хв без підтвердження опитуванням). Лишається: тривога, що почалась під час зупинки, з'являється після першого успішного опитування; перевірено локально (тести, e2e з фейком провайдера), на VPS **не перевірено**. Не оновлюйте під час тривоги й далі |

## 7. Після оновлення

1. Запишіть у `docs/PROGRESS.md`, що саме виконано й результат перевірок розділу 3 (розробник, зі слів замовника).
2. Перші 24 години стежте за `/api/health` (`stale`), журналом `journalctl -u medtablo -p warning` і Telegram-сповіщеннями (якщо ввімкнено).
3. Реліз попереднього стану лишається серед 5 останніх у `/opt/medtablo/releases` для відкату; копію `keep-before-platform` не видаляйте щонайменше тиждень.
4. `PLATFORM_IP_ALLOWLIST` не вмикаємо (рішення власника): захист суперадмінки — пароль і обов'язковий TOTP; працюйте з нею в окремому профілі браузера (`docs/SECURITY.md`, «Межі одного origin»).

Моніторинг диска й бекапу (R1.8a): після оновлення `backup.sh` запустіть `sudo -u medtablo /opt/medtablo/current/deploy/backup.sh daily`, щоб зʼявився маркер `.last-success`, і додайте `BACKUP_DIR` у env-файл (розділ «Моніторинг диска і бекапу» у `deploy/README.md`). Не перевірено на VPS.
