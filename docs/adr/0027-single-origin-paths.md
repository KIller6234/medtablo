# ADR 0027: one origin, separate paths for the superadmin and the clinic cabinet

Date: 2026-12-11. Status: accepted (product owner's decision, replaces the `super.<домен>` subdomain plan).
Amends: ADR 0018 (cabinet address), ADR 0019 (impersonation link), ADR 0024 (allowlist remark about the `super.` host).
Tasks: R1.4 and follow-ups in `docs/PLAN.md`. Operations: `docs/UPGRADE_PLATFORM.md`, section "Переїзд кабінету з /admin/ на /organization/".

## Context

Earlier plan: the superadmin on its own subdomain (`super.<домен>`), the cabinet on `display.itbells.app/admin/`.
That needs a DNS record, a second Cloudflare origin certificate, a second FastPanel site and Cloudflare rules for a
second host, all in the customer's hands. The owner decided on **one project, one domain `display.itbells.app`, no subdomain**.

## Decision

One origin `https://display.itbells.app` (`PLATFORM_ORIGINS` = `CABINET_ORIGIN` = `PUBLIC_URL`). Paths come from configuration, never literals in code:

| Part | Browser path | API | Config |
|---|---|---|---|
| Superadmin | `/admin/` | `/api/platform/*` | `SUPERADMIN_BASE_PATH=/admin` |
| Clinic cabinet | `/organization/login`, branded `/organization/<slug\|uuid>` | `/api/*` | `CABINET_BASE_PATH=/organization` |
| Board (player) | `/` | `/api/player/*`, `/ws/player` | unchanged |

- The existing pilot cabinet moves from `/admin/` to `/organization/`. There is **no redirect** from the old `/admin/`: the same path now
  belongs to the superadmin. The superadmin sign-in page carries a small, quiet link "Вхід для закладів" to `/organization/login`.
- The base paths must not be equal, nested into each other, or collide with `/api`, `/ws`, `/assets`, `/locales`. The server refuses to start otherwise.
- `apps/admin` is built with `ADMIN_BASE=/organization/`, `apps/superadmin` with base `/admin/`. nginx has one `location` per part with its own `try_files` fallback.

### Session isolation inside one origin

A cookie cannot be isolated by origin any more, so isolation is by name, path, attributes and server checks:

| | Superadmin | Cabinet |
|---|---|---|
| Cookie name (production) | `__Secure-medtablo_platform` | `__Secure-medtablo_cabinet` (the old `medtablo_session` is retired) |
| `Path` | `/api/platform` | `/api` |
| Attributes | `HttpOnly; Secure; SameSite=Strict` | `HttpOnly; Secure; SameSite=Strict` |
| Reads only | its own cookie | its own cookie |

- In development (plain http) the prefix `__Secure-` is dropped (the browser would reject it without `Secure`).
- The cabinet cookie is also sent to `/api/platform/*` (its path is the parent), so **the platform guard must ignore it by name** and the cabinet guard must never read the platform cookie. Tests cover both directions.
- Renaming the cabinet cookie signs every clinic user out once at the update. This is accepted and announced (see the upgrade document).
- SameSite changes from `Lax` to `Strict` for the cabinet (the owner's decision). Links from e-mail (invitation, password reset) are top-level navigations: the first page load has no cookie, which is fine, because the SPA reads the one-time token from the URL fragment and then calls the API from the same site. `CLAUDE.md` ("Безпека") says `SameSite=Lax`: the team lead must update that line (task in `docs/PLAN.md`).
- Rate limits are separate buckets: `/api/platform/auth/*`, `/organization/<uuid|slug>` opening, cabinet `/api/auth/*`, screen codes. One bucket never consumes another.
- TOTP stays mandatory for every platform user. The IP allowlist (`PLATFORM_IP_ALLOWLIST`) is **not used** (owner's decision): the code stays, the flag stays off.
- The superadmin sign-in page has no branding (no clinic name or logo), `noindex` (header `X-Robots-Tag` and meta). Nothing in the cabinet or on the board links to it.

### CSP

Two policies by path (nginx `location` or server header, both parts keep `default-src 'self'`, no inline scripts, `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`):

- `/admin/*`: `connect-src 'self'`, no `frame-src`, `img-src 'self' data:`.
- `/organization/*`: the same; if the iframe block is built (СФ-8), only the board page may allow `frame-src` (see below), never the cabinet or the superadmin.

### Known cost of one origin (accepted, mitigated)

Cookie `Path` and `SameSite` stop cross-site requests and mis-routing, but they do **not** stop a script that runs inside our own origin: a successful XSS in the cabinet could call `/api/platform/*` from a browser where a superadmin is signed in. The board (player) on `/` lives on this origin too and is the same kind of source of risk (its bundle, service worker and the data it renders). Mitigations: strict CSP with no inline script on both parts; no rendering of clinic-provided text as HTML; the iframe block must never allow our own origin (a sandboxed frame with `allow-scripts allow-same-origin` on our own origin could remove its own sandbox); superadmins use a separate browser profile for the platform (rule in `docs/SECURITY.md`); re-asking TOTP for destructive platform actions is a candidate follow-up (not decided). The audit by `security-auditor` is mandatory for the task that implements this ADR.

Further mitigations: separate cookies (names, paths, `Strict`), mandatory TOTP, a separate browser profile for the superadmin, and `Cross-Origin-Opener-Policy: same-origin` on `/admin/*` and `/organization/*` (task R1.4c). Step-up TOTP for sensitive platform actions is a candidate (R1.4d, needs the owner's decision). Cookie tossing: a sibling subdomain of `itbells.app` could set a cookie for the parent domain; the `__Secure-` prefix does not stop that (only `__Host-` does, impossible with `Path=/api`); make sure no untrusted site lives under `itbells.app`.

## Consequences

- No new DNS record, certificate or FastPanel site: simpler for the customer. `docs/DEPLOY_DISPLAY.md` section 14 and `docs/UPGRADE_PLATFORM.md` step 7 change from "new subdomain" to "two `location`s on the existing site".
- Everything that points to the old cabinet address breaks at the update: bookmarks, saved links, letters sent earlier, the board connection screen text, USER_GUIDE, the Service Worker scope and cache of the old `/admin/` bundle. The checklist and the warning for the clinic are in `docs/UPGRADE_PLATFORM.md`.
- The Service Worker of the board (`sw.js`, scope `/`) must not intercept `/admin/` and `/organization/` navigations and must not cache their `index.html` (task in `docs/PLAN.md`).
- Cloudflare: the existing rules for `display.itbells.app` apply to both paths; add a rule so `/admin/*` and `/organization/*` `index.html` are not cached (they already are not, because `index.html` is bypassed; verify per path). Rate limiting for `POST /api/platform/apk/releases` stays.
- The impersonation link of ADR 0019 becomes `<CABINET_ORIGIN><CABINET_BASE_PATH>/impersonate#ticket=…`.
- The e2e tests, Vite proxy and `PLATFORM_SETUP_URL` default (`<origin><SUPERADMIN_BASE_PATH>/setup`) change.

## Alternatives considered

1. **Subdomain `super.<домен>` + cabinet on `display.itbells.app/admin/`** (previous plan): real origin isolation, but needs DNS, a second certificate and Cloudflare rules from the customer, and extra HSTS `includeSubDomains` care. Rejected by the owner for operational simplicity.
2. **Cabinet on its own subdomain `my.<домен>`**: same operational cost; rejected for the same reason.
3. **Keep the cabinet on `/admin/` and put the superadmin on `/platform/`**: no move for the pilot, but the owner chose the clearer names (`/admin/` = superadmin, `/organization/` = clinic). The move is a one-time cost and is documented.
4. **Redirect `/admin/` to `/organization/`**: impossible, `/admin/` is now the superadmin.

## Rollback

Release rollback (`deploy.sh --rollback`) returns the old code, whose cabinet lives on `/admin/` with cookie `medtablo_session`. Also restore the previous nginx fragment (`keep-before-platform/medtablo-site.conf.bak`)
and the previous `/etc/medtablo/medtablo.env`. Users sign in again once more (cookies differ). Letters sent after the move contain `/organization/` links that stop working after a rollback: tell the clinic. Details: `docs/UPGRADE_PLATFORM.md`.
