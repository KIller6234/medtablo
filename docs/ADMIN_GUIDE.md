# МедТабло: інструкція адміністратора сервера

Для того, хто обслуговує сервер `display.itbells.app`. Інструкція для реєстратури — `docs/USER_GUIDE.md`.

Пов'язані документи в репозиторії: `docs/DEPLOY_DISPLAY.md` (перше розгортання по кроках), `deploy/README.md` (пояснення й загальний випадок), `deploy/cloudflare.md`, `docs/ALERTS.md`, `apps/android/README.md`.

**Тут немає жодного пароля чи ключа, і не додавайте їх сюди.**

Команди виконуються на сервері під `root`, якщо не сказано інше. **Не оновлюйте, не перезапускайте й не відкочуйте під час повітряної тривоги.**

## Що ще не зроблено або не перевірено

| Пункт | Стан (на 2026-12-08) | Чим це загрожує |
|---|---|---|
| Файрвол | **Не ввімкнений**, 80/443 не обмежені діапазонами Cloudflare | Сервер доступний напряму за IP; заголовок з адресою клієнта можна підробити |
| Налаштування Cloudflare | **Не перевірені** (не було доступу) | Кеш або вставлені скрипти можуть ламати табло |
| Копія бекапів поза сервером | **Не налаштована** | Втрата сервера = втрата даних |
| Ukraine Alarm без помилок 429 | Тривала перевірка (30 хв) не підтверджена | Затримка або «Немає даних» |
| Пробне відновлення з реальними лікарями | Не робилось (тоді в базі лікарів не було) | Невідомо, чи все відновиться |
| Node.js 20 | Знятий із підтримки у квітні 2026 | Немає виправлень безпеки; перехід на 22 — відкрите питання |

## 1. Як усе влаштовано

Браузер або приставка → Cloudflare → nginx (FastPanel) → програма МедТабло (Node.js, `127.0.0.1:3000`) → PostgreSQL 16 (`127.0.0.1:5432`).

- Сервер: `185.185.82.41`, Ubuntu 24.04, FastPanel на порту `8888`.
- Сертифікат: Cloudflare Origin, доданий у FastPanel як власний. Let's Encrypt не використовується.
- Репозиторій: `KIller6234/medtablo` (приватний), сервер має ключ лише на читання.
- Має працювати **рівно один** екземпляр програми (лише systemd, без PM2 паралельно).

### Файли та каталоги

| Шлях | Що це |
|---|---|
| `/opt/medtablo/src` | копія репозиторію |
| `/opt/medtablo/releases/<час>-<коміт>` | зібрані версії (зберігаються 5 останніх) |
| `/opt/medtablo/current` | посилання на активну версію; сторінки сайту в `current/www` |
| `/opt/medtablo/previous` | на яку версію повертає відкат |
| `/etc/medtablo/medtablo.env` | налаштування й секрети (`root:medtablo`, права 640) |
| `/var/backups/medtablo` | копії бази (права 700) |
| `/etc/nginx/medtablo-site.conf` | наш фрагмент nginx |
| `/etc/nginx/fastpanel2-sites/*/display.itbells.app.conf` | конфігурація сайту, якою керує FastPanel |
| `/etc/sudoers.d/medtablo` | дозвіл користувачу `medtablo` перезапускати й зупиняти службу |

### Служби

| Служба | Призначення |
|---|---|
| `medtablo` | сама програма; після падіння піднімається за 30 с |
| `medtablo-backup.timer` / `.service` | щоденна копія бази о 03:15 за часом сервера |
| `postgresql`, `nginx` | база й веб-сервер |

## 2. Перевірка стану й журнали

```bash
systemctl is-active medtablo postgresql nginx                       # три рядки active
/opt/medtablo/current/deploy/healthcheck.sh                         # напряму до програми
/opt/medtablo/current/deploy/healthcheck.sh https://display.itbells.app/api/health   # увесь ланцюжок
systemctl list-timers medtablo-backup.timer --no-pager
df -h /
```

