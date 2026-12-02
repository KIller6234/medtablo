# ADR 0008: Cloudflare client IP trust and FastPanel deployment

Status: accepted (retroactive, tasks 3.4 / 3.4a; deploy NOT yet verified on a real server)

## Context
Prod is Cloudflare -> FastPanel nginx -> Node on 127.0.0.1:3000 -> PostgreSQL 16 on a Contabo VPS (CLAUDE.md "Прод"). Rate limits, "same network" hint and the audit journal need the real client IP; a forged `CF-Connecting-IP` must not work.

## Decision
- `apps/server/src/client-ip.ts` `clientIp(req)` is the ONLY place that picks the IP. With `CLOUDFLARE_MODE=true` it returns `CF-Connecting-IP` only when the trusted hop (`req.ip`, `trustProxy: loopback`) is inside the embedded Cloudflare CIDR list (`cloudflare-ranges.ts`, overridable by env); otherwise `req.ip`. Missing/malformed header falls back to the hop. IPv6 buckets by /64.
- Because nginx is on the same host, the hop seen by Node is loopback, so the Cloudflare range check must be applied to the address nginx got (real_ip) - see `deploy/nginx-site.conf` and `deploy/cloudflare.md`. Closing the origin to non-Cloudflare traffic (firewall + Authenticated Origin Pulls) is mandatory before public launch.
- Deploy: `deploy/` (deploy.sh, rollback, backup/restore with 14-day rotation, healthcheck, systemd unit + timer, PM2 alternative). Cache rules: no cache for `/api/*`, `/ws`, `index.html`, `sw.js`; hashed assets cached. WS heartbeat <= 30 s. CSP `default-src 'self'` means Rocket Loader/Web Analytics/email obfuscation must be off.
- Single Node process (ADR 0005 limits). Scaling out needs table-backed pairing/liveness first.

## Alternatives
Trust `X-Forwarded-For` blindly (spoofable); Express-style `trustProxy: true` (same); PM2 as the default (kept as alternative, systemd restarts and logs suffice).

## Consequences
Scripts are verified only locally; first real run (QUESTIONS) may amend this ADR. The WS server (5.1) must send ping frames <= 30 s and live under `/ws` (never cached).
