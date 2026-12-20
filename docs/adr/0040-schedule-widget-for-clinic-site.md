# ADR 0040: schedule widget for the clinic's own website (task Д5, SF-5)

Date: 2026-12-18. Status: accepted (owner, 2026-12-19; security audit of Д5 is mandatory before merge).

Owner decisions (2026-12-19), they replace the open questions at the end: the widget only with the option `widget`;
in `suspended` the last schedule is served with the line "дані можуть бути неактуальні", in `closed` and `not_started`
nothing; the doctor's note is never shown; no per-doctor "do not publish" switch (the clinic's consent at the creation of
a key is enough).

Owner decisions (2026-12-20): add a search over the doctors by surname or speciality, and the clinic's brand colour from
the cabinet; no language switcher and no alert banner.

As built (differences from the text below):
- The page and the loader are a **separate** Vite build of the player (`vite.widget.config.ts`, output `dist-widget/`, copied
  by `deploy.sh` into `www/`), not a third entry: the board bundle (budget 112 KB) and the service worker precache get
  nothing. The worker treats `/widget` as a path of another app.
- The texts are `widget*` keys of the `board` group of `locales/` (no new group file).
- The cabinet tab and every `/api/widget-keys` route, reading included, are for `admin` only, and require an access
  record with the option (an organization without any access record is refused here, unlike other options, ADR 0017).
- "Regenerate" copies the label, sites, branch and the recorded consent to the new key.
- A revoke or a change of a key takes effect at once in the running process (the 60 s key cache is dropped).
- Unknown keys: after 30 different ones in a minute the address gets 429 for every key until the window ends.
- Search: one labelled field over the data already received (every word must be in the name or the speciality; case and
  apostrophe variants are ignored). No request, no `<form>` (the sandbox has no `allow-forms`); it only hides rows and
  floors, so the frame follows the new height. No search without doctors.
- Brand colour: `Organization.brandColor` in the field `brandColor` (strict `#rrggbb`, absent otherwise) paints the title
  bar, text black or white (`textOn`, at least 4.5:1 in every theme), set through the CSSOM, so the CSP of section 5 is
  unchanged. As on the board, it does not depend on the option `branding` (not enforced, ADR 0021).
- The `widget*` texts are removed from the player state: a screen never draws them.
- After the review and audit of 2026-12-20: a `suspended` cabinet may still revoke a key (`DELETE` only, in
  `READ_ONLY_EXEMPT`); the key limit of 300/min counts only answers that had to be built, so cached reads from a few
  addresses cannot switch a widget off; unknown `lang` and `zone` values are folded to existing ones before the cache
  key; a revoke that races with a key lookup is not cached; the journal keeps sites, branch and tails, and a replacement
  is its own action (`widget.key.regenerate`).
Extends: ADR 0027 (one origin, headers per zone), ADR 0021 (access modes, option `widget`), ADR 0035 (module boundaries, unscoped paths). Pairs with ADR 0029 (the reverse direction: we frame them).

## Context

