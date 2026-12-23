# Захист і доводка сервера display.itbells.app

Для власника сервера (VPS `vmi2940005`). Усі команди виконуєте ви на сервері під `root`, **по одному блоку**. Читайте вивід кожного кроку й не йдіть далі, якщо він не збігається з «Очікується». Секретів у виводі команд немає; значення змінних і паролі нікому не надсилайте.

Розділи 1-5 **незалежні**: можна робити в будь-якому порядку й окремо, кожен має власний «Відкат». Рекомендований порядок: 4 (перевірка копій), 5 (копія ключа), 3 (пошта), 2 (юніт), 1 (ufw, найризикованіший).

Що вже відомо: Ubuntu 24.04, FastPanel, nginx під FastPanel, Cloudflare перед сервером, PostgreSQL 16 лише на `127.0.0.1`, сервіс `medtablo` (користувач `medtablo`), змінні в `/etc/medtablo/medtablo.env`. Вхід SSH за паролем лишаємо (рішення власника). На сервері потрібні пошта й FTP.

**Чого тут немає:** відновлення на бойову базу (лише за окремою інструкцією, `deploy/README.md`, «Відновлення прод-бази після аварії»); налаштування Cloudflare (`deploy/cloudflare.md`).

## 0. Перед початком

- [ ] Немає повітряної тривоги й найближчу годину її не очікується (розділи 1 і 2 торкаються мережі або перезапускають сервіс).
- [ ] Є доступ до консолі VPS у кабінеті Contabo (VNC/serial): це запасний вхід, якщо щось піде не так із файрволом.
- [ ] Під рукою FastPanel, Cloudflare і панель поштового хостингу.
- [ ] Свіжа резервна копія:

```bash
cd /
sudo -u medtablo /opt/medtablo/current/deploy/backup.sh predeploy
ls -lt /var/backups/medtablo | head -5
```

Очікується `готово: <N> байт, контрольна сума записана` і свіжий файл.

## 1. Файрвол ufw

Зараз `ufw` **не ввімкнено**. Команда `ufw enable` закриває все, що не дозволено явно, а на сервері є SSH, веб, пошта й FTP.

> **Ризик:** помилка тут може відрізати вас від сервера. Тому: спершу дозволи, потім `enable`, при відкритій **другій** сесії SSH. Запасний вхід: консоль Contabo.

### 1.1. Що реально слухає на сервері

```bash
ss -tlnp | awk 'NR==1 || /LISTEN/' | sort -k4
```

У колонці «Local Address:Port» дивіться порти й те, хто слухає (колонка Process):

| Адреса | Що це | Дія |
|---|---|---|
| `0.0.0.0:22` або `*:22` (sshd) | SSH. **Перевірте номер порту: він може бути не 22** | дозволити |
| `0.0.0.0:80`, `0.0.0.0:443` (nginx) | веб | дозволити |
| `:25`, `:465`, `:587` (exim/postfix/dovecot) | пошта: тільки якщо **цей сервер** сам приймає/надсилає пошту | дозволити лише потрібні |
| `:110`, `:143`, `:993`, `:995` | читання пошти (POP3/IMAP) | лише потрібні |
| `:21` (FTP) і діапазон пасивних портів | FTP | див. нижче |
| `0.0.0.0:8888` (FastPanel) | панель | **не відкривати всім**, див. 1.3 |
| `127.0.0.1:5432`, `127.0.0.1:3000` | PostgreSQL, Node | **не відкривати** (і так лише локально) |

Важливо:

- Якщо пошта МедТабло йде через зовнішній `mail.adm.tools` (порт 465), то **вхідний** порт 465 на цьому сервері не потрібен: вихідні з'єднання ufw не блокує (за замовчуванням дозволено все вихідне).
- Відкривайте тільки те, що бачите в списку `ss` і що вам справді потрібно. Не слухає нічого на порту: відкривати його немає сенсу.
- FTP: окрім порту 21 потрібен діапазон **пасивних** портів. Подивіться його в налаштуваннях FTP-сервера (у FastPanel або конфіг `proftpd`/`pure-ftpd`; шукайте `PassivePorts`/`PassivePortRange`). Якщо діапазону не знайдете, **напишіть мені до `ufw enable`**: без нього FTP підключається, але списки каталогів не відкриваються. Скористайтеся SFTP (порт SSH), якщо FTP не обов'язковий: це простіше й безпечніше.
- Якщо на сервері є Docker, він додає власні правила в `iptables` і опубліковані порти контейнерів **обходять** ufw. Перевірте: `docker ps 2>/dev/null` (команда не знайдена чи порожньо: Docker немає, пункт неактуальний).

