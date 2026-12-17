# Знімок продакшну display.itbells.app, 2026-12-17

Зроблено читанням по SSH (без секретів), плюс одна виправна зміна nginx (див. нижче). Це стан **v0.5**.
Використайте як вихідні дані для `UPGRADE_PLATFORM.md`; після оновлення перевіряйте заново.

## Стан

| Пункт | Факт |
|---|---|
| ОС | Ubuntu 24.04.5 LTS, ядро 6.8 |
| Диск, пам'ять | 139 ГБ вільно з 145; 11 ГБ ОЗП |
| Node | **20.20.2** (потрібне оновлення до 22 LTS, крок 1) |
| PostgreSQL | 16.16, слухає лише `127.0.0.1` і `::1` |
| База `medtablo` | 8,9 МБ; 9 застосованих міграцій, остання `20261206130000_alerts_provider_ukrainealarm`, невдалих 0 |
| Дані | 1 заклад, 0 екранів, 3 поверхи, 2 лікарі, 1 користувач |
| Застосунок | `/opt/medtablo/{current,previous,releases,src}`, поточний реліз `20261208112122-318fc3c9` |
| Сервіс | `medtablo` active, enabled; `User=medtablo`; слухає `127.0.0.1:3000` |
| Бекапи | щоденні дампи з `.sha256` (останній 2026-12-17 03:15), таймер `medtablo-backup.timer`; маркера `.last-success` немає (його пише новий `backup.sh`) |
| Файл змінних | `/etc/medtablo/medtablo.env` (640 root:medtablo): є `NODE_ENV PORT HOST DATABASE_URL PUBLIC_URL CORS_ORIGINS SESSION_SECRET QUEUE_KEY_SECRET UKRAINEALARM_TOKEN CLOUDFLARE_MODE`; **немає** змінних платформи (крок 2) |
| Firewall | `ufw` inactive; origin lock-down із `deploy/cloudflare.md` не зроблено |
| nginx | 1.30.8, сайт веде FastPanel; Cloudflare перед ним |

## Інцидент: сайт віддавав 403 з 13 грудня

- Логи nginx: до **2026-12-13 02:42** відповіді `200`; після перегенерації конфігу сайту FastPanel о **02:55** усі запити `403` (~120 на добу). Перевірка живості з самого сервера (~57/добу) теж бачила `403`, і ніхто не сповіщений.
- Причина: файл `/etc/nginx/medtablo-site.conf` (наш v0.5-фрагмент) ніхто не підключав, а `display.itbells.app.includes`, куди FastPanel дозволяє додавати правила, був порожній. `location /` вів на порожню папку Apache (`:81`).
- Застосунок увесь час працював (`127.0.0.1:3000/api/health` дає 200).

### Виправлення (2026-12-17, за згодою власника)

1. Резервні копії: `/root/backup-nginx-20261217/` (`display.itbells.app.includes.orig`, `site.conf.orig`).
2. Новий файл `/etc/nginx/medtablo-prod.conf`: ті самі маршрути v0.5 (`/api/`, `/api/player/logo/`, `/ws`, статика, `/admin/`), але без директив, що дублюють панельні (`gzip`, `location /`); `root` задано через `set $root_path /opt/medtablo/current/www`.
3. У `display.itbells.app.includes` додано `include /etc/nginx/medtablo-prod.conf;`.
4. `nginx -t` успішний, `systemctl reload nginx`. Перевірено: `/`, `/api/health`, `/admin/` дають 200 публічно; `/api/player/state` без токена 401.

### Відкат

```
cp -a /root/backup-nginx-20261217/display.itbells.app.includes.orig \
      /etc/nginx/fastpanel2-sites/display_itbe_usr/display.itbells.app.includes
nginx -t && systemctl reload nginx
```

### Ризики, що лишаються

- Чи переживе `.includes` наступну перегенерацію FastPanel, **не перевірено**: панель може переписати його після зміни налаштувань сайту чи перевипуску сертифіката. Після будь-якої дії в панелі перевіряйте `curl -sI https://display.itbells.app/api/health`.
- Моніторинг не помітив 4 доби помилок: потрібен зовнішній UptimeRobot (картка «Моніторинг: UptimeRobot + Telegram-сповіщення») і перевірка `/api/health` саме через публічну адресу.
- Фрагмент `deploy/nginx-site.conf` для платформи треба зробити сумісним із FastPanel (без `gzip`/`location /`) і підключати так само через `.includes`, а не вставкою в основний конфіг.

## Підготовчі кроки, виконані на проді 2026-12-17 (за згодою власника)

Нічого з цього не перезапускає й не змінює працюючий v0.5 (код v0.5 нових змінних не читає; `daemon-reload` не перезапускає сервіс).

1. Резервні копії в `/root/backup-prep-20261217/` (`medtablo.env.orig`, `medtablo.service.orig`), права 700.
2. Створено `/var/lib/medtablo/apk` (`medtablo:medtablo`, 750).
3. У `/etc/medtablo/medtablo.env` дописано: `PLATFORM_KEY_SECRET` (згенеровано на сервері, значення ніде не виводилось), `PLATFORM_ORIGINS`, `CABINET_ORIGIN`, `SUPERADMIN_BASE_PATH`, `CABINET_BASE_PATH`, `APK_STORAGE_DIR`, `BACKUP_DIR`, `MONITOR_DISK_PATH`. Права файлу лишились `640 root:medtablo`.
4. Drop-in `/etc/systemd/system/medtablo.service.d/apk.conf` з `ReadWritePaths=/var/lib/medtablo/apk` (діє після наступного перезапуску).

**Свідомо НЕ зроблено до вікна:** Node 20 → 22 (apt замінює `/usr/bin/node`, `needrestart` може перезапустити сервіс; нативний `argon2` під Node 22 на сервері не перевірено), nginx-фрагмент платформи й зона `apk_upload`, `deploy.sh`, міграції.

**Збережіть копію `PLATFORM_KEY_SECRET` у менеджері паролів** (разом із `SESSION_SECRET`, `QUEUE_KEY_SECRET`): без нього після першого входу суперадмінів неможливо розшифрувати TOTP. Прочитати значення: `sudo grep '^PLATFORM_KEY_SECRET=' /etc/medtablo/medtablo.env` у вашому терміналі.