A clinic wants the doctors' schedule on its own website. `widget.js` is placed on the clinic's page and inserts an iframe that shows our page `/widget/<publicKey>`.
Today every response of ours carries `frame-ancestors 'none'` and `X-Frame-Options: DENY` (ADR 0027); `/widget/` must be the one exception, with the ancestors named by the clinic.
Constraints: one origin, nginx under FastPanel (every location `=` or `^~`; the panel's regex for `*.js` would swallow `/widget.js`), Cloudflare in front (`/api/*` not cached), VPS 2 GB, `docs/SECURITY.md`: no personal data of patients, doctors' names only by the clinic's consent.

## Decision

### 1. Parts

| Part | Path | Served by |
|---|---|---|
| Loader | `GET /widget.js` | static file, built from `apps/player/src/widget/loader.ts` (no dependencies, <= 3 KB gzip), nginx `location = /widget.js` |
| Page | `GET /widget/<publicKey>?zone=&lang=&theme=` | Node route returns the built `widget.html` shell with its own headers (rule 5) |
| Data | `GET /api/widget/<publicKey>/schedule?zone=&lang=` | Node, public, no cookie, no session |
| Cabinet | `/api/widget-keys` (list, create, change domains, regenerate, revoke) | Node, `admin` only |

The page is a third entry of the player Vite build (`widget.html`, plain TypeScript, no React, own small CSS, strings from the shared `locales`), so no SSR: Node only adds headers to a static file and
swaps nothing in the body. Assets come from `/assets/` (hashed, already served).

### 2. Embedding and attributes

```html
<script src="https://display.itbells.app/widget.js" data-key="wk_..." data-zone="all|<floor number>" data-lang="uk" data-theme="light" async></script>
```

The origin in the snippet comes from `PUBLIC_URL` (never from `window.location` of the cabinet). The loader finds its own `<script>`, creates
`<iframe src=".../widget/<key>?zone=&lang=&theme=" sandbox="allow-scripts allow-same-origin" referrerpolicy="no-referrer" loading="lazy" title="..." style="border:0;width:100%">` after the script tag.
`allow-same-origin` is safe here: the parent is the clinic's origin, the framed page keeps OUR origin and cannot be reached from the parent (nothing else of ours runs in that frame); without it the page would
have an opaque origin and could not call its own API. No `allow-top-navigation`, `allow-popups`, `allow-forms`.
- `zone`: `all` or a floor number (zones are floors, ADR 0031). A key may be limited to a branch (`branchId`); `zone` can only narrow, never widen, the key's scope.
- `lang`: an enabled language code of the clinic; default `uk`; unknown falls back to `uk`; no language rotation (one language per widget; the clinic can place two).
- `theme`: `light | dark | contrast` (own palette, not the board theme; WCAG AA); unknown falls back to `light`. All three are validated by Zod on the server (values are never reflected into HTML).
- **Fallback, recommended for the careful:** the cabinet generator also gives the plain iframe (same attributes, `height="600"`, no script of ours on their site). Without the loader there is no
  auto height, only a scroll bar inside the frame.

### 3. Auto height through postMessage

Child to parent only: `{ type: 'medtablo-widget:height', v: 1, key, height }` with `height` an integer. The child does not know the parent origin (no referrer; `ancestorOrigins` is not portable), so
it uses `'*'`: the message carries a number and a public key, nothing secret. The loader accepts a message only if `event.origin === <origin of its own script src>` AND `event.source === iframe.contentWindow`
AND `type`/`v`/`key` match AND `height` is an integer clamped to 120..20000; everything else is ignored. The page never listens to `message`, so no parent-to-child channel exists. Height is sent after render and on
resize (`ResizeObserver`, throttled to 4/s).

### 4. Public key (read-only, not a credential)

- `publicKey` = `wk_` + 22 base64url characters from 128 bits of `crypto.randomBytes`; carries no organization id. It only allows READING the public schedule slice of rule 6. It is **not** an API key
  (SF-6 keys are hashed and shown once; they are another table) and is never accepted by any other route.
- Stored in plain text with a unique index: it is an identifier that already stands in the public HTML of the clinic's site, and the cabinet must show the snippet again; hashing would protect nothing.
- Revocation and regeneration: `revokedAt` set; "regenerate" = new row, old row revoked in one transaction. A revoked, unknown or wrongly formed key answers the same 404 (no oracle), with `frame-ancestors 'none'`.
  Effect <= 60 s because of the cache (rule 7). At most 5 active keys per organization (one per site or branch). Admin only. Every action in `AuditLog` (`widget.key.create|update|revoke`), key shown as its last 4 characters.
- Clinic confirmation when a key is created: a checkbox "Заклад отримав згоду лікарів на публікацію ПІБ в інтернеті" (CLAUDE.md: names only by the clinic's consent; publishing on the internet is wider than a lobby TV). The time and the user are in the journal. Without it, 400.

### 5. Allowed sites (`frame-ancestors`) and headers

The clinic lists the sites per key, `allowedOrigins` (<= 10): exact `https://host` or `https://*.host`, normalized and validated by the SAME shared function as ADR 0029 (punycode, no port, no userinfo, no IP,
no `localhost`, wildcard needs a registrable base, our hosts refused). No `http:` in v1. The header is built only from parsed hostnames, never from the raw string (no `;`, space or quote can pass: header
and directive injection). Empty list: `frame-ancestors 'none'` (the widget shows nothing until the clinic names its site, secure by default).

`/widget/<key>` response headers (Node, own set; the generic board CSP is not used):
`Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors <list|'none'>`,
`X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cache-Control: no-cache` (the list can change), `X-Robots-Tag: noindex`, and **no `X-Frame-Options`** (it cannot express a list and the old DENY would win).
**Never `'self'` and never `*` in the `frame-ancestors` of `/widget/`** (the list is built only from the clinic's parsed `https` hosts): with the iframe block of ADR 0029 on the board, `'self'` would let the board frame the widget, and `*` would let any
page do it; the widget path would then become a way around `frame-ancestors 'none'` of every other path of ours. A test of the header builder asserts that neither token can appear, whatever the clinic types.
`frame-ancestors` is checked against the whole ancestor chain, so a clinic site that is itself framed by the board of ADR 0029 or by an unlisted site is refused; the board origin is never allowed.
`/widget.js`: `Content-Type: application/javascript`, `nosniff`, `Cross-Origin-Resource-Policy: cross-origin`, `Cache-Control: public, max-age=300` (stable path, backward compatible changes only; a breaking change gets `/widget.v2.js`).
`/api/widget/*`: `Access-Control-Allow-Origin` is NOT set (the page is same-origin to it); `Cache-Control: public, max-age=60`; Cloudflare keeps bypassing `/api/*`.

### 6. What the widget shows

Only: clinic name and its brand colour, floor/zone names, per doctor: speciality, name (translated or transliterated as on the board), cabinet, hours Mon-Fri, "прийому немає" (`isOff` or empty hours). **Not**: `note` (free
text may hold private reasons; v1 excludes it), shelters, alerts, queue calls, screens, counts, ids, timestamps beyond the date of the last update, no photos. No alerts on purpose: a website can be stale or
cached, and an air-raid warning from a cached widget is a safety risk; the board stays the one place. No patient data exists in this slice. The page has no cookies, no analytics, no third-party requests (CSP enforces it).
Anti-scraping, honestly: the key is a public capability and a page address, so a determined person can read the same data the clinic prints on its site; `frame-ancestors` does not stop a direct visit or a server-side fetch.
Controls: random key, 404 for unknown keys, `noindex`, rate limits (rule 7), no bulk endpoint, no ids to enumerate, minimal fields.

### 7. Rate limit and cache

- App: per key 300 requests/min and per client address (`CF-Connecting-IP`, trusted ranges only, existing `client-ip.ts`) 60/min on `/api/widget/*` and `/widget/*`; 429 with `Retry-After`; a global cap on distinct unknown keys per address (30/min) against key guessing.
- Cache: in-process, key `(publicKey, zone, lang)`, 60 s TTL, at most 500 entries (LRU) so a flood of parameters cannot grow memory; invalidated by the same data-change signal as the player state version. Key lookup is cached 60 s too (so revoke takes <= 60 s).
- nginx: new zone `widget` in `deploy/nginx-zones.conf` (`limit_req_zone`, coarse: behind Cloudflare `$remote_addr` is a Cloudflare address), `limit_req zone=widget burst=40 nodelay` on `^~ /widget/` and `^~ /api/widget/`. A Cloudflare rate-limit rule for the same paths is added in `deploy/cloudflare.md`.

### 8. Link with the access (Entitlement)

The option `widget` already exists in the CHECK (`queue|widget|api|branding`), so no change. Rules, one function `widgetAllowed(org)` using `entitlements.check` (cache 60 s):
- cabinet routes `/api/widget-keys*`: gated by option `widget` through the default-deny hook (`access-mode-options.ts`: 403 `option_disabled`); the tab shows "Опцію вимкнено";
- public routes serve the data when the `medical` access has the option and the status is `trial`, `active` or `past_due`; also `suspended` serves the last schedule (the schedule is unchanged and read-only, ADR 0021) with the page showing a small "дані можуть бути неактуальні" line; `closed`, `not_started`, no access or option off: the page and data answer a neutral "Віджет недоступний" (HTTP 200 for the page so the clinic sees text, 404 for the data) and no doctor data leaves the server.
  Open point for the owner (question 2): serve or not in `suspended`.
- The migration command `migrate-existing-org` already gives the pilot all four options.

### 9. Storage and migration

One additive migration, one new table, applied by ONE schema task at a time (after R2.5; R2.6 is not used, ADR 0029 has no migration):

```
model WidgetKey {
  id             String    @id @default(cuid())
  organizationId String
  publicKey      String    @unique
  label          String    @default("")        // "Сайт клініки", <= 80
  branchId       String?                       // scope; null = all branches the access covers
  allowedOrigins String[]  @default([])        // <= 10, normalized
  consentAt      DateTime                      // clinic's confirmation (rule 4)
  consentBy      String                        // user id
  createdAt      DateTime  @default(now())
  revokedAt      DateTime?
  lastSeenAt     DateTime?                     // written at most once per 10 min per key
  @@index([organizationId])
}
```

It is a tenant model (`TENANT_MODELS`); the public lookup by `publicKey` goes through a new reviewed unscoped path `widget/unscoped.ts` (read only, like `auth/unscoped.ts`, ADR 0035) and then
every query is built with `forOrganization(row.organizationId)`; cabinet code uses the tenant client. Repetition per `docs/UPGRADE_PLATFORM.md` (rehearsal on a copy, a row in the migration table). CHECKs: `cardinality(allowedOrigins) <= 10`, `publicKey` format, `label` length.

## Files to change (developer, after the ADR 0029 shared helper exists)

- `apps/server/prisma/schema.prisma` + migration `*_widget_key`; `tenant.ts` / `tenant-relations.ts` classification; `docs/UPGRADE_PLATFORM.md` migration table.
- `packages/shared/src/schemas/widget.ts` (new: query and response Zod schemas, key format, `zone/lang/theme` enums), reuse `parseOrigin` from `embed.ts` (ADR 0029).
- `apps/server/src/widget/`: `routes.ts` (public data + page), `keys-routes.ts` (cabinet), `unscoped.ts`, `service.ts` (slice builder, cache), `headers.ts` (`widgetPageCsp(origins)`), tests; registration in `app.ts`; hook table in `access-mode-options.ts` and its route-table test; rate limit in `api-rate-limit.ts` config.
- `apps/server/src/security-headers.ts`: `zoneOf` returns a fourth zone `widget` for `/widget/` and `/api/widget/`; the global `onSend` hook must not overwrite the route's own CSP for `/widget/` (today it replaces everything in zone `other`).
- `apps/player/src/widget/{loader.ts,page.ts,widget.css}`, `apps/player/widget.html`, Vite config entry; `locales/uk|en` keys `widget.*`.
- `apps/admin/src/features/widget/` ("Віджет для сайту": keys, domains, consent, scope, generator of both snippets with copy button, preview of the snippet only, no live iframe in the cabinet; admin edits, others read).
- `deploy/nginx-fastpanel.conf` and `deploy/nginx-site.conf`: `location = /widget.js` (static from the release `www/`), `location ^~ /widget/` and `^~ /api/widget/` proxied to Node, with `proxy_hide_header` for every security header the backend sets and a hand-written `add_header` set WITHOUT `X-Frame-Options` and WITHOUT the server-level CSP (the location's `add_header` cancels the inherited ones; for `/widget/` the backend CSP must reach the browser exactly once; copy the pattern of `/api/platform/`); zone `widget`; tests in `tests/deploy-nginx-fastpanel.test.ts` (no `X-Frame-Options DENY` on `/widget/`, still present everywhere else).
- `deploy/nginx-zones.conf`, `deploy/cloudflare.md` (rate-limit rule, `/widget.js` may be cached by Cloudflare for 5 min, `/widget/*` and `/api/widget/*` bypass), `docs/DEPLOY_DISPLAY.md` step 9 curl checks, `docs/SECURITY.md`, `docs/USER_GUIDE.md` (section for clinics, with the plain iframe variant), `docs/adr/README.md`.

## Tests

Keys: format and entropy, unknown/revoked/malformed answer identically; regenerate revokes the old one; limit 5; roles (`admin` only, other organization cannot touch a key, public route never leaks `organizationId`); consent required; journal.
Origins: the shared table tests of ADR 0029 plus header injection (`;`, newline, space, `'none'`), empty list gives `'none'`, our hosts refused. Headers: `/widget/<key>` has exactly one CSP with the client's list and no `X-Frame-Options`; every other path still has `DENY`; `/widget.js` type and CORP.
Data: only the allowed fields (a snapshot test fails on any added field; `note` absent), zone narrowing within a branch-scoped key, language fallback, `isOff`, translit; no doctor ids. Access: each status x option; `closed` returns no doctor data; cache 60 s and LRU bound (parameter flood does not grow memory); revoke effective after the TTL; rate limits and 429; guessing limit.
Loader (jsdom): rejects messages from another origin or another source window, wrong `key`, non-integer or out-of-range height; applies a valid one; no `message` listener in the page. E2E (Playwright, a test host page on a second hostname): script variant and plain iframe, height follows content, framing from an unlisted origin is refused, screenshots in `docs/screenshots/`. Accessibility pass (contrast of three themes, keyboard, 320 px width).

## Risks

- Supply chain: `widget.js` runs in the clinic's page with its full rights, so a compromise of our server is a compromise of every clinic site using the loader. Controls: tiny file, no dependencies, same-origin only, never evaluates anything, plus the plain-iframe fallback as the safer documented choice. SRI is impossible for a mutable path.
- Publishing names on the internet is wider than the lobby TV; consent is a checkbox, not a legal proof (owner/clinic responsibility, text in the USER_GUIDE).
- Header handling in nginx is the easiest place to get wrong (duplicated or inherited CSP, leftover `X-Frame-Options: DENY` makes the widget blank); the nginx test and a real `curl -sI` after deploy are mandatory.
- The `onSend` hook of `security-headers.ts` overwrites CSP in zone `other`; if the new zone is missed, the widget breaks silently (test above).
- Scraping and load from public keys; mitigated, not prevented (rule 6).
- Cloudflare edge cache of `/widget.js` serves an old loader for 5 min after a release; acceptable because of backward compatibility.

## Questions for the owner

Answered on 2026-12-19, see "Owner decisions" at the top.
