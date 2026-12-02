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

| Розділ                       | Значення                                                                                                                                                  | Чому                                                                                                                          |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| SSL/TLS -> Overview          | **Full (strict)**                                                                                                                                         | Cloudflare перевіряє сертифікат на VPS (Let's Encrypt у FastPanel); «Flexible» дає незашифрований відрізок і цикли редиректів |
| SSL/TLS -> Edge Certificates | Always Use HTTPS: увімкнено; Minimum TLS 1.2                                                                                                              | HSTS уже віддає сервер (nginx), другий HSTS у Cloudflare не вмикайте                                                          |
| Speed -> Optimization        | **Rocket Loader: вимкнено**                                                                                                                               | вставляє свій скрипт, CSP `script-src 'self'` його блокує                                                                     |
| Analytics -> Web Analytics   | **вимкнено** (без автоматичного JS-beacon)                                                                                                                | beacon завантажується з чужого домену, CSP блокує, помилки в консолі                                                          |
| Scrape Shield                | **Email Address Obfuscation: вимкнено**                                                                                                                   | вставляє скрипт `email-decode.min.js`                                                                                         |
| Speed -> Optimization        | Auto Minify не потрібен; Mirage, Polish: вимкнено                                                                                                         | змінюють відповіді                                                                                                            |
| Network                      | **WebSockets: увімкнено**                                                                                                                                 | потрібно для `/ws`                                                                                                            |
| Security                     | Bot Fight Mode і Browser Integrity Check можуть блокувати телевізійні WebView/плеєр: спершу вимкніть для `/api/player/*`, перевірте на справжньому екрані |                                                                                                                               |

Перевірте також, що в Cloudflare не вмикається «Cloudflare Zaraz» та «Page Shield», які вставляють скрипти.

## 3. Правила кешу (Rules -> Cache Rules, у порядку зверху вниз)

1. Bypass cache, коли шлях починається з `/api/` або дорівнює `/ws`: вираз
   `(starts_with(http.request.uri.path, "/api/")) or (http.request.uri.path eq "/ws")`.
2. Bypass cache, коли шлях дорівнює `/index.html`, `/sw.js`, `/admin/index.html`, або `/` чи `/admin/` (сторінка входу):
   `(http.request.uri.path in {"/" "/index.html" "/sw.js" "/admin/" "/admin/index.html" "/manifest.webmanifest"})`.
3. Eligible for cache, Edge TTL «Use cache-control header from origin» (`Respect origin`): шлях збігається з `^/(admin/)?assets/`.
   Файли з хешем у назві віддаються з `Cache-Control: public, max-age=31536000, immutable` (nginx), тож безпечно.

Походження цих значень: nginx (`nginx-site.conf`) віддає `no-cache` для `index.html`, `sw.js`; сервер Node.js віддає `Cache-Control: no-store`
для всіх `/api/*` (хук `onSend` у `app.ts`, тест у `app.test.ts`). Cloudflare за замовчуванням кешує за розширенням (`.js`, `.css`), а не `.html`,
тому правило 2 для `sw.js` обов'язкове: застарілий Service Worker на екранах лікарні небезпечний.

## 4. Закрити джерело від прямого доступу (ОБОВ'ЯЗКОВО, усе нижче разом)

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

Без пунктів 1-3 заголовок `CF-Connecting-IP` вважайте підробленим.

## 5. WebSocket `/ws` і heartbeat

WebSocket з'явиться в завданні 5.1; тут лише вимоги. Cloudflare розриває з'єднання, яке мовчить довше за ~100 с; nginx `proxy_read_timeout 1h`.
Клієнт і сервер обмінюються ping/pong **не рідше ніж раз на 30 с**; сервер закриває з'єднання, якщо pong не прийшов за 2 інтервали.
Блок `/ws` у `nginx-site.conf` уже налаштований. Під час 5.1 перевірте через Cloudflare, що з'єднання живе > 5 хв без трафіку.

## 6. Перевірка (виконайте після налаштування, підставте домен)

```bash
D=https://your-domain.com
# Адмінка/табло: HSTS, CSP, no-cache
curl -sI $D/index.html | grep -iE "^(HTTP|content-security-policy|strict-transport-security|cache-control|cf-cache-status|expires)"
curl -sI $D/sw.js      | grep -iE "^(HTTP|cache-control|cf-cache-status)"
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
