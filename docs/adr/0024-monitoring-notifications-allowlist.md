# ADR 0024: platform monitoring, Telegram notifications and the superadmin IP allowlist

Date: 2026-12-09. Status: accepted (task P1.15, requirement СА-7). Builds on ADR 0008 (Cloudflare), 0013 (alerts service), 0017
(platform MVP), 0021 (access status job).

Out of this ADR: serving the superadmin UI (static files, host, Nginx site). The owner has not decided yet; see `docs/QUESTIONS.md`.

## 1. Monitoring

- `apps/server/src/monitoring/monitor.ts` builds ONE snapshot from what the process already knows: the database probe (the same
  probe and timeout as `/api/health`), the access status job (`JobHealth`, stale after 26 h, ADR 0021), the alerts poller
  (`AlertsHealth`), and the number of paired screens online and offline (the same definition as the superadmin screens list:
  `lastSeenAt` is a throttled copy, so offline = no sign for `FLUSH_INTERVAL_MS + onlineWindowMs`).
- `GET /api/platform/monitoring` (`platformGuard('owner', 'manager')`) returns the snapshot: states, counts, timestamps and the
  KIND of the last poller failure ("upstream", "timeout"). Never error text, tokens, addresses or client names. `Cache-Control:
  no-store` comes from the `/api/` rule.
- `GET /api/health` (public) gains `alerts: { status, hasData, snapshotAgeSec }`. Public on purpose: external uptime probes and
  `healthcheck.sh` read it without a session, and it holds a status word, a flag and an age only (no region, no error, no count). It never changes the HTTP status: an alerts
  outage must not roll back a deploy (`healthcheck.sh`) or make an uptime probe restart the process.
- Not in the snapshot yet: the queue pollers (the service keeps state per client, no aggregate; add an aggregate in the queue
  module first), CPU / memory / disk of the host (a process cannot honestly report the host; use the panel or node_exporter), the age
  of the last backup (the app does not read `/var/backups`; `backup.sh` already fails loudly and the systemd timer shows it).
  Written as open points in `docs/platform/PLAN-PLATFORM.md` (P1.15).

## 2. Notifications

- `notify/notifier.ts`, shaped like `mail/transport.ts`: `Notifier` interface, `TelegramNotifier` (real), `ConsoleNotifier`
  (development and tests; keeps and logs the text), `OffNotifier` (production without Telegram: nothing is sent).
- Telegram is on only with BOTH `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`. One of them alone: a warning (names only), off.
  A malformed value stops the start with a message that does not echo the value.
- The token lives only in the environment. It is part of the Bot API URL, so every failure is rewritten to a fixed message
  (`telegram request timed out|failed`, `telegram answered HTTP <n>`) before it leaves the adapter; the original error, its
  cause chain and the answer body are dropped. The host is fixed (`api.telegram.org`), `redirect: 'error'`, 5 s timeout. The
  names `botToken` and `TELEGRAM_BOT_TOKEN` are in the log redaction list. The messages are fixed Ukrainian templates with
  numbers: no client data.
- Events: `db_down`, `access_job_stale` (> 26 h without a success), `screens_offline` (at least 3 and at least half of the paired
  screens), `alerts_poller` (status `no_data`: repeated failures or a stale snapshot; `no_token`, `idle`, `starting` and a still
  serving `degraded` are not events).
- The notification centre (`notify/center.ts`) sends one message per type per `NOTIFY_DEDUP_MIN` (default 60 min). After a failed
  send the retry comes after at most 5 minutes. It never throws; one send per type at a time. A failure is logged as type and the
  safe reason only. The evaluation runs every 60 s on the shared loop (`jobs/poller.ts`), first after 2 minutes, never in
  tests. It does not touch the access job: the job only records its runs and the monitor reads them, so a Telegram outage cannot
  block or fail a job.
- No "recovered" message in this version (anti-noise; the snapshot shows the state). The dedup window is NOT reset by a
  recovery: a problem that returns within `NOTIFY_DEDUP_MIN` of the previous message of its type is not announced again.
- The alerts message names the failure in words (key rejected, rate limit, service failure, timeout, no connection, bad answer).

## 3. IP allowlist

- `PLATFORM_IP_ALLOWLIST`: comma-separated CIDR ranges or single addresses (a bare address is /32 or /128). Empty = off. An
  invalid entry stops the start (`loadConfig`, same parser as the Cloudflare list; IPv4 shorter than /8 and IPv6 shorter than /16 are
  refused; `::ffff:a.b.c.d` entries get a message asking for the IPv4 form). Startup warnings: an entry wider than IPv4 /16 or
  IPv6 /32 (it protects little), and a set list in production without `CLOUDFLARE_MODE` (the list would see the Cloudflare address).
- One `onRequest` hook in `registerPlatform`, before the Origin check and the rate limits, for every request that is or decodes to
  `/api/platform/*` (sign-in, setup, unknown addresses and preflights included). The client API, the player and `/api/health` are
  not affected.
- The address is the app's `clientIp` resolver (`client-ip.ts`): `CF-Connecting-IP` counts only when `CLOUDFLARE_MODE=true` AND
  the socket peer (after Nginx, `trustProxy: loopback`) is inside the Cloudflare ranges. A forged header from any other peer is
  ignored. Behind Cloudflare WITHOUT `CLOUDFLARE_MODE` the allowlist would see the Cloudflare address: set the flag.
- A refusal is `403 ip_not_allowed` with a fixed body (the list is never revealed). Journal: an `AuditLog` row
  `platform.ip_denied` (`actorType system`, actor `ip-allowlist`, no organization, `ip`, method and the matched route or decoded
  path, no query, no body; the path is the matched route pattern, or the decoded path with every character outside printable ASCII
  replaced by `?`), at most one per network (IPv6 per /64) per 10 minutes and 30 per 10 minutes in total; the warning in
  the log follows the same throttle. The row is a system row, so the retention cleanup may delete it (platform rows are immutable).
- Defence in depth is the operator's choice: the same ranges on the `super.` host in Cloudflare (WAF rule) and/or Nginx
  `allow/deny`. The application check stays on because it is the one that is tested.

## Consequences

- No schema change, no migration.
- Locking yourself out: a wrong list blocks the superadmin entirely. The way back is editing the environment file and restarting
  (no API can change it). Documented in `deploy/README.md`.

## Update 2026-12-15 (ADR 0027)

There is no `super.` host any more: the superadmin runs on `/admin/` of the same origin as the cabinet and the board. The remark about the same ranges "on the `super.` host" now means a Cloudflare WAF or Nginx rule for the path `/admin/*` and `/api/platform/*`. The application check is unchanged.