Здорова відповідь починається з `OK` і містить `"status":"ok"` та `"db":"ok"`. Вона перевіряє лише програму та базу. Стан тривог дивіться в адмін-панелі: **Тривоги** → «Стан зв’язку з Ukraine Alarm».

```bash
journalctl -u medtablo -n 100 --no-pager          # останні записи
journalctl -u medtablo -f                         # у реальному часі (вихід Ctrl+C)
journalctl -u medtablo --since "1 hour ago" --no-pager | grep -i alerts
journalctl -u medtablo-backup -n 30 --no-pager
```

Журнал nginx для сайту дивіться у FastPanel. Хто що змінював в адмін-панелі — розділ **Журнал**.

Зовнішнє спостереження (не налаштоване): будь-який сервіс на зразок UptimeRobot, що перевіряє `https://display.itbells.app/api/health`.

| Ознака | Куди дивитися |
|---|---|
| `502` | програма не працює: `systemctl status medtablo`, журнал |
| `526` | проблема з сертифікатом Origin у FastPanel |
| `/api/health` дає `404` або сторінка-заглушка FastPanel | панель перезаписала конфігурацію nginx, розділ 8 |
| `503`, `"db":"down"` | `systemctl status postgresql`, чи не повний диск |
| служба не стартує після зміни налаштувань | у журналі `Invalid environment configuration` з назвою змінної |

## 3. Налаштування `/etc/medtablo/medtablo.env`

Змінити:

```bash
sudoedit /etc/medtablo/medtablo.env
systemctl restart medtablo
/opt/medtablo/current/deploy/healthcheck.sh --retries 15
```

Перевірити, які змінні задані, **не показуючи значень**:

```bash
awk -F= '/^[A-Z]/ { print $1 ": " (length($2) ? "задано" : "порожньо") }' /etc/medtablo/medtablo.env
```

| Змінна | Значення |
|---|---|
| `NODE_ENV` | `production` (служба задає це й сама) |
| `PORT`, `HOST` | `3000`, `127.0.0.1` |
| `DATABASE_URL` | доступ до бази (секрет). Пароль бази лише з літер і цифр |
| `PUBLIC_URL` | `https://display.itbells.app` |
| `CORS_ORIGINS` | порожньо |
| `SESSION_SECRET` | секрет, не менше 32 символів |
| `QUEUE_KEY_SECRET` | секрет, яким зашифровано ключ системи черги. **Тримайте копію в менеджері паролів**: у бекапах бази його немає |
| `QUEUE_KEY_SECRET_PREVIOUS` | лише під час заміни попереднього |
| `UKRAINEALARM_TOKEN` | ключ тривог (секрет) |
| `UKRAINEALARM_POLL_INTERVAL_SEC` | як часто питати про тривоги: 20–300, типово 30 |
| `UKRAINEALARM_MAX_REQ_PER_MIN` | стеля запитів за хвилину: 1–6, типово 2. Не піднімайте без узгодження |
| `UKRAINEALARM_PROMOTE_OBLAST` | типово `true`: якщо тривога в усіх районах області, вважати її обласною |
| `UKRAINEALARM_API_BASE`, `..._ALLOW_CUSTOM` | у робочій системі порожні |
| `CLOUDFLARE_MODE` | `true`, бо домен за Cloudflare |
| `CLOUDFLARE_CIDRS` | порожньо; тимчасова заміна списку адрес Cloudflare |
| `QUEUE_ALLOWED_PORTS` | порожньо = лише 443 |
| `LOG_LEVEL` | типово `info` |

`QUEUE_ALLOW_LOCAL` у робочій системі не задавайте: програма відмовиться стартувати. `.env.example` з репозиторію — шаблон для розробки, на сервер його не копіюйте.

Заміна `QUEUE_KEY_SECRET` (лише після витоку): старе значення перенесіть у `QUEUE_KEY_SECRET_PREVIOUS`, нове (`openssl rand -hex 32`) впишіть у `QUEUE_KEY_SECRET`, перезапустіть службу й заново збережіть налаштування в розділі **Черга**.

## 4. Повітряні тривоги (Ukraine Alarm)

