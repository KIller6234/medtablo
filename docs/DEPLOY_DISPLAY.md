# Розгортання на display.itbells.app

> **Продакшн уже працює** (версія `v0.5` із 2026-12-08). Цей файл описує **актуальний стан сервера** `display.itbells.app` і довідкові кроки його
> створення (перше розгортання **вже виконано**, це не інструкція першого встановлення для поточного сервера; з нуля за ним можна відтворити
> середовище). **Оновлення працюючого сервера до версії з платформою (суперадмінкою): `docs/UPGRADE_PLATFORM.md`.** Кроки 4–8 і 11 під час
> оновлення не повторюють. Розділ 14 нижче описує шляхи суперадмінки (`/admin/`) і кабінету закладу (`/organization/`) на тому ж домені (ADR 0027, R1.4c); старий кабінет із `/admin/` переїхав на `/organization/`. Перевірку заголовків (`curl -sI`) після оновлення робимо разом із замовником.
>
> Рішення власника: Node.js 22 LTS (крок 1 `UPGRADE_PLATFORM.md`); крок 3 нижче вже дає команди для Node 22 (на вже працюючому сервері Node міняють за `UPGRADE_PLATFORM.md`, не повторюючи цей крок). **`npm run db:seed` на продакшні не запускають** (крок 7 нижче був одноразовим при першому розгортанні).