### 1.2. Дозволи (ще БЕЗ ввімкнення)

Підставте **свій** порт SSH у першому рядку (за замовчуванням 22). Решту рядків додавайте лише ті, що потрібні за таблицею вище.

```bash
SSH_PORT=22
ufw allow "$SSH_PORT/tcp" comment 'ssh'
ufw allow 80/tcp comment 'http'
ufw allow 443/tcp comment 'https'
# Приклади, розкоментуйте лише потрібні вам:
# ufw allow 25/tcp  comment 'smtp'
# ufw allow 465/tcp comment 'smtps'
# ufw allow 587/tcp comment 'submission'
# ufw allow 993/tcp comment 'imaps'
# ufw allow 21/tcp  comment 'ftp'
# ufw allow 40000:40100/tcp comment 'ftp passive (ваш діапазон!)'
ufw status verbose
```

Очікується: `Status: inactive` і нижче «Default: deny (incoming), allow (outgoing)» або схоже (правила з'являться в списку після ввімкнення).

### 1.3. Панель FastPanel (порт 8888)

Найкраще: дозволити тільки з вашої постійної адреси (дізнайтеся свою IP на комп'ютері, наприклад на сторінці 2ip.ua):

```bash
ufw allow from <ВАША_IP> to any port 8888 proto tcp comment 'fastpanel'
```

Якщо IP у вас змінюється, не відкривайте 8888 зовсім і заходьте на панель через SSH-тунель: `ssh -L 8888:127.0.0.1:8888 root@<адреса сервера>`, далі в браузері `https://127.0.0.1:8888`. Не додавайте `ufw allow 8888` для всіх: панель з правами root у відкритому інтернеті найбільш приваблива ціль.

### 1.4. Друга сесія SSH і ввімкнення

1. **Не закриваючи** поточне вікно, відкрийте **друге** вікно SSH до сервера й залиште його відкритим.
2. У першому вікні:

```bash
ufw enable
ufw status verbose
```

Підтвердьте `y`. Очікується `Status: active` і у списку ваші дозволи для SSH, 80, 443 та інших, що додали.

3. Перевірте **ще одне нове** підключення SSH із третього вікна. Якщо воно пройшло, усе гаразд. Якщо ні: у другому вікні виконайте `ufw disable` (див. «Відкат»), перегляньте порт SSH у `ss -tlnp`.
4. Перевірте сайт і службу:

```bash
/opt/medtablo/current/deploy/healthcheck.sh
curl -s -o /dev/null -w '%{http_code}\n' https://display.itbells.app/api/health
```

Очікується `200`. Пошту й FTP перевірте тим, як ви ними користуєтесь (тестовий лист із суперадмінки, вхід по FTP).

### 1.5. Перевірка ззовні

З **вашого комп'ютера** (не з сервера). Якщо `nmap` немає: `sudo apt install nmap` (Linux) або nmap.org (Windows). Скануйте тільки свій сервер:

```bash
nmap -Pn -p 21,22,25,80,443,465,587,993,3000,5432,8888 185.185.82.41
```

Очікується: `open` лише для портів, які ви дозволили; `5432`, `3000`, `8888` (якщо обмежували за IP) мають бути `filtered` або `closed`. Якщо `5432` open: **негайно** повідомте, база не повинна бути видна назовні.

### 1.6. Необов'язково: 80/443 лише для Cloudflare

Після цього прямий доступ за IP сервера в обхід Cloudflare перестане працювати. Це частина закриття джерела (`deploy/cloudflare.md`, розділ 4), яке ще **не перевірено на цьому сервері**.

Ризики:

- діапазони Cloudflare змінюються (рідко); якщо їх не оновлювати, частина відвідувачів раптом втратить доступ;
- якщо вимкнете проксі Cloudflare (режим «DNS only») або FastPanel випускатиме Let's Encrypt (перевірка через порт 80), запити перестануть доходити до 80/443;
- адреса `185.185.82.41` перестане відкривати сайт напряму: звичайна поведінка, але Android-табло й перевірки моніторингу мають ходити через домен.

Порядок (лише якщо розумієте навіщо; інакше пропустіть):

```bash
cd /root
curl -fsS https://www.cloudflare.com/ips-v4 -o cf-ips-v4.txt
curl -fsS https://www.cloudflare.com/ips-v6 -o cf-ips-v6.txt
wc -l cf-ips-v4.txt cf-ips-v6.txt        # приблизно 15 і 7 рядків
for net in $(cat cf-ips-v4.txt cf-ips-v6.txt); do
  ufw allow from "$net" to any port 80,443 proto tcp comment 'cloudflare'
done
# Лише тепер прибрати загальні дозволи 80 і 443:
ufw delete allow 80/tcp
ufw delete allow 443/tcp
ufw status numbered | head -40
```

Перевірте `https://display.itbells.app/` у браузері (має відкритись) і `curl -k -m 5 https://185.185.82.41/` з комп'ютера (має зависнути/не з'єднатися). Для повного захисту потрібні ще пункти 2-4 з `deploy/cloudflare.md`, розділ 4 (mTLS або секретний заголовок, `default_server` 444); один ufw не гарантує, що запит прийшов саме з вашої зони Cloudflare.

Відкат цього кроку: `ufw allow 80/tcp && ufw allow 443/tcp`, потім видалити правила з коментарем `cloudflare` (`ufw status numbered`, `ufw delete <номер>`, по одному з кінця).

### Відкат розділу 1

```bash
ufw disable                 # одразу вимикає файрвол, правила лишаються збереженими
ufw status                  # Status: inactive
```

Окреме правило: `ufw status numbered`, потім `ufw delete <номер>`. Повне скидання правил: `ufw --force reset` (знімає й вимикає все).

## 2. Захист юніта systemd (hardening drop-in)

Мета: навіть якщо хтось зламає Node-процес, він не побачить ключів SSH, сертифікатів тощо.

У `deploy/medtablo.service` вже є: `NoNewPrivileges`, `ProtectSystem=strict` (уся файлова система лише для читання, пише лише `/var/lib/medtablo/apk`), `ProtectHome=true` (**уже ховає `/root`, `/home`, `/run/user`**), `PrivateTmp`, `PrivateDevices`, `Protect*`, `Restrict*`, `CapabilityBoundingSet=`, `SystemCallFilter=@system-service`, `UMask=0077`, а також `InaccessiblePaths=/etc/medtablo/offsite /etc/medtablo/offsite.env`. Тому `/root` і `/home` **не додаємо** (дублювання).

У drop-in додаємо лише те, чого там ще немає. `InaccessiblePaths` у drop-in **доповнює** список з основного юніта (не замінює). Знак `-` перед шляхом означає «якщо шляху немає, пропустити, без помилки».

> **Не додавайте** `/var/backups` і `/etc/medtablo`: сервіс читає `/var/backups/medtablo/.last-success` (моніторинг віку копії) і свій `medtablo.env`. Не додавайте `/etc/ssl`: Node потребує кореневих сертифікатів для HTTPS-запитів (Ukraine Alarm, SMTP).

### 2.1. Створення drop-in

```bash
install -d -m 755 /etc/systemd/system/medtablo.service.d
cat > /etc/systemd/system/medtablo.service.d/hardening.conf <<'EOF'
# Extra hardening for medtablo.service (added on the server, not in the repo).
# InaccessiblePaths is cumulative with the main unit: the offsite paths stay hidden too.
[Service]
InaccessiblePaths=-/etc/ssh -/etc/letsencrypt -/var/www -/usr/local/fastpanel2
EOF
systemd-analyze verify /etc/systemd/system/medtablo.service
systemctl cat medtablo | sed -n '/hardening.conf/,$p'
```

Очікується: `systemd-analyze verify` без помилок (може бути зауваження про інші юніти, не про `medtablo`); у `systemctl cat` видно ваш drop-in. Якщо каталогу `/var/www` або `/usr/local/fastpanel2` на вашому сервері нема: це нормально (через `-`). Хочете перевірити, що FastPanel лежить там: `ls -d /var/www /usr/local/fastpanel2`.

### 2.2. Застосування (у вікні без тривоги)

```bash
systemctl daemon-reload
systemctl restart medtablo
sleep 5
systemctl is-active medtablo
/opt/medtablo/current/deploy/healthcheck.sh
journalctl -u medtablo --since "2 min ago" -p warning --no-pager
curl -s https://display.itbells.app/api/health
```

Очікується: `active`, healthcheck без помилок, у журналі немає `Error`, `/api/health` дає `"status":"ok"` і `"db":"ok"`. Табло під час перезапуску показують кеш (секунди).

### 2.3. Перевірка ефекту

```bash
systemd-analyze security medtablo | tail -5
PID=$(systemctl show -p MainPID --value medtablo)
nsenter -t "$PID" -m ls /etc/ssh        # має бути помилка або порожньо (недоступно)
nsenter -t "$PID" -m ls /root           # має бути помилка/порожньо
nsenter -t "$PID" -m cat /var/backups/medtablo/.last-success   # має ПРАЦЮВАТИ (час останньої копії)
```

Очікується: у кінці `systemd-analyze security` рядок «Overall exposure level» (чим менше число, тим краще; точне значення залежить від версії systemd, приблизно 2-4 «OK/MEDIUM» норма для Node); перші два `ls` не показують вміст, третя команда показує час.

Якщо після цього сервіс не стартує або в журналі `Permission denied` / `ENOENT` на шлях зі списку: сервіс їх використовує, видаліть цей шлях з drop-in й повторіть 2.2.

### Відкат розділу 2

```bash
rm -f /etc/systemd/system/medtablo.service.d/hardening.conf
rmdir /etc/systemd/system/medtablo.service.d 2>/dev/null || true
systemctl daemon-reload
systemctl restart medtablo
/opt/medtablo/current/deploy/healthcheck.sh
```

## 3. Пошта: SPF, DKIM, DMARC для itbells.app

Мета: листи з `display@itbells.app` (запрошення, скидання пароля, сповіщення) не мають потрапляти в спам. Відправлення йде через `mail.adm.tools`. Записи створюються в DNS домену `itbells.app`: **там, де живе його DNS** (швидше за все Cloudflare, або панель хостингу, якщо сервери імен хостингу). Подивитися, де саме:

```bash
dig +short NS itbells.app
```

Очікується: імена на кшталт `*.ns.cloudflare.com` (DNS у Cloudflare) або сервери хостингу (тоді записи додаються в панелі хостингу).

> **Не вигадуйте значень.** SPF-значення, DKIM-ключ і селектор дає лише панель поштового хостингу (ukraine.com.ua, `adm.tools`). Нижче дано форму й де це знайти.

### 3.1. Поточний стан

```bash
dig +short TXT itbells.app
dig +short TXT _dmarc.itbells.app
dig +short MX itbells.app
```

Запишіть вивід: чи вже є запис `v=spf1 ...` (має бути **не більше одного**), чи є DMARC.

### 3.2. SPF

1. У панелі хостингу пошти знайдіть розділ DNS/«Пошта», «SPF» або «Налаштування домену» для `itbells.app` і скопіюйте **рекомендоване значення SPF**. Зазвичай воно має вигляд `v=spf1 include:<домен-хостингу> ~all` (форма; конкретний `include:` бере тільки з панелі).
2. Тип запису TXT, ім'я `@` (`itbells.app`).
3. Якщо запис `v=spf1` уже є: **не створюйте другий**. Додайте до існуючого ще один `include:...` перед `~all` (або `-all`).
4. Якщо лист надсилає ще хтось із цього домену (наприклад, Google Workspace, розсилки): додайте і їх `include:`.

Типові помилки:

- **Два записи SPF** на домені: SPF перестає працювати (`permerror`). Має бути один.
- **Більше 10 DNS-запитів** (кожен `include:`, `a`, `mx` рахується): SPF теж ламається. Не додавайте зайвого; перевірка кількості: сервіси на кшталт dmarcian SPF Surveyor.
- Лапки й пробіли: у DNS-панелі Cloudflare значення вставляється без лапок.

### 3.3. DKIM

1. У панелі хостингу пошти знайдіть «DKIM» для домену `itbells.app` і **увімкніть підпис** (генерує ключ).
2. Панель покаже: **ім'я** запису (виду `<селектор>._domainkey`), **тип** (зазвичай TXT, інколи CNAME) і **значення** (довгий рядок з `v=DKIM1; k=rsa; p=...`).
3. Додайте цей запис у DNS **один в один**, нічого не обрізаючи (довгий TXT, якщо DNS-панель вимагає, розбивається на частини автоматично). У Cloudflare запис DKIM має бути **«DNS only»** (сіра хмарка, без проксі; для TXT це так і є, для CNAME увімкніть сіру).
4. Поверніться в панель хостингу й натисніть «Перевірити», якщо вона пропонує.

### 3.4. DMARC

TXT-запис, ім'я `_dmarc`:

```text
v=DMARC1; p=none; rua=mailto:<адреса для звітів>
```

Як адресу звітів вкажіть скриньку, яку читаєте. Спочатку `p=none` (лише збір звітів, листи ніхто не відкидає). Через 2-4 тижні без збоїв (усі ваші листи в звітах проходять SPF/DKIM) змініть на `p=quarantine`, ще через кілька тижнів на `p=reject`. Звіти приходять XML-файлами; їх зручно читати через безкоштовні сервіси (dmarcian, Postmark DMARC).

### 3.5. Перевірка

DNS (кілька хвилин після додавання, інколи до години):

```bash
dig +short TXT itbells.app | grep spf          # рівно один рядок v=spf1 ...
dig +short TXT <селектор>._domainkey.itbells.app   # v=DKIM1; ...; p=...
dig +short TXT _dmarc.itbells.app              # v=DMARC1; p=none; ...
```

Тестовий лист: суперадмінка → «Налаштування платформи» → «Пошта» → **«Надіслати тестовий лист»** (лист прийде на вашу адресу). Надішліть на **зовнішню** скриньку (Gmail): «Показати оригінал» → у верху `SPF: PASS`, `DKIM: PASS`, `DMARC: PASS`. Необов'язково: mail-tester.com (надішліть лист на адресу, яку покаже сайт, і дивіться оцінку з 10), Google Postmaster Tools (репутація домену, потрібна підтверджена власність домену).

Якщо `DKIM: FAIL` або `neutral`: запис додано не повністю або з помилкою в імені (зайве `.itbells.app.itbells.app`: DNS-панелі Cloudflare додають домен самі, вводьте лише `<селектор>._domainkey`).

### Відкат розділу 3

Видалити додані записи (DKIM, DMARC) у DNS; SPF повернути до попереднього значення, яке ви записали в 3.1. Видалення DMARC або DKIM не ламає доставку (листи просто частіше потрапляють у спам).

## 4. Пробне відновлення резервної копії

Перевіряємо, що копія справді відновлюється, **не чіпаючи бойову базу**. Відновлення йде в окрему базу `medtablo_restore_test`.

### Як працює `deploy/restore.sh` (точно)

- `restore.sh ФАЙЛ.dump --verify-only`: лише перевірка файлу (контрольна сума `.sha256`, читабельність, чи це дамп МедТабло). Нічого не змінює.
- `restore.sh ФАЙЛ.dump --target-db НАЗВА`: відновлення в **іншу** базу. Назва: малі літери, цифри й `_`; не `postgres`, не бойова база. База має **вже існувати**. Питає `Відновити у тестову базу? [y/N]` (відповідь `y`; для автоматичного запуску є `--yes`). Усе в одній транзакції: при помилці база лишається як була.
- `--production`: **перезаписує бойову базу**. Тут НЕ використовується.
- Запускати від користувача `medtablo` (`sudo -u medtablo`): він знає пароль до бази з `medtablo.env`.

### 4.1. Перевірка копії

```bash
F=$(ls -t /var/backups/medtablo/medtablo-daily-*.dump | head -1)
echo "$F"
ls -l "$F" "$F.sha256"
sudo -u medtablo /opt/medtablo/current/deploy/restore.sh "$F" --verify-only
```

Очікується: файл за сьогодні або вчора (якщо старіший за 1 добу, таймер бекапів не працює: `systemctl status medtablo-backup.timer`), `контрольна сума збігається`, `архів читається`, `це дамп МедТабло`, `перевірка пройдена`.

### 4.2. Відновлення в тестову базу

```bash
sudo -u postgres psql -c "CREATE DATABASE medtablo_restore_test OWNER medtablo;"
sudo -u medtablo /opt/medtablo/current/deploy/restore.sh "$F" --target-db medtablo_restore_test
```

На питання введіть `y`. Очікується в кінці `відновлено: таблиць у public = N, застосованих міграцій = M` (M більше 0) і `готово`.

### 4.3. Звірка ключових таблиць

```bash
for t in Organization User Screen Doctor AuditLog; do
  printf '%-14s бойова=' "$t"
  printf '%s ' "$(sudo -u postgres psql -d medtablo -Atc "select count(*) from \"$t\"")"
  printf 'копія=%s\n' "$(sudo -u postgres psql -d medtablo_restore_test -Atc "select count(*) from \"$t\"")"
done
sudo -u postgres psql -d medtablo -Atc "select count(*) from _prisma_migrations"
sudo -u postgres psql -d medtablo_restore_test -Atc "select count(*) from _prisma_migrations"
```

Очікується: кількість у копії **дорівнює** бойовій або трохи менша (зміни, зроблені після створення копії; `AuditLog` росте найчастіше). Міграції мають збігатися (або бойова має на кілька більше, якщо оновлювались після копії). Нуль у копії там, де в бойовій є дані: **проблема**, повідомте.

### 4.4. Прибирання

```bash
sudo -u postgres psql -c "DROP DATABASE medtablo_restore_test;"
sudo -u postgres psql -Atc "select datname from pg_database where datname like 'medtablo%'"
```

Очікується лише `medtablo`. Запишіть дату перевірки (наприклад, у нотатки або в `docs/PROGRESS.md`): «пробне відновлення пройдено ГГГГ-ММ-ДД, файл ..., таблиць N». Повторюйте раз на квартал.

### 4.5. Копія поза сервером (замовник, Hetzner)

Локальні копії не рятують від втрати VPS. Переконайтеся (з замовником), що в копію Hetzner входять:

- дамп бази (`medtablo-daily-*.dump`) і `.sha256`;
- архіви APK (`apk-daily-*.tar`), якщо ви завантажували APK;
- каталог `/var/backups/medtablo` загалом (за потреби: `/etc/medtablo/medtablo.env` лише в **зашифрованому** вигляді, значення з нього не надсилати відкритим текстом).

Перевірка скриптом `deploy/offsite-backup.sh` описана в `deploy/README.md`, розділ «Офсайт-бекап». Облікові дані Storage Box зараз не отримані (`docs/QUESTIONS.md`): якщо їх немає, копія замовника, про яку ви чули, не наша: запитайте, що саме й як часто він копіює, і проведіть 4.1-4.4 на файлі з **їхньої** копії.

### Відкат розділу 4

Нічого відкочувати: бойову базу не змінено. Якщо `DROP DATABASE` не пройшов (хтось підключений): `sudo -u postgres psql -c "DROP DATABASE medtablo_restore_test WITH (FORCE);"` (лише для тестової бази!).

## 5. Копія `PLATFORM_SECRETS_KEY` та інших секретів

`PLATFORM_SECRETS_KEY` шифрує секрети в налаштуваннях платформи (пароль пошти, ключі). Втратите ключ: збережені секрети не прочитати, їх доведеться ввести наново. Копія ключа має лежати **окремо від бекапів бази**: якщо вони разом, хто отримає бекап, отримає й ключ.

### 5.1. Зберегти

1. На сервері виведіть значення **на екран** (не в файл і не в чат) і одразу скопіюйте в менеджер паролів (Bitwarden, 1Password, KeePassXC):

```bash
grep '^PLATFORM_SECRETS_KEY=' /etc/medtablo/medtablo.env
```

2. У менеджері паролів створіть запис «МедТабло PLATFORM_SECRETS_KEY» з цим значенням (все після `=`). Очистіть екран: `clear`.
3. Те саме для інших потрібних на відновлення значень: `DATABASE_URL`, `SESSION_SECRET`/`PLATFORM_KEY_SECRET` та інших із `/etc/medtablo/medtablo.env`, які не відновити з нічого. Подивитися лише **назви** змінних: `cut -d= -f1 /etc/medtablo/medtablo.env`.

> **Не** копіюйте ключ у листування, Trello, GitHub, репозиторій, файл у `/var/backups`.

### 5.2. Перевірити, що копія збігається (значення не друкується)

Порахуйте відбиток ключа на сервері й відбиток копії з менеджера паролів. Збіг відбитків означає, що копія та сама.

На сервері:

```bash
grep '^PLATFORM_SECRETS_KEY=' /etc/medtablo/medtablo.env | cut -d= -f2- | tr -d '\n' | sha256sum | cut -c1-16
```

З копії: на вашому комп'ютері (Linux/macOS/WSL) вставте значення з менеджера в **приховане** поле читання (воно нічого не покаже на екрані):

```bash
read -rs K; printf '%s' "$K" | sha256sum | cut -c1-16; unset K
```

Очікується: **однакові** 16 символів. Відбиток не розкриває ключа, його можна записати поруч із копією як позначку. Різні: значення в менеджері скопійоване з помилкою (зайві пробіл, лапки, пропущений кінець `=`), перекопіюйте.

### 5.3. Заміна (ротація) ключа

Виконується, якщо ключ потрапив у чужі руки або за планом. Покроково, з командою `platform-secrets-cli` і кодами виходу: `docs/UPGRADE_PLATFORM.md`, «`PLATFORM_SECRETS_KEY`: створення й заміна», і `docs/CLI.md`, «platform:rotate-secrets» (локально `npm run platform:rotate-secrets`). Коротко: старий у `PLATFORM_SECRETS_KEY_PREVIOUS`, новий у `PLATFORM_SECRETS_KEY`, перезапуск, перешифрування (код виходу `0`), прибрати `_PREVIOUS`, перезапуск. **Підміняти значення без цих кроків не можна.** Після ротації оновіть копію в менеджері паролів і повторіть 5.2.

### Відкат розділу 5

Нічого змінювати на сервері не потрібно (розділ 5.1-5.2 лише читає). Якщо випадково змінили ключ у файлі: поверніть попереднє значення з менеджера паролів, `systemctl restart medtablo`.

## 6. Підсумкова перевірка після всіх кроків

```bash
systemctl is-active medtablo postgresql nginx                      # три active
/opt/medtablo/current/deploy/healthcheck.sh
for u in / /admin/ /organization/login /api/health; do printf '%s ' "$u"; curl -s -o /dev/null -w '%{http_code}\n' "https://display.itbells.app$u"; done
ufw status verbose | head -20                                      # active, ваші дозволи
systemctl cat medtablo | grep -c hardening.conf                    # 1, якщо розділ 2 зроблено
sudo -u postgres psql -Atc "select datname from pg_database where datname like 'medtablo%'"   # лише medtablo
journalctl -u medtablo --since "30 min ago" -p warning --no-pager  # без Error
```

Очікується: чотири адреси `200`, лише `medtablo` у переліку баз, журнал без помилок.

Вручну:

- [ ] Нове підключення SSH працює (не закривайте робоче вікно, поки не перевірите).
- [ ] Пошта: тестовий лист із суперадмінки дійшов, у Gmail `SPF/DKIM/DMARC: PASS`.
- [ ] FTP/пошта працюють так, як і до `ufw enable`.
- [ ] `nmap` з комп'ютера: `5432` і `3000` не відкриті.
- [ ] Табло показує розклад, зміна в кабінеті доходить за ≤ 5 с.
- [ ] Копія ключа в менеджері паролів, відбитки збігаються.
- [ ] Дата пробного відновлення записана.

### Що змінено і як повернути

| Розділ | Що змінено | Де | Як повернути |
|---|---|---|---|
| 1. ufw | Увімкнено файрвол, додано правила дозволів | `ufw`, `/etc/ufw/` | `ufw disable` (або `ufw delete <номер>`; повністю `ufw --force reset`) |
| 1.6. Cloudflare-діапазони | 80/443 лише для діапазонів Cloudflare | `ufw` | `ufw allow 80/tcp && ufw allow 443/tcp`, видалити правила з коментарем `cloudflare` |
| 2. Юніт | Новий файл `hardening.conf` | `/etc/systemd/system/medtablo.service.d/` | видалити файл, `daemon-reload`, `restart medtablo` |
| 3. Пошта | Записи SPF, DKIM, DMARC | DNS домену `itbells.app` | видалити DKIM/DMARC; SPF повернути до значення з 3.1 |
| 4. Відновлення | Тимчасова база `medtablo_restore_test` | PostgreSQL | `DROP DATABASE medtablo_restore_test;` (бойова не чіпається) |
| 5. Ключ | Нічого на сервері; копія в менеджері паролів | менеджер паролів | не потрібно |

Відкриті питання експлуатації, яких ця інструкція не закриває: пароль пошти й DKIM (залежать від хостингу), облікові дані Hetzner Storage Box (`docs/QUESTIONS.md`), перевірка закриття джерела для Cloudflare (`deploy/cloudflare.md`, розділ 4).