Програма робить один спільний запит на всі табло. Без ключа розклад працює, а карта показує «Немає даних», і справжні тривоги **не показуються**.

### Отримати або замінити ключ

1. Ключ безкоштовний, його запитує власник закладу на `https://api.ukrainealarm.com/` (форму отримання ми не проходили).
2. `sudoedit /etc/medtablo/medtablo.env` — впишіть ключ після `UKRAINEALARM_TOKEN=` без лапок і пробілів.
3. Дочекайтеся, щоб не було тривоги, і виконайте `systemctl restart medtablo`.
4. В адмін-панелі: **Тривоги** → **Оновити стан**. Очікується **Працює**.

Той самий ключ не використовуйте паралельно на іншому комп'ютері чи сервері: ліміт запитів спільний.

| Стан або помилка на сторінці «Тривоги» | Що робити |
|---|---|
| Ключ Ukraine Alarm не налаштовано | задайте ключ (зайві пробіли чи лапки роблять його недійсним) |
| Невірний ключ Ukraine Alarm або доступ заборонено | перевірте або замініть ключ |
| Ukraine Alarm обмежив кількість запитів | це помилка 429, див. нижче |
| Не відповів вчасно / немає з’єднання / повернув помилку | зазвичай минає саме; перевірте інтернет сервера |
| Область не вибрано | виберіть область на тій самій сторінці |

### Помилка 429 (забагато запитів)

Програма сама чекає щонайменше 60 с і подвоює інтервал, доки 10 запитів поспіль не будуть успішними. Одна 429 після перезапуску — не проблема. Після двох поспіль табло показує «Немає даних».

Якщо 429 повторюється:

1. Переконайтеся, що ключ не використовується деінде.
2. Додайте в `medtablo.env` рядок `UKRAINEALARM_POLL_INTERVAL_SEC=65` і перезапустіть службу. За нашими спостереженнями, один запит на 65 с проходить стабільно.
3. Ціна: тривога з'являтиметься на табло пізніше (інтервал + кілька секунд).
4. Попросіть власника ключа уточнити ліміт в Ukraine Alarm.

## 5. Користувачі й пароль

Звичайні дії — в адмін-панелі: **Користувачі** (**Додати користувача**, **Задати пароль**, **Видалити**) і **Змінити пароль** угорі. Заклад використовує лише роль «Адміністратор». Ролі «Редактор» і «Перегляд» є в системі, але не використовуються.

Якщо увійти не може жоден адміністратор:

```bash
sudo -u medtablo node --env-file=/etc/medtablo/medtablo.env /opt/medtablo/current/apps/server/dist/reset-password.js admin
```

Замість `admin` можна вказати інший логін. Новий пароль (10–128 символів) запитується двічі й не показується. Очікується `Password changed. All sessions of this user are signed out.` Блокування після невдалих спроб знімається.

## 6. Оновлення й відкат

Передумова: нова версія вже є в гілці `main` на GitHub.

```bash
cd / && sudo -u medtablo -H /opt/medtablo/src/deploy/deploy.sh --ref origin/main
```

Скрипт збирає нову версію, робить копію бази, оновлює її структуру, перемикається й перевіряє стан. Якщо перевірка не пройшла, сам повертає попередню версію. Триває кілька хвилин. Очікується `розгорнуто: <час>-<коміт>, сервіс здоровий`.

Після оновлення перевірте, чи не змінилися файли, які скрипт сам не ставить:

```bash
for f in medtablo.service medtablo-backup.service medtablo-backup.timer; do diff "/opt/medtablo/current/deploy/$f" "/etc/systemd/system/$f"; done
diff /opt/medtablo/current/deploy/nginx-site.conf /etc/nginx/medtablo-site.conf
```

Порожній вивід — нічого робити. Є різниця в службах: скопіюйте файл у `/etc/systemd/system/`, `systemctl daemon-reload`, `systemctl restart medtablo`. Є різниця в nginx:

```bash
install -m 644 -o root -g root /opt/medtablo/current/deploy/nginx-site.conf /etc/nginx/medtablo-site.conf
nginx -t && systemctl reload nginx
```

