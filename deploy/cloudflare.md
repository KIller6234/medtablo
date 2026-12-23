# Cloudflare перед МедТабло (завдання 3.4a)

> Статус: код і тести перевірено локально; панель Cloudflare, правила кешу та `/ws` НЕ перевірені на справжньому домені. Після налаштування
> пройдіть розділ «Перевірка» і запишіть розбіжності.

Схема: браузер -> Cloudflare (проксі, помаранчева хмарка) -> nginx FastPanel (HTTPS) -> Node.js `127.0.0.1:3000`.

## 1. Як сервер визначає IP клієнта

Одна функція `createClientIpResolver` (`apps/server/src/client-ip.ts`) для всього: ліміти запитів (`/api/auth/*`, сполучення екранів),
журнал змін (audit), записи про вхід, логи запитів.

- `trustProxy: 'loopback'` у продакшені: Fastify довіряє лише nginx на цьому ж вузлі. `req.ip` = адреса, яку nginx бачить як `$remote_addr`
  (за Cloudflare це адреса вузла Cloudflare).
- `CLOUDFLARE_MODE=true`: якщо `req.ip` входить у діапазони Cloudflare (`apps/server/src/cloudflare-ranges.ts`), береться заголовок
  `CF-Connecting-IP`. Якщо заголовок відсутній або не є адресою, лишається `req.ip`.
- Заголовок з будь-якої іншої адреси ігнорується (захист від підробки). У розробці та без Cloudflare `CLOUDFLARE_MODE` не вмикайте.
- Список діапазонів статичний, у коді, з датою (`CLOUDFLARE_LIST_REVISION`). Мережевих запитів за списком під час роботи немає. Оновлення:
  відкрийте https://www.cloudflare.com/ips-v4 та https://www.cloudflare.com/ips-v6, порівняйте зі списком, оновіть
  `cloudflare-ranges.ts` (і правила файрвола, розділ 4), запустіть `npm test`. Тимчасово список можна замінити змінною
  `CLOUDFLARE_CIDRS` (через кому) без нового релізу.
- nginx: `proxy_set_header X-Forwarded-For $remote_addr` (вже є у `nginx-site.conf`; заголовок `CF-Connecting-IP` nginx передає далі сам).
  Модуль `real_ip` для Cloudflare у nginx не вмикайте: тримайте одну схему.

## 2. Налаштування Cloudflare