VPS `185.185.82.41`, Ubuntu 24.04.5, FastPanel (`:8888`), перед сервером Cloudflare з **Origin-сертифікатом** (Let's Encrypt не потрібен).
Подробиці й пояснення: `deploy/README.md`, `deploy/cloudflare.md`. Пройдено на сервері 2026-12-08 (кроки 1, 3–11); кроки 2 (немає доступу до Cloudflare) і 12 (файрвол) не виконувались і **досі не виконані** (стан на 2026-12-11).

Правила:

- Усе виконуєте ви, під `root`, по одному блоку за раз. Помилка або результат не такий, як «Очікується»: зупиніться й надішліть вивід.
- **Не надсилайте** вміст `/etc/medtablo/medtablo.env`, приватні ключі, паролі. Команди з «Надішліть мені» секретів не виводять.
- Не розгортайте, не перезапускайте й не відкочуйте **під час повітряної тривоги**.
- MySQL-базу й PHP, які могла створити FastPanel, не чіпайте: МедТабло працює з PostgreSQL.

## 1. Огляд сервера (нічого не змінює)

```bash
cd /
grep PRETTY_NAME /etc/os-release; free -h; df -h /
ss -tlnp
ufw status verbose
node -v; command -v pg_lsclusters && pg_lsclusters
echo "порт SSH: ${SSH_CONNECTION##* }"
```

`node: command not found` тут нормально. Якщо Node уже стоїть і це не 20, або порт 5432 чи 3000 зайнятий: далі не йдіть.

**Надішліть мені:** увесь вивід.

## 2. Cloudflare (у браузері, зона `itbells.app`)

1. **DNS:** запис `A`, ім'я `display`, значення `185.185.82.41`, **Proxied** (помаранчева хмарка).
2. **SSL/TLS:** режим **Full (strict)**; Edge Certificates: Always Use HTTPS увімкнено, Minimum TLS 1.2.
   Якщо в зоні є інші сайти, задайте Full (strict) не для всієї зони, а через Rules -> Configuration Rules (Hostname = `display.itbells.app`).
3. **Network -> WebSockets:** увімкнено.
4. **Вимкніть** (вони вставляють скрипти, які блокує захист сайту): Rocket Loader, Email Address Obfuscation, Web Analytics, Zaraz.
   Bot Fight Mode і Browser Integrity Check поки вимкніть: можуть блокувати телевізори.
5. **Caching -> Cache Rules**, три правила (Edit expression):

   | Правило | Вираз | Дія |
   |---|---|---|
   | api-ws | `(http.host eq "display.itbells.app" and (starts_with(http.request.uri.path, "/api/") or starts_with(http.request.uri.path, "/ws")))` | Bypass cache |
   | pages | `(http.host eq "display.itbells.app" and http.request.uri.path in {"/" "/index.html" "/sw.js" "/sw-kill.js" "/manifest.webmanifest" "/admin" "/admin/" "/admin/index.html" "/organization" "/organization/" "/organization/index.html"} or (starts_with(http.request.uri.path, "/admin/") and not starts_with(http.request.uri.path, "/admin/assets/")) or (starts_with(http.request.uri.path, "/organization/") and not starts_with(http.request.uri.path, "/organization/assets/")))` | Bypass cache |
   | assets | `(http.host eq "display.itbells.app" and (starts_with(http.request.uri.path, "/assets/") or starts_with(http.request.uri.path, "/admin/assets/") or starts_with(http.request.uri.path, "/organization/assets/")))` | Eligible for cache, Edge TTL: use cache-control header |

6. **SSL/TLS -> Origin Server -> Create Certificate:** hostname `display.itbells.app`, формат PEM. Сторінку з сертифікатом і ключем не закривайте до кроку 8
   (ключ показують один раз; нікуди, крім FastPanel, його не вставляйте).

**Надішліть мені:** «зроблено» і що в зоні ще є (інші сайти), без сертифіката й ключа.

## 3. Пакети: PostgreSQL 16 і Node.js 22

`build-essential` і `python3` обов'язкові: готовий бінарник бібліотеки паролів (argon2) на Node 20 падав, тож вона збирається з коду під час розгортання (на Node 22 не перевірялось).

```bash
cd /
export DEBIAN_FRONTEND=noninteractive
apt-get update && apt-get install -y git curl ca-certificates openssl sudo build-essential python3 nano postgresql-16 postgresql-client-16
curl -fsSL https://deb.nodesource.com/setup_22.x -o /root/nodesource_setup.sh && bash /root/nodesource_setup.sh && apt-get install -y nodejs
```

```bash
node -v; pg_lsclusters; sudo -u postgres psql -Atc 'show listen_addresses'
```

Очікується: `v22.x`; кластер `16 main 5432 online`; `localhost`.

**Надішліть мені:** вивід другого блоку.

## 4. Користувач, база, секрети

Паролі й секрети генеруються на сервері одразу у файл і на екран не виводяться. Повторний запуск наявний файл не змінює.

```bash
adduser --system --group --home /opt/medtablo --shell /usr/sbin/nologin medtablo
install -d -m 755 -o medtablo -g medtablo /opt/medtablo
install -d -m 700 -o medtablo -g medtablo /var/backups/medtablo
install -d -m 755 /etc/medtablo
```

```bash
(
set -euo pipefail
f=/etc/medtablo/medtablo.env
if [ -s "$f" ]; then echo "$f уже є: нічого не змінюю"; exit 0; fi
sql() { sudo -u postgres psql -X -q -At -v ON_ERROR_STOP=1 "$@"; }
db_pass=$(openssl rand -hex 24)
verb=CREATE
if [ "$(sql -c "select 1 from pg_roles where rolname='medtablo'")" = 1 ]; then verb=ALTER; fi
printf "%s ROLE medtablo LOGIN PASSWORD '%s';\n" "$verb" "$db_pass" | sql
if [ "$(sql -c "select 1 from pg_database where datname='medtablo'")" != 1 ]; then sql -c 'CREATE DATABASE medtablo OWNER medtablo'; fi
sql -c 'REVOKE ALL ON DATABASE medtablo FROM PUBLIC'
session=$(openssl rand -hex 32)
queue=$(openssl rand -hex 32)
install -m 640 -o root -g medtablo /dev/null "$f"
cat > "$f" <<EOF
NODE_ENV=production
PORT=3000
HOST=127.0.0.1
DATABASE_URL=postgresql://medtablo:$db_pass@127.0.0.1:5432/medtablo
PUBLIC_URL=https://display.itbells.app
CORS_ORIGINS=
SESSION_SECRET=$session
QUEUE_KEY_SECRET=$queue
UKRAINEALARM_TOKEN=
CLOUDFLARE_MODE=true
EOF
echo "OK: $f створено"
)
```

Впишіть ключ Ukraine Alarm після `UKRAINEALARM_TOKEN=` (Ctrl+O, Enter, Ctrl+X). Тут же скопіюйте `QUEUE_KEY_SECRET` у менеджер паролів:
у бекапах бази його немає. Без ключа тривог розклад працює, а карта показує «Немає даних».

```bash
nano /etc/medtablo/medtablo.env
```

```bash
awk -F= '/^[A-Z]/ { print $1 ": " (length($2) ? "задано" : "порожньо") }' /etc/medtablo/medtablo.env
ls -l /etc/medtablo/medtablo.env
```

Очікується: порожнє лише `CORS_ORIGINS`; права `-rw-r----- root medtablo`.

**Надішліть мені:** вивід останнього блоку.

## 5. Ключ доступу до GitHub (лише читання) і клон

```bash
cd /
sudo -u medtablo -H install -d -m 700 /opt/medtablo/.ssh
sudo -u medtablo -H sh -c '[ -f /opt/medtablo/.ssh/id_ed25519 ] || ssh-keygen -q -t ed25519 -N "" -C medtablo-vps -f /opt/medtablo/.ssh/id_ed25519'
cat /opt/medtablo/.ssh/id_ed25519.pub
```

GitHub -> `KIller6234/medtablo` -> Settings -> Deploy keys -> Add deploy key: вставте виведений рядок, **Allow write access не вмикайте**.

```bash
sudo -u medtablo -H ssh -T git@github.com
```

Відбиток ED25519 має бути `SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU` (звірте з docs.github.com, «GitHub's SSH key fingerprints»), тоді `yes`.
Очікується `Hi KIller6234/medtablo! You've successfully authenticated, but GitHub does not provide shell access.`

```bash
sudo -u medtablo -H git clone --branch main git@github.com:KIller6234/medtablo.git /opt/medtablo/src
sudo -u medtablo -H git -C /opt/medtablo/src log -1 --oneline
ls /opt/medtablo/src/deploy/deploy.sh /opt/medtablo/src/apps/server/src/reset-password-cli.ts
```

Якщо `ls` пише `No such file`, у `main` стара версія: зупиніться.

**Надішліть мені:** вивід останнього блоку.

## 6. Перше розгортання

```bash
(
set -euo pipefail
tmp=/root/medtablo.sudoers.tmp
echo 'medtablo ALL=(root) NOPASSWD: /usr/bin/systemctl restart medtablo, /usr/bin/systemctl stop medtablo' > "$tmp"
visudo -cf "$tmp"
install -m 440 -o root -g root "$tmp" /etc/sudoers.d/medtablo
cp /opt/medtablo/src/deploy/medtablo.service /opt/medtablo/src/deploy/medtablo-backup.service /opt/medtablo/src/deploy/medtablo-backup.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable medtablo
)
```

```bash
cd / && sudo -u medtablo -H /opt/medtablo/src/deploy/deploy.sh --ref origin/main
```

Кілька хвилин. Очікується в кінці `розгорнуто: <час>-<коміт>, сервіс здоровий`.

**Надішліть мені:** останні 30 рядків; при помилці також `journalctl -u medtablo -n 50 --no-pager`.

## 7. Перший адміністратор і демо-дані

Придумайте тимчасовий пароль (від 10 символів); під час набору його не видно. У кроці 10 його заміните.

```bash
(
IFS= read -r -s -p "Пароль admin: " pw; echo
printf '%s\n' "$pw" | sudo -u medtablo -H sh -c 'cd /opt/medtablo/current && IFS= read -r SEED_ADMIN_PASSWORD && export SEED_ADMIN_PASSWORD && exec node --env-file=/etc/medtablo/medtablo.env --import tsx apps/server/src/seed-cli.ts'
)
```

Очікується `seed: done`.

**Надішліть мені:** цей рядок.

## 8. Сайт у FastPanel, сертифікат, nginx

Назви пунктів меню FastPanel я не перевіряв: якщо відрізняються, опишіть, що бачите.

1. FastPanel (`https://185.185.82.41:8888`): створіть сайт `display.itbells.app` (якщо вже є, використайте його). PHP і база не потрібні.
2. Сертифікати сайту -> додати **наявний** (власний) сертифікат: вставте certificate і private key з Cloudflare (крок 2.6). Увімкніть HTTPS і редирект з HTTP.
   Let's Encrypt не випускайте.
3. Зробіть копію того, що зараз є (потрібна для відкату). Шлях до файлів сайту: каталог користувача сайту в `fastpanel2-sites` (на прод-сервері `display_itbe_usr`), тому беремо через шаблон:

```bash
(
set -euo pipefail
cd /
B=/root/backup-nginx-$(date +%Y%m%d-%H%M)
mkdir -p "$B"
for f in /etc/nginx/fastpanel2-sites/*/display.itbells.app.includes /etc/nginx/fastpanel2-sites/*/display.itbells.app.conf; do
  [ -f "$f" ] || continue
  cp -a "$f" "$B/"
done
ls -l "$B"
echo "копія: $B"
)
```

Очікується два файли в копії (`.includes` і `.conf`). Запишіть назву каталогу копії: вона потрібна для відкату.

4. Зони `apk_upload` і `widget` (віджет для сайту, ADR 0040) оголосіть один раз у блоці `http` файлом нижче (інакше `nginx -t` падає з «zero size shared memory zone»); якщо файл уже є, команда його перезапише актуальним вмістом (при оновленні з версії без віджета це обов'язково зробити ДО заміни фрагмента сайту):

```bash
install -m 644 -o root -g root /opt/medtablo/current/deploy/nginx-zones.conf /etc/nginx/conf.d/medtablo-zones.conf
```

5. Поставте наш фрагмент для FastPanel (**`deploy/nginx-fastpanel.conf`**, не `nginx-site.conf`: той файл для чистого nginx без панелі і в панелі дає `nginx: [emerg] "gzip" directive is duplicate`) у файл, який належить root. Нічого не змінюйте всередині `/opt/medtablo`: nginx читає конфіг від root, а те дерево доступне для запису користувачу `medtablo`:

```bash
install -m 644 -o root -g root /opt/medtablo/current/deploy/nginx-fastpanel.conf /etc/nginx/medtablo-prod.conf
sudo -u nobody test -r /opt/medtablo/current/www/index.html && echo "статика читається"
```

6. Підключіть його через файл `.includes` сайту. **Основний конфіг сайту (`display.itbells.app.conf`) не редагуйте**: панель перегенерує його (13.12.2026 так зникла вставка, і сайт чотири доби віддавав 403), а `.includes` панель не чіпає. Панельні `location` теж не видаляйте: фрагмент написаний так, щоб працювати поряд із ними (`^~`/`=` перебивають панельний regex для статики, немає `gzip`, `location /` і `root`).

```bash
(
set -euo pipefail
cd /
shopt -s nullglob
files=(/etc/nginx/fastpanel2-sites/*/display.itbells.app.includes)
[ "${#files[@]}" -eq 1 ] || { echo "очікувався один файл .includes, знайдено: ${#files[@]}"; exit 1; }
INC="${files[0]}"
if grep -qF 'include /etc/nginx/medtablo-prod.conf;' "$INC"; then
  echo "рядок include уже є"
else
  # the leading newline protects a file that does not end with one
  printf '\ninclude /etc/nginx/medtablo-prod.conf;\n' >> "$INC"
fi
echo "--- $INC"; cat "$INC"
echo "--- порядок set/include у зведеній конфігурації"
nginx -T 2>/dev/null | grep -nE 'root_path|medtablo-prod' || true
nginx -t
)
```

   Очікується `syntax is ok` і `test is successful`; у виводі `nginx -T` рядок `set $root_path` панелі стоїть **раніше** за `include /etc/nginx/medtablo-prod.conf` (інакше панельний `set` перекриє наш; тоді надішліть мені вивід). Якщо `nginx -t` пише `directive is duplicate`: не видаляйте нічого в конфігурації панелі, а надішліть мені повний текст помилки.

7. Застосуйте:

```bash
nginx -t && systemctl reload nginx
curl -sI https://display.itbells.app/api/health | head -3
curl -sI https://display.itbells.app/ | head -3
```

   Очікується `HTTP/2 200` (`/api/health` і `/`).

**Відкат** (якщо після reload щось не так; підставте назву каталогу копії з пункту 3):

```bash
cp -a /root/backup-nginx-РРРРММДД-ГГХХ/display.itbells.app.includes /etc/nginx/fastpanel2-sites/*/display.itbells.app.includes
nginx -t && systemctl reload nginx
```

**Після будь-якої дії в панелі** (зміна налаштувань сайту, перевипуск сертифіката, оновлення панелі) перевірте, що підключення вціліло. Це та перевірка, якої не було 13.12:

```bash
grep -c 'medtablo-prod.conf' /etc/nginx/fastpanel2-sites/*/display.itbells.app.includes
curl -sI https://display.itbells.app/api/health | head -1
```

Очікується `1` і `HTTP/2 200`. Якщо рядка немає, додайте його командою пункту 6 і зробіть `nginx -t && systemctl reload nginx`. Чи переживає `.includes` перегенерацію панеллю, **не перевірено** (див. `docs/PROD_SURVEY_2026-12-17.md`); зовнішній моніторинг `/api/health` через публічну адресу потрібен незалежно від цього.

**Надішліть мені:** вивід пунктів 6 і 7.

## 9. Перевірка

```bash
systemctl is-active medtablo postgresql nginx
/opt/medtablo/current/deploy/healthcheck.sh
D=https://display.itbells.app
for p in / /sw.js /api/health; do echo "== $p"; curl -sI "$D$p" | grep -iE '^(HTTP|cache-control|cf-cache-status|content-security-policy|strict-transport)'; done
A=$(curl -s "$D/" | grep -oE '/assets/[^"]+\.js' | head -1); echo "== $A"; curl -sI "$D$A" | grep -iE '^(HTTP|cache-control|cf-cache-status)'
curl -sI "$D/" | grep -i content-security-policy | grep -q 'frame-src https:' && echo 'board CSP has frame-src https: (ADR 0029)' || echo 'FAIL: no frame-src https: on the board'
for p in /admin/ /organization/login; do echo "== $p"; curl -sI "$D$p" | grep -iE '^(HTTP|cache-control|cf-cache-status|content-security-policy|x-robots-tag|cross-origin-opener-policy)'; done
echo "== websocket"; curl -s -i --http1.1 --max-time 5 -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' "$D/ws/player" | head -1
```

Очікується:

| Що | Результат |
|---|---|
| `is-active` | три рядки `active` |
| healthcheck | `OK (...): {"status":"ok",...,"db":"ok"}` |
| `/`, `/sw.js` | `200`, `cache-control: no-cache`; CSP і HSTS по **одному** разу |
| `/api/health` | `200`, `cache-control: no-store`, `cf-cache-status: DYNAMIC` або `BYPASS` |
| `/assets/...js` | `cache-control: public, max-age=31536000, immutable` |
| admin | `200` |
| websocket | `HTTP/1.1 101 Switching Protocols` |

Віджет для сайту закладу (ADR 0040; `KEY` — ключ із вкладки «Віджет для сайту» кабінету, для ключа потрібна опція `widget`):

```bash
D=https://display.itbells.app; KEY=wk_...
curl -sI "$D/widget.js" | grep -iE '^(HTTP|content-type|cache-control|cross-origin-resource-policy|x-content-type-options)'
curl -sI "$D/widget/$KEY" | grep -iE '^(HTTP|content-security-policy|x-frame-options|cache-control|cf-cache-status)'
curl -sI "$D/api/widget/$KEY/schedule" | grep -iE '^(HTTP|cache-control|content-security-policy|x-frame-options|cf-cache-status)'
```

Очікується: `/widget.js` — `200`, `application/javascript`, `max-age=300`, `cross-origin-resource-policy: cross-origin`; `/widget/KEY` — `200`, **рівно одна** CSP з `frame-ancestors https://сайт-клініки` і **жодного** `x-frame-options` (інакше рамка на сайті буде порожньою), `no-cache`; дані — `200`, `max-age=60`, не `HIT` у Cloudflare. Решта шляхів і далі віддають `x-frame-options: DENY`.

`526` означає проблему з Origin-сертифікатом; `502` означає, що nginx не бачить застосунок.

Саме піднімається після падіння:

```bash
systemctl kill -s SIGKILL medtablo; sleep 45; systemctl is-active medtablo
```

Очікується `active`.

**Надішліть мені:** увесь вивід кроку.

## 10. Адмінка: пароль, область, екран

Кабінет закладу `https://display.itbells.app/organization/login`, логін `admin`:

1. «Змінити пароль» угорі праворуч. Для персоналу окремі облікові записи на вкладці «Користувачі».
2. Вкладка «Тривоги»: виберіть **свою область** (за потреби район чи громаду), «Зберегти». Сід ставить Київську. Перевірте, що стан зв'язку без помилки.
3. Замініть демо-назву, поверхи, укриття й лікарів на справжні.
4. На ПК біля табло відкрийте `https://display.itbells.app`, введіть код в адмінці. Змініть лікаря: табло оновиться за 5 с.
   Натисніть «Тест жовтий», потім «Відбій».
5. У «Журналі» IP має бути вашим, а не Cloudflare.

Забули пароль: `sudo -u medtablo node --env-file=/etc/medtablo/medtablo.env /opt/medtablo/current/apps/server/dist/reset-password.js admin`

**Надішліть мені:** що спрацювало, а що ні (скриншот без паролів).

## 11. Бекапи й пробне відновлення

```bash
systemctl enable --now medtablo-backup.timer
systemctl start medtablo-backup.service
systemctl list-timers medtablo-backup.timer --no-pager
ls -l /var/backups/medtablo
```

Пробне відновлення в окрему базу (робочу не чіпає):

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

Очікується: `застосованих міграцій = N` (N > 0), два однакові числа лікарів.

Бекапи лежать на тому самому сервері. Напишіть, куди їх копіювати назовні (перед копіюванням їх треба шифрувати).

**Надішліть мені:** вивід обох блоків.

## 12. Файрвол

Увага: `ufw enable` закриє **всі** інші порти (пошта, FTP, DNS). Якщо у виводі кроку 1 є потрібні вам служби, спершу напишіть мені.
Другу SSH-сесію відкрийте для перевірки, поточну не закривайте.

```bash
(
set -euo pipefail
p=${SSH_CONNECTION:-}; p=${p##* }
[[ $p =~ ^[0-9]+$ ]] || { echo "не визначив порт SSH: зупиніться"; exit 1; }
for port in "$p" 8888 80 443; do ufw allow "$port/tcp"; done
ufw show added
)
```

Якщо в списку є ваш порт SSH і 8888:

```bash
ufw enable
ufw status
```

**Рекомендовано (після того як крок 9 пройшов):** пускати на 80/443 лише Cloudflare, щоб сервер не відкривався напряму за IP.
Діє на всі сайти цього сервера.

```bash
(
set -euo pipefail
v4=$(curl -fsS https://www.cloudflare.com/ips-v4)
v6=$(curl -fsS https://www.cloudflare.com/ips-v6)
n=0
for c in $v4 $v6; do
  [[ $c =~ ^[0-9a-f.:]+/[0-9]+$ ]] || { echo "несподівана відповідь Cloudflare"; exit 1; }
  ufw allow proto tcp from "$c" to any port 80,443
  n=$((n + 1))
done
[ "$n" -ge 15 ] || { echo "замало діапазонів, старі правила лишаю"; exit 1; }
ufw delete allow 80/tcp
ufw delete allow 443/tcp
ufw status
)
```

Перевірка **з вашого комп'ютера** (не з сервера): `curl -k --max-time 8 --resolve display.itbells.app:443:185.185.82.41 https://display.itbells.app/api/health`
має закінчитися тайм-аутом, а `https://display.itbells.app/api/health` у браузері відкриватися.

Цього ще не досить проти чужих клієнтів Cloudflare: сервер за замовчуванням і секретний заголовок описані в `deploy/cloudflare.md`, розділ 4;
налаштуємо за виводом кроку 8. Також увімкніть 2FA у FastPanel і, коли перевірите вхід SSH за ключем, вимкніть вхід за паролем.

**Надішліть мені:** `ufw status` і результат перевірки.

## 13. Оновлення і відкат

Це звичайне оновлення без нових змінних і міграцій платформи. Для оновлення до версії з платформою користуйтесь `docs/UPGRADE_PLATFORM.md`.

Оновлення (після мого повідомлення, що `main` оновлено):

```bash
cd / && sudo -u medtablo -H /opt/medtablo/src/deploy/deploy.sh --ref origin/main
for f in medtablo.service medtablo-backup.service medtablo-backup.timer; do diff "/opt/medtablo/current/deploy/$f" "/etc/systemd/system/$f"; done
diff /opt/medtablo/current/deploy/nginx-fastpanel.conf /etc/nginx/medtablo-prod.conf
```

Порожні `diff`: нічого більше не треба. Є різниця: надішліть її мені. Після оновлення перезавантажте відкриті табло (F5).

Відкат коду на попередній реліз (невдале оновлення відкочується саме):

```bash
cd / && sudo -u medtablo -H /opt/medtablo/current/deploy/deploy.sh --rollback
```

Відкат не повертає базу. Якщо зіпсовані **дані** (втрачає все, що змінили після копії; спершу напишіть мені):

```bash
ls -t /var/backups/medtablo/*.dump | head
```

```bash
systemctl stop medtablo
sudo -u medtablo /opt/medtablo/current/deploy/restore.sh /var/backups/medtablo/ФАЙЛ.dump --production
systemctl start medtablo && /opt/medtablo/current/deploy/healthcheck.sh --retries 15
```

## 14. Суперадмінка і кабінет: шляхи на одному домені

Рішення власника 2026-12-11 (ADR 0027): окремого піддомену немає. Усе на `https://display.itbells.app`: суперадмінка `/admin/` (API `/api/platform`),
кабінет закладу `/organization/login` і `/organization/<slug|uuid>`. Шляхи задають `SUPERADMIN_BASE_PATH=/admin` і `CABINET_BASE_PATH=/organization` у
`/etc/medtablo/medtablo.env`; `PLATFORM_ORIGINS` = `CABINET_ORIGIN` = `https://display.itbells.app`. Повний порядок, переїзд кабінету зі старого `/admin/` і відкат: `docs/UPGRADE_PLATFORM.md`.

- **Новий сайт у FastPanel, DNS і сертифікат не потрібні:** діє наявний сайт `display.itbells.app`. Наш фрагмент для FastPanel `/etc/nginx/medtablo-prod.conf` (з `deploy/nginx-fastpanel.conf`, підключений через `.includes` сайту, крок 8) отримує два `location`
  (`/admin/` для збірки суперадмінки, `/organization/` для збірки кабінету, кожен зі своїм `try_files` на власний `index.html`) і проксіює `/api/` на Node (`127.0.0.1:3000`);
  окремі `location` для APK (`POST /api/platform/apk/releases`: тіло до 95 МБ без буферизації; `/api/android/apk/`: без буферизації) лишаються.
- **CSP** береться з фрагмента (R1.4e: `default-src 'self'`, лише свої скрипти й стилі, без `unsafe-inline`; єдиний `https:` це `frame-src https:` для блоку зі сторінкою сайту закладу (ADR 0029, лише політика табло, зони `/admin/` і `/organization/` його не мають), `frame-ancestors 'none'`; той самий рядок, що `boardCsp()` у `apps/server/src/security-headers.ts`). Не додавайте веб-шрифти чи зовнішні стилі з інших доменів: політика їх заблокує. Після відкриття перегляньте консоль браузера на порушення CSP; у Chromium перевірено тестом `e2e/csp-board.spec.ts`, на сервері не перевірено. `curl -sI https://<домен>/ | grep -i content-security` має показати один рядок політики.
- **Cloudflare:** правила для `display.itbells.app` діють для обох шляхів; перевірте `curl -sI` для `/admin/` і `/organization/` (`cf-cache-status` не `HIT` для `index.html`); Rocket Loader, Email Obfuscation, Web Analytics вимкнені; rate limiting для `POST /api/platform/apk/releases`. Усі правила, що згадують шлях `/admin/`, переглянути: тепер це суперадмінка.
- **Перед зміною nginx:** зону `apk_upload` оголосіть у блоці `http` файлом `deploy/nginx-zones.conf` (`/etc/nginx/conf.d/medtablo-zones.conf`, див. `deploy/README.md`, розд. 7), інакше `nginx -t` падає.

Перевірено локально: `nginx -t` і живі запити до тимчасового nginx із конфігом, що відтворює панельний блок сайту (`tests/deploy-nginx-fastpanel.test.ts`). Не перевірено на сервері: що `.includes` переживає перегенерацію панеллю, заголовки за Cloudflare, `try_files` для двох застосунків.