Після оновлення перезавантажте відкриті табло (F5; на приставці закрийте й відкрийте застосунок) і вкладки адмін-панелі.

### Відкат

```bash
cd / && sudo -u medtablo -H /opt/medtablo/current/deploy/deploy.sh --rollback
```

Відкат повертає **лише програму**, не базу. Якщо зіпсовані дані, відновіть копію `medtablo-predeploy-*.dump` (розділ 7).

Якщо після оновлення табло «зависли» на зламаній версії сторінки, є аварійне вимкнення офлайн-копії на екранах: `deploy/README.md`, розділ про `sw.js` (kill switch).

## 7. Копії бази й відновлення

Копія створюється щодня; зберігаються 14 щоденних, а також по 5 копій перед оновленням і перед відновленням. Поруч із кожною — контрольна сума `.sha256`. Логотип закладу входить у копію.

```bash
systemctl start medtablo-backup.service            # зробити копію зараз
ls -lt /var/backups/medtablo | head
```

### Пробне відновлення (раз на квартал; робочу базу не чіпає)

```bash
(
set -euo pipefail
cd /
F=$(ls -t /var/backups/medtablo/medtablo-daily-*.dump | head -1)
sudo -u postgres psql -q -v ON_ERROR_STOP=1 -c 'CREATE DATABASE medtablo_restore_test OWNER medtablo'
sudo -u medtablo /opt/medtablo/current/deploy/restore.sh "$F" --target-db medtablo_restore_test --yes
sudo -u postgres psql -d medtablo_restore_test -Atc 'select count(*) from "Doctor"'
sudo -u postgres psql -d medtablo -Atc 'select count(*) from "Doctor"'
sudo -u postgres psql -q -c 'DROP DATABASE medtablo_restore_test'
)
```

Очікується: `застосованих міграцій = N` (N більше нуля) і два числа лікарів (однакові, якщо після копії розклад не міняли).

### Відновлення робочої бази

Усе, що змінили після створення копії, буде втрачено.

```bash
ls -t /var/backups/medtablo/*.dump | head
systemctl stop medtablo
sudo -u medtablo /opt/medtablo/current/deploy/restore.sh /var/backups/medtablo/ФАЙЛ.dump --production
systemctl start medtablo && /opt/medtablo/current/deploy/healthcheck.sh --retries 15
```

Замість `ФАЙЛ.dump` вкажіть потрібний файл. Скрипт перевіряє його, просить ввести назву бази й спочатку робить страхувальну копію.

### Копія за межами сервера (пропозиція, **не налаштовано**)

1. На окремому комп'ютері створіть пару ключів шифрування (`gpg` або `age`). Закритий ключ на сервер не копіюйте.
2. Щодня після 03:15 шифруйте свіжу копію відкритим ключем, наприклад `gpg --encrypt --recipient <ваш-ключ> файл.dump`.
3. Передавайте лише зашифрований файл на інший комп'ютер або у сховище.
4. Раз на квартал розшифруйте одну копію й пройдіть пробне відновлення.

Копії містять ПІБ лікарів і захищені відбитки паролів, тому без шифрування їх нікуди не передавайте. Окремо, у менеджері паролів, зберігайте `QUEUE_KEY_SECRET`.

## 8. FastPanel переписав конфігурацію nginx

FastPanel сама створює файл сайту. Після змін сайту в панелі (сертифікат, налаштування, оновлення панелі) наші рядки можуть зникнути. Тоді табло й адмін-панель не відкриваються або не оновлюються.

Перевірка:

```bash
grep -nE 'medtablo|root' /etc/nginx/fastpanel2-sites/*/display.itbells.app.conf
```

Має бути рядок `include /etc/nginx/medtablo-site.conf;` і корінь сайту `/opt/medtablo/current/www`.

Повернути (у редакторі конфігурації сайту FastPanel, у блоці `server` з портом `443`):