| Розділ                       | Значення                                                                                                                                                  | Чому                                                                                                                                                   |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| SSL/TLS -> Overview          | **Full (strict)**                                                                                                                                         | Cloudflare перевіряє сертифікат на VPS (Cloudflare Origin CA або Let's Encrypt у FastPanel); «Flexible» дає незашифрований відрізок і цикли редиректів |
| SSL/TLS -> Edge Certificates | Always Use HTTPS: увімкнено; Minimum TLS 1.2                                                                                                              | HSTS уже віддає сервер (nginx), другий HSTS у Cloudflare не вмикайте                                                                                   |
| Speed -> Optimization        | **Rocket Loader: вимкнено**                                                                                                                               | вставляє свій скрипт, CSP `script-src 'self'` його блокує                                                                                              |
| Analytics -> Web Analytics   | **вимкнено** (без автоматичного JS-beacon)                                                                                                                | beacon завантажується з чужого домену, CSP блокує, помилки в консолі                                                                                   |
| Scrape Shield                | **Email Address Obfuscation: вимкнено**                                                                                                                   | вставляє скрипт `email-decode.min.js`                                                                                                                  |
| Speed -> Optimization        | Auto Minify не потрібен; Mirage, Polish: вимкнено                                                                                                         | змінюють відповіді                                                                                                                                     |
| Network                      | **WebSockets: увімкнено**                                                                                                                                 | потрібно для `/ws`                                                                                                                                     |
| Security                     | Bot Fight Mode і Browser Integrity Check можуть блокувати телевізійні WebView/плеєр: спершу вимкніть для `/api/player/*`, перевірте на справжньому екрані |                                                                                                                                                        |

Перевірте також, що в Cloudflare не вмикається «Cloudflare Zaraz» та «Page Shield», які вставляють скрипти.

## 3. Правила кешу (Rules -> Cache Rules, у порядку зверху вниз)

1. Bypass cache, коли шлях починається з `/api/` або дорівнює `/ws`: вираз
   `(starts_with(http.request.uri.path, "/api/")) or (http.request.uri.path eq "/ws")`.
   Виняток за задумом: `/api/player/logo/<адреса>` (логотип закладу, ADR 0016) віддається з `Cache-Control: public, max-age=31536000, immutable`
   (адреса змінюється разом із вмістом); його кешують лише браузер і service worker табло, а Cloudflare його не кешує (правило Bypass діє на весь `/api/`).
2. Bypass cache для HTML і Service Worker усіх трьох частин одного origin (ADR 0027: табло `/`, суперадмінка `/admin/`, кабінет `/organization/`):
   `(http.request.uri.path in {"/" "/index.html" "/sw.js" "/sw-kill.js" "/manifest.webmanifest"}) or (http.request.uri.path in {"/admin" "/admin/" "/admin/index.html" "/organization" "/organization/" "/organization/index.html"})`.
   Це лише точні шляхи. Але HTML віддається і за іншими адресами: `/admin/<будь-який клієнтський маршрут>` і `/organization/login`, `/organization/<slug|uuid>`,
   `/organization/impersonate` nginx повертає як `index.html` (запасний `try_files`). Cloudflare за замовчуванням кешує за розширенням файлу, а ці адреси без розширення,
   тож HTML вони не кешують; однак НЕ вмикайте правило «Cache Everything» ні для якого шляху цього домену. Щоб не покладатися на замовчування, додайте правило
   «Bypass cache» і для всього, що не є ассетом: `(starts_with(http.request.uri.path, "/admin/") and not starts_with(http.request.uri.path, "/admin/assets/")) or (starts_with(http.request.uri.path, "/organization/") and not starts_with(http.request.uri.path, "/organization/assets/"))`
   (регулярні вирази `matches` на безкоштовному плані недоступні, тому такий запис). Для цих адрес nginx віддає `Cache-Control: no-store` (`index.html`) або `no-cache` (решта файлів зони).
3. Eligible for cache, Edge TTL «Use cache-control header from origin» (`Respect origin`) лише для хешованих ассетів:
   `(starts_with(http.request.uri.path, "/assets/")) or (starts_with(http.request.uri.path, "/admin/assets/")) or (starts_with(http.request.uri.path, "/organization/assets/"))`.
   Файли з хешем у назві віддаються з `Cache-Control: public, max-age=31536000, immutable` (nginx), тож безпечно. Правила 1 і 2 стоять вище за 3 і мають пріоритет.
   **Старі адреси:** до переїзду `/admin/assets/…` були ассетами кабінету. Cloudflare міг закешувати їх на рік. Після оновлення (ADR 0027) там інша збірка
   з іншими хешами, тому старі файли не підміняються; але одразу після оновлення виконайте «Caching → Configuration → Purge Everything» (або Custom Purge за префіксами `/admin/` і `/organization/`),
   щоб ніхто не отримав старий HTML кабінету за адресою суперадмінки.

**Заголовки зон.** Cloudflare не змінює і не додає заголовки безпеки зон (CSP, `X-Robots-Tag`, `Cross-Origin-Opener-Policy`, HSTS): їх ставить nginx (`deploy/nginx-site.conf`) і сервер.
Не вмикайте в Cloudflare правила Transform Rules (Modify Response Header), що додають свою CSP, і Managed Transforms «Add security headers»: двох CSP одночасно не повинно бути
(діє перетин політик, помилки важко знайти).

**Політика табло навмисно має `frame-src https:`** (блок зі сторінкою сайту закладу, ADR 0029): Cloudflare її не змінює, змін у Cloudflare не потрібно, чужа сторінка вантажиться в браузері напряму з її сайту. Не додавайте правил, що обрізають або замінюють CSP.

**Рекомендації без дій у коді (nonce і WAF):**

- Nonce для CSP не потрібен: обидві SPA не мають вбудованих скриптів і стилів, політика `script-src 'self'; style-src 'self'` достатня, Cloudflare нічого не вставляє
  (Rocket Loader, Web Analytics, Zaraz, Page Shield вимкнені, розділ 2). Якщо колись знадобиться вставка скрипта на краю, робіть це через nonce на сервері, а не через `unsafe-inline`.
- WAF: правило Rate limiting для `POST /api/platform/auth/*` і `POST /api/auth/*` (наприклад, 20 запитів за хвилину з однієї IP, дія Block на 10 хв) поверх лімітів застосунку;
  окреме правило для `POST /api/platform/apk/releases` (до 6 запитів на хвилину). Не додавайте виняток «Skip» для `/admin/*`.
- Для `/admin/*` (суперадмінка) за бажанням: Cloudflare Access або WAF-правило «Challenge» для країн, звідки ніхто не працює. Це додатково, TOTP усе одно обов'язковий.
- Не увімкнюйте «Always Online» і «Cache Everything» для цього домену (віддали б застарілу сторінку суперадмінки чи кабінету).
- Публічний API розкладу (ADR 0043): додайте правило Rate limiting Cloudflare на `/api/public/v1/*` (наприклад, 60 запитів за хвилину на IP) і не вмикайте «Cache Everything» для `/api/public/*`: відповіді залежать від ключа й віддаються з `no-store`.
  **Фактичний стан (2026-12-23):** на плані Free доступне одне правило rate limiting, тому `/api/public/v1/` додано в те саме правило `medtablo-login`
  (вирази `/api/auth/`, `/api/platform/auth/`, `/api/public/v1/`; ліміт 20 запитів за 10 с з однієї IP; на Free блокування триває лише ~10 с). Перевірено циклом із 80 запитів: після порогу відповіді 429.
  Ліміт спільний: надмірні запити до API з тієї ж IP на мить блокують і вхід. Основний захист входу лишається в застосунку (блокування акаунта на 5 хв після 5 невдалих спроб).

Походження цих значень: nginx (`nginx-site.conf`) віддає `no-cache` для `index.html` і `sw.js` табло, `no-store` для `/admin/index.html` і `/organization/index.html`; сервер Node.js віддає `Cache-Control: no-store`
для всіх `/api/*` (хук `onSend` у `app.ts`, тест у `app.test.ts`). Cloudflare за замовчуванням кешує за розширенням (`.js`, `.css`), а не `.html`,
тому правило 2 для `sw.js` обов'язкове: застарілий Service Worker на екранах лікарні небезпечний.

**Віджет для сайту закладу (ADR 0040).** `/widget.js` Cloudflare може кешувати за `Cache-Control` джерела (`max-age=300`): після
релізу стара версія завантажувача живе до 5 хвилин, це допустимо (зміни в ньому лише сумісні). `/widget/*` і `/api/widget/*` —
**Bypass cache** (друге вже входить у правило `/api/`; для першого додайте `starts_with(http.request.uri.path, "/widget/")` до правила 1):
список дозволених сайтів у заголовку мусить змінюватись одразу. Додайте правило WAF Rate limiting для шляхів `/widget/` і
`/api/widget/` (наприклад, 120 запитів за хвилину з однієї IP, дія Block на 1 хв): nginx бачить лише адреси Cloudflare, тож його
ліміт грубий; точні ліміти (60/хв на адресу, 300/хв на ключ) рахує застосунок за `CF-Connecting-IP`. Rocket Loader і
Email Obfuscation лишаються вимкненими: політика сторінки віджета їх заблокувала б.

## 4. Закрити джерело від прямого доступу (ОБОВ'ЯЗКОВО, усе нижче разом)

> Статус: цей чекліст НЕ перевірено на реальному VPS (на `display.itbells.app` кроки закриття origin ще не виконано). Не вважайте джерело захищеним, доки не пройдено всі пункти й перевірки з розділу 6.

Адреса з діапазону Cloudflare не є автентифікацією: будь-який інший клієнт Cloudflare (власна зона чи Worker) може звернутися до вашого IP
з адреси Cloudflare й надіслати довільний `CF-Connecting-IP`. Тому потрібні всі чотири пункти:

1. Файрвол: 80 і 443 приймають лише діапазони Cloudflare (`ufw allow from <CIDR> to any port 443 proto tcp` для кожного діапазону, те саме для 80,
   потім `ufw deny 443`, `ufw deny 80`; SSH окремо за ключем).
2. Authenticated Origin Pulls (mTLS): у Cloudflare SSL/TLS -> Origin Server -> Authenticated Origin Pulls увімкнути; в nginx
   `ssl_client_certificate /etc/ssl/cloudflare-origin-pull-ca.pem; ssl_verify_client on;`. Альтернатива, якщо FastPanel не дає mTLS: секретний заголовок,
   який Cloudflare додає правилом Transform Rules (Modify Request Header, `X-Origin-Secret: <довгий випадковий рядок>`), а nginx перевіряє
   (`if ($http_x_origin_secret != "...") { return 444; }`; значення не комітити).
3. Сервер за замовчуванням (`default_server`) повертає 444 для невідомого `Host`, щоб прямий доступ за IP чи з чужим доменом нічого не віддавав.
4. Порти 3000 і 5432 назовні закриті.

Зауваження до пункту 2: спільний сертифікат Authenticated Origin Pulls доводить лише, що запит прийшов від Cloudflare, а не саме з вашої
зони. Від чужих зон захищає секретний заголовок або власний сертифікат AOP.

Без пунктів 1-3 заголовок `CF-Connecting-IP` вважайте підробленим.

## 5. WebSocket `/ws` і heartbeat

- У Cloudflare WebSockets увімкнені за замовчуванням (Network -> WebSockets: On); окремого правила не треба. `/ws` і `/api/*` не кешуються (правило Bypass cache, розділ 3).
- Cloudflare розриває з'єднання, яке мовчить довше за ~100 с. Сервер надсилає застосунковий `tick` кожні 25 с і протокольний ping (ADR 0012, поправки 51-54), тож
  простій ніколи не сягає 100 с. Клієнтський watchdog табло: 70 с без жодного повідомлення -> перепідключення з backoff.
- nginx: `proxy_read_timeout`/`proxy_send_timeout` 120 с (було 1 год), `proxy_buffering off`, `client_header_timeout`/`client_body_timeout` 15 с (захист від повільних заголовків).
- Реальна IP клієнта: лише додаток, з `CF-Connecting-IP` за умови, що peer входить у діапазони Cloudflare (розділ 1). Ліміт 300 живих з'єднань на IP тримає додаток;
  nginx `limit_conn` за `$remote_addr` бачив би лише адреси Cloudflare, тому за замовчуванням вимкнений (приклад грубого ліміту є коментарем у `nginx-site.conf`).

**Один процес Node.** Реєстр realtime (з'єднання, розсилка змін) живе в пам'яті процесу. Запускайте рівно ОДИН екземпляр: без PM2 cluster mode
(`instances` > 1, `exec_mode: 'cluster'`), без другого upstream в nginx, доки не додано спільну шину (Redis або Postgres LISTEN/NOTIFY). Інакше зміна в адмінці дійде лише до частини екранів.

Що перевірити після розгортання (НЕ перевірено на справжньому домені):

```bash
# Потрібен wscat (npm i -g wscat) або браузерна консоль. Без cookie/токена сервер може закрити сокет сам: дивіться причину закриття.
wscat -c wss://your-domain.com/ws/player
```

1. Відкрийте табло на реальному екрані, нічого не міняйте 5 хв: сокет лишається відкритим (DevTools -> Network -> WS: кадри `tick` приблизно кожні 25 с, без закриття).
2. Змініть лікаря в адмінці: на табло зміна з'являється до 5 с.
3. `curl -sI https://your-domain.com/api/health | grep -i cf-cache-status` дає DYNAMIC або BYPASS.
4. `journalctl -u medtablo -n 50`: немає частих перепідключень (code 1006 щохвилини означає обрив на проксі).

## 6. Перевірка (виконайте після налаштування, підставте домен)

```bash
D=https://your-domain.com
# Адмінка/табло: HSTS, CSP, no-cache
curl -sI $D/index.html | grep -iE "^(HTTP|content-security-policy|strict-transport-security|cache-control|cf-cache-status|expires)"
curl -sI $D/sw.js      | grep -iE "^(HTTP|cache-control|cf-cache-status)"
# Суперадмінка і кабінет: no-store, власна CSP без unsafe-inline, noindex, COOP, не HIT
for P in /admin/ /organization/login; do
  echo "== $P"
  curl -sI $D$P | grep -iE "^(HTTP|cache-control|content-security-policy|x-robots-tag|cross-origin-opener-policy|cf-cache-status)"
done
# /api/platform: одна CSP (від сервера), no-store
curl -sI $D/api/platform/auth/me | grep -iE "^(HTTP|content-security-policy|x-robots-tag|cache-control|cf-cache-status)"
# API: no-store, CF не кешує (cf-cache-status: DYNAMIC або BYPASS)
curl -sI $D/api/health | grep -iE "^(HTTP|content-security-policy|strict-transport-security|cache-control|cf-cache-status)"
# Хешовані ассети: public, max-age=31536000, immutable (другий запит: cf-cache-status: HIT)
A=$(curl -s $D/index.html | grep -oE '/assets/[^"]+\.js' | head -1)
curl -sI $D$A | grep -iE "^(HTTP|cache-control|cf-cache-status)"; curl -sI $D$A | grep -i cf-cache-status
# Не має бути жодного скрипта Cloudflare в HTML
curl -s $D/ | grep -iE "rocket|beacon.min.js|email-decode|cloudflareinsights" || echo "OK: no injected scripts"
```

Очікується: `Cache-Control: no-store` для `/api/health`; `no-cache` для `index.html` і `sw.js`; `immutable` для `/assets/*`;
по одному заголовку CSP і HSTS (не двічі); в консолі браузера немає помилок CSP. Після входу в адмінку перевірте в «Журналі»,
що поле IP показує вашу реальну адресу, а не адресу Cloudflare (`104.x`, `172.64-71.x`, `162.158.x`).

Не вмикайте Cache Everything для `/api/*`; відповіді `/api/player/logo/*` (логотип і фон табло) віддаються `immutable` на рік, тож видалена картинка може жити в кеші Cloudflare і браузерів, доки не мине строк.
