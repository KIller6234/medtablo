---
name: devops
description: Деплой і експлуатація МедТабло на Hostpro VPS (Ubuntu 22.04, Nginx, systemd, certbot, бекапи, CI) — використовуй для всього, що стосується сервера, збірки, CI/CD і моніторингу.
---

# DevOps МедТабло

## Що створити в репозиторії

```
deploy/
  setup.sh             разове налаштування чистого VPS (ідемпотентний)
  deploy.sh            оновлення: git pull → npm ci → build → migrate deploy → restart → health-check → відкат при помилці
  nginx/medtablo.conf  reverse proxy + статика admin/player + WebSocket upgrade
  systemd/medtablo.service
  backup.sh            pg_dump | gzip, 14 копій, перевірка розміру
  restore.md           як відновити з бекапу (перевірено!)
.github/workflows/ci.yml   npm ci → check → build → e2e (Postgres service) на кожен push/PR
```

## setup.sh (Ubuntu 22.04)

Користувач `medtablo` без sudo · Node 20 (NodeSource) · PostgreSQL 16, слухає localhost · Nginx · certbot `--nginx` · `ufw allow 22,80,443` · `fail2ban` · `unattended-upgrades` · SSH: `PasswordAuthentication no`, `PermitRootLogin no` · cron: бекап 03:00, перевірка сертифіката.

## Nginx

- `admin.<домен>` або `<домен>/admin` → статика `apps/admin/dist`; `/player` → `apps/player/dist` з `Cache-Control: no-cache` для `index.html` і `sw.js`, довгий кеш для хешованих ассетів.
- `/api` і `/ws` → `127.0.0.1:3000`, `proxy_set_header Upgrade/Connection` для WS, `proxy_read_timeout 1h`.
- `client_max_body_size 5m`, `server_tokens off`, HSTS.

## systemd

`Restart=always`, `RestartSec=3`, `EnvironmentFile=/etc/medtablo.env` (права 600), `NoNewPrivileges=true`, `ProtectSystem=strict`, `ReadWritePaths=` тільки потрібні.

## Моніторинг (мінімум)

`/api/health` (БД + вік останнього опитування тривог < 2 хв) · зовнішній пінг (UptimeRobot безкоштовно) · логи `journalctl -u medtablo` з ротацією.

## Правила

- Агент **не має SSH-доступу**: готує скрипти й інструкцію, людина запускає. Записати в QUESTIONS.md, що потрібно від людини (IP, домен, DNS-записи).
- Скрипти — `set -euo pipefail`, ідемпотентні, з поясненнями українською в коментарях.
- Перед продом — прогін `deploy.sh` у Docker-контейнері Ubuntu 22.04 локально.
