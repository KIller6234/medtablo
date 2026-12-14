---
name: devops
description: Деплой і експлуатація МедТабло на VPS Contabo (Ubuntu 24.04, панель FastPanel, systemd або PM2, Let's Encrypt через FastPanel, бекапи, CI) — використовуй для всього, що стосується сервера, збірки, CI/CD і моніторингу.
---

# DevOps МедТабло

Прод: VPS Contabo, Ubuntu 24.04, панель FastPanel (її nginx — реверс-проксі й статика, SSL Let's Encrypt випускає FastPanel).
Node.js 22-застосунок під systemd (альтернатива PM2), PostgreSQL 16 ставимо самі. Перед сервером Cloudflare (завдання 3.4a,
окремо: `CF-Connecting-IP`, правила кешу, Full (strict)). Сервер розгортає замовник.

## Що є в репозиторії

```
deploy/
  README.md              покрокова інструкція для замовника (крок за кроком від чистого VPS до перевірки health)
  lib.sh                 спільні функції (читання ENV_FILE без source, розбір DATABASE_URL у PG*-змінні)
  deploy.sh              git fetch+checkout у src і re-exec -> git archive -> npm ci --ignore-scripts + rebuild -> build -> www/ -> backup predeploy -> prisma migrate deploy -> перемикання current -> restart -> healthcheck -> автовідкат; `previous` пишеться лише після успішного health; --rollback, --dry-run (нічого не створює), --force
  backup.sh              pg_dump -Fc, перевірка (pg_restore --list), права 600, .sha256, flock, ротація за кількістю (14 daily, 5 predeploy/prerestore)
  restore.sh             --verify-only | --target-db <тестова, лише [a-z0-9_]> | --production (застосунок зупинено, підтвердження назвою бази, страхувальна копія prerestore, відхиляє чужий дамп)
  healthcheck.sh         GET /api/health (200 + "status":"ok"), --retries/--delay
  medtablo.service       systemd-юніт з hardening; medtablo-backup.{service,timer}
  ecosystem.config.cjs   PM2 як альтернатива
  nginx-site.conf        фрагмент для сайту у FastPanel (заголовки, /api, /ws, кеш статики)
.github/workflows/ci.yml (ПЛАНУЄТЬСЯ в завданні 9.3, ще не існує): npm ci -> check -> build -> e2e (Postgres service) на кожен push/PR
```

Схема на сервері: `/opt/medtablo/{src,releases/<id>,current,previous}`, змінні `/etc/medtablo/medtablo.env` (root:medtablo 640),
бекапи `/var/backups/medtablo` (700). Користувач `medtablo` без входу (`/usr/sbin/nologin`) і без sudo, крім однієї команди `systemctl restart medtablo` (sudoers, перевіряється `visudo -cf`). Доступ до репозиторію — deploy key, не токен в URL.
Статика: `current/www` (табло в корені, суперадмінка в `www/admin/`, кабінет закладу в `www/organization/`, збірка кабінету з `ADMIN_BASE=/organization/`; ADR 0027). Сервер статику сам не віддає.

## Правила

- Агент **не має SSH-доступу**: готує скрипти й інструкцію, людина запускає. Усе, чого не перевірено на сервері, чесно позначати
  «не перевірено на VPS» (README, PROGRESS). Питання до замовника (IP, домен, DNS, доступ) — у `docs/QUESTIONS.md`.
- Скрипти: `set -euo pipefail`, ідемпотентні, коментарі в коді АНГЛІЙСЬКОЮ (CLAUDE.md), повідомлення оператору й README українською, shellcheck запускати й показувати вивід (не стверджувати без запуску), без `set -x`, секрети не друкуються й не
  передаються аргументами (пароль БД лише через змінні середовища процесу).
- Ротація бекапів за кількістю, не за віком; видаляти лише після успішного нового бекапу.
- Відкат повертає код, не міграції БД: міграції сумісні з попереднім релізом; дані відновлюються з predeploy-бекапу.
- Не вигадувати інтерфейс FastPanel і ендпоінти: перевіряти за кодом (`/api/health` у `apps/server/src/routes/health.ts`).
- Локальна перевірка: `bash -n`, shellcheck, `systemd-analyze verify`, dry-run, тимчасова БД (`npm run db:start`, прибрати після), контейнер
  `ubuntu:24.04`, якщо є Docker. Нічого не запускати проти реальних серверів.

## systemd

`Restart=on-failure`, `RestartSec=3`, `StartLimitIntervalSec=0`, `EnvironmentFile`, `NoNewPrivileges`, `ProtectSystem=strict`, `ProtectHome`,
`PrivateTmp`, порожній `CapabilityBoundingSet`, без `MemoryDenyWriteExecute` (потрібен V8 JIT). Застосунок нічого не пише на диск.

## HTTP (nginx FastPanel)

CSP як у helmet (`apps/server/src/app.ts`), на `/api/` заголовки безпеки не дублюються (`proxy_hide_header`). `/api/` і `/ws` на `127.0.0.1:3000`, `X-Forwarded-For $remote_addr` (сервер довіряє лише loopback), `proxy_read_timeout 1h` для WS,
`client_max_body_size 5m`, `server_tokens off`, CSP `default-src 'self'`, HSTS. Кеш: `index.html`, `sw.js` без кешу, хешовані ассети надовго
(`expires -1` для no-cache; для `immutable` потрібен `add_header`, тож заголовки безпеки повторюються в цьому location, бо add_header у location скасовує серверні).

## Моніторинг (мінімум)

`/api/health` (процес + БД; віку опитування тривог там поки немає) · зовнішній пінг (UptimeRobot) · `journalctl -u medtablo`, ротація journald.