1. Спершу збережіть копію поточного тексту.
2. Корінь сайту (`root` або `set $root_path`) — `/opt/medtablo/current/www`.
3. Видаліть усі наявні блоки `location` (PHP, статика, `location /`).
4. Додайте рядок `include /etc/nginx/medtablo-site.conf;`.
5. Якщо `nginx -t` пише `directive is duplicate`, видаліть названий рядок із конфігурації FastPanel, а не з нашого файлу.
6. Виконайте `nginx -t && systemctl reload nginx`.

Перевірка після цього:

```bash
D=https://display.itbells.app
for p in / /sw.js /api/health; do echo "== $p"; curl -sI "$D$p" | grep -iE '^(HTTP|cache-control|cf-cache-status|content-security-policy|strict-transport)'; done
curl -s -o /dev/null -w 'admin %{http_code}\n' "$D/admin/"
curl -s -i --http1.1 --max-time 5 -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' "$D/ws/player" | head -1
```

Очікується: `200` для сторінок; `no-cache` для `/` і `/sw.js`; `no-store` для `/api/health`; `HTTP/1.1 101 Switching Protocols` в останньому рядку.

Назви пунктів меню FastPanel тут не наведені: ми їх не перевіряли.

## 9. Система електронної черги

Налаштовується в адмін-панелі, розділ **Черга**: позначка **Показувати виклики з системи черги на табло**, **Адреса API черги** (`https://…`, не внутрішня), **Ключ доступу (Bearer)**, **Інтервал опитування, секунд** (5–30), назви полів списку, талона й кабінету. Далі **Зберегти** та **Перевірити зараз**. Ключ зберігається зашифрованим і назад не показується.

## 10. Застосунок Android TV

Адреса табло «зашита» в застосунок під час збірки. Перезбирати треба, якщо змінився домен або сам застосунок. Звичайне оновлення сайту перезбирання не потребує.

На комп'ютері розробки (JDK 17 та Android SDK; див. `apps/android/README.md`):

```bash
cd apps/android
./build-release.sh https://display.itbells.app/
```

Результат — `dist/medtablo-player.apk`. Встановіть поверх старого (з флешки або `adb install -r dist/medtablo-player.apk`).

Автозапуск після ввімкнення потребує дозволу «Показувати поверх інших вікон» (один раз на приставку):

```bash
adb shell appops set ua.medtablo.player SYSTEM_ALERT_WINDOW allow
```

Після цього відкрийте застосунок і перезавантажте приставку. Встановлення докладно — `docs/SCREENS_SETUP.md`, розділ 2.

### Ключ підпису: зробіть копію

APK підписаний файлом `~/.medtablo-keys/medtablo-release.jks`; шлях і паролі записані в `apps/android/keystore.properties` на комп'ютері збірки.

- Зберігайте копію файлу ключа **на іншому носії**, а паролі — в менеджері паролів.
- Не додавайте ці файли в git і не надсилайте поштою чи в месенджерах.
- **Без цього ключа оновити застосунок поверх неможливо**: на кожній приставці доведеться видалити його, встановити новий і заново підключити екран.

## 11. Захист сервера: що варто доробити

1. **Файрвол.** Увага: `ufw enable` закриє всі не дозволені порти, а на сервері є пошта й FTP. Спершу складіть список потрібних портів (`ss -tlnp`), тримайте відкритою другу SSH-сесію. Далі — `docs/DEPLOY_DISPLAY.md`, крок 12 (там лише SSH, 8888, 80, 443: додайте свої).
2. **Cloudflare.** Перевірте: SSL **Full (strict)**, WebSockets увімкнено, Rocket Loader / Email Obfuscation / Web Analytics / Zaraz вимкнені, `/api/*`, `/ws`, сторінки й `sw.js` не кешуються (`deploy/cloudflare.md`).
3. Закрийте прямий доступ до сервера в обхід Cloudflare (`deploy/cloudflare.md`, розділ 4).
4. Увімкніть двофакторний вхід у FastPanel; вхід SSH — лише за ключем (після перевірки, що ключ працює).
5. Порти 3000 і 5432 назовні не відкривайте.

Після ввімкнення файрвола перевірте пошту, FTP, табло й адмін-панель.
