# ADR 0029: iframe block on the board (SF-8, task R3.1)

Date: 2026-12-18. Status: accepted (2026-12-18; the code of R3.1 is written, the security audit of R3.1 is still required before merge).
Extends: ADR 0026 (ticker, the other owner exception), ADR 0027 (zones and headers), ADR 0036 (board settings bag).
Owner decision: the exception to "Чого не робити" in `CLAUDE.md` is confirmed (2026-12-18, open question 7 of `docs/QUESTIONS.md`).

## Context

An `admin` of a clinic pastes a URL (not HTML, not script); the board shows that page in a zone of the layout (for example the clinic's news page).
Constraints: the board is a static page served by nginx (`= /`, FastPanel; `deploy/nginx-fastpanel.conf`), cached by a Service Worker and
shown offline. Its CSP is `boardCsp()` (`apps/server/src/security-headers.ts`) with no `https:`, and nginx repeats the same text (a test compares
them). The organization is unknown until a screen is paired, so a static CSP cannot name the allowed hosts. One origin carries the board, the
superadmin and the cabinet (ADR 0027), so a framed page of OUR origin would be fatal: with `sandbox="allow-scripts allow-same-origin"` a
same-origin frame can reach `parent.document` and remove its own sandbox, and then act in the board origin.

## Decision

### 1. CSP `frame-src`: static `https:` on the board only, the allowlist is enforced by the server and by the player

Options considered:

| Option | Verdict |
|---|---|
| A. Per-organization `frame-src` header on the HTML of the player | Rejected. The HTML is static (nginx, Service Worker, offline), the organization is not known before pairing; it would need SSR or a dynamic HTML route, which `architecture` forbids, and it would break the cache. |
| B. Static `frame-src https:` in the board CSP + allowlist checked on save (server) and before render (player) | **Chosen.** One more directive in one place; no change in caching; works offline; the same string in code and nginx (existing test keeps them equal). |
| C. B + a `<meta http-equiv="Content-Security-Policy" content="frame-src <allowlist>">` inserted by the player before it creates the frame | **Added after review (2026-12-18), together with B.** Policies intersect, so the board keeps `frame-src https:` from the header and gains the exact allowlist; the browser checks `frame-src` for every navigation of a nested frame, redirects and self-navigation of the framed page included (verified in Chromium by e2e: a redirect and a `location.href` to a foreign https host are refused and never requested). A meta policy cannot be taken back, so the player remembers what it applied; when a later state has a different list (a host not covered, or a host removed by the clinic), it reloads the document once (a fresh document starts with no policy) instead of drawing a frame the browser would refuse. Not verified: older Android WebViews (to check on the emulator). |

Why B is acceptable: `script-src 'self'` stays, so nobody can make the board create a frame except our own code; the URL reaches our code only from the
validated state. `frame-src https:` is added ONLY to `BOARD_DIRECTIVES` and to the board location of nginx. The `superadmin` and `cabinet`
policies stay as they are (they fall back to `default-src 'self'`, i.e. no foreign frames); the comment in `DIRECTIVES` about a board preview is removed:
**there is no iframe preview of the board in the cabinet** (it would need `frame-ancestors 'self'` on the board). The cabinet shows the form, the
check result and a static sketch of the layout. Every response of ours keeps `frame-ancestors 'none'` and `X-Frame-Options: DENY` (the only exception is
`/widget/`, ADR 0040), so even a redirect of the framed site back to our host is refused by the browser: a second line behind rule 3.

### 2. Storage: no migration

The block is one optional key `embed` in the board settings bag `Settings.langRotation` (ADR 0026/0036 pattern: own writer in `settings/`, whole object
read and rewritten with foreign keys kept, SERIALIZABLE with conflict retry, no write when unchanged; player state keys `.catch(undefined)`). One block
per organization, shown on all its screens. **R2.6 is not needed** (the move to `Settings.board` that ADR 0036 mentions stays deferred; the widget
migration of ADR 0040 does not bundle it, to keep one schema task at a time).

```
embed: {
  enabled: boolean,
  url: string,                       // normalized https URL, <= 2048 chars
  placement: 'right' | 'bottom',     // zone of the layout; ui-designer fixes the exact geometry
  sizePct: 20..30 (right) | 20..35 (bottom),  // share of the room; a stored value outside the range is read as the nearest bound
  allow: string[],                   // allowlist, <= 20 entries (rule 3)
  probe?: { state: 'ok' | 'blocked' | 'unreachable' | 'redirect_off_list' | 'inconclusive', at: ISO, reason?: string }
}
```

Player state gets `embed?: { url, placement, sizePct, allow, ownDomains, probe }` (absent when disabled, empty, or the access is `closed`). The URL and the allowlist are
public to anyone holding a screen token and visible in the DOM: the admin form says so ("do not paste addresses with a secret token"). The journal
stores the host, never the path or query.

### 3. Allowlist and URL rules (one shared function in `packages/shared`, used by server, player and admin)

Entry syntax: an exact host (`example.com`) or `*.example.com` (every subdomain of any depth, NOT the apex; the apex is a separate entry).
A bare `example.com` never matches `www.example.com`: subdomains are explicit.

Normalization of an entry and of the URL host: trim, NFC, lower case, IDN to punycode (`URL`/`domainToASCII`; both forms are shown in the admin UI to make
look-alikes visible), no trailing dot, no scheme/path/port in an entry. An entry that does not survive the round trip is refused.

Refused (400 with a code, the same function runs again at render time in the player):
- scheme other than `https` (`http`, `javascript:`, `data:`, `blob:`, `file:`, `//host`); explicit port of any kind (also `:443`); userinfo (`user:pass@`);
- IP literals in any notation (decimal/hex/octal forms are normalized by the URL parser first, then `net.isIP`; IPv6 in brackets), `localhost`, `*.localhost`,
  hosts without a dot, reserved suffixes (`.local`, `.internal`, `.lan`, `.home.arpa`, `.onion`, `.test`, `.example`, `.invalid`);
- a wildcard whose base is a public suffix or has fewer than two labels (`*.com`, `*.ua`, `*.com.ua`): checked with the public suffix list (`tldts`, new dependency,
  no sub-dependencies, runs only on save and in the player);
- **our hosts**: every host of `PUBLIC_URL`, `CABINET_ORIGIN`, `PLATFORM_ORIGINS`, plus the whole registrable domain of each of them (so `display.itbells.app` and
  `itbells.app` and every sibling subdomain), and, in the player, `location.hostname` and its registrable domain. The check is on the URL host AND on every allowlist entry
  (an entry `*.itbells.app` is refused as well). This is the rule that protects `allow-same-origin`.
- a URL whose host does not match the allowlist; an allowlist entry that is equal to a host in the deny list after normalization.

The URL may carry a query (<= 2048 chars in total), fragments are dropped.

Redirects: the browser follows redirects inside the frame, and the static CSP cannot stop a hop to another host. Mitigations: (a) the probe (rule 5) follows
at most 3 redirects and requires each hop to pass the same rules, otherwise `redirect_off_list` and the board shows the stub; (b) the sandbox (rule 4)
limits what a hostile page can do; (c) a hop to our own host is refused by `frame-ancestors 'none'`. The residual risk of an allowlisted site that redirects (or navigates its own frame) to a site outside the list is
**closed by the meta policy of option C** (rule 1): the browser refuses the hop. What stays: an allowlisted site that itself turns hostile inside its own page, and a browser or WebView that ignores a meta policy
(then the sandbox and the stub on a probe failure are the limits). The clinic chose to trust the listed site.

**Our own hosts in the player.** The server sends `ownDomains` (the registrable domains of our hosts, worked out with the real Public Suffix List) in the state, and the player denies exactly those
(`playerEmbedContext`). Without the field (a state of an older server) the player falls back to `APPROX_RULES` (registrable = last two labels): a superset that only denies MORE, so a board on `*.com.ua`
would refuse every `*.com.ua` address until the server sends the field. The list itself (about 110 KB) is not in the player bundle; `scripts/check-player-bundle.mjs` fails the build if it gets there
(the marker is cut from the installed `tldts` and must be found in the admin bundle, or the check proves nothing). The list of our hosts (`ownHostsOf`) takes `PUBLIC_URL`, `CABINET_ORIGIN`, `PLATFORM_ORIGINS` and `CORS_ORIGINS`.

**Short network trouble.** A cached state, or one older than `OFFLINE_BADGE_AFTER_MS` (120 s), gets the "no connection" stub; a shorter blip keeps the loaded page on purpose, so the foreign site is not reloaded
on every failed poll. **After a failure** (no `load` in 20 s) the stub gives way to a new attempt every 5 minutes.

**Layout.** Beside the schedule (`right`) the share is 20 to 30 % of the width (the table keeps readable day columns, about 137 px each at 1920) and the alert side map is not shown next to it; below (`bottom`)
20 to 35 % of the height. The framed page is laid out as on a 1920 px screen and scaled by `board width / 1920` (`transform: scale`), so a 4K board shows what a 1080p one does; the page must fit without scrolling
(nothing scrolls on a board), and the form says so.

### 4. The element

`<iframe src=... sandbox="allow-scripts allow-same-origin" referrerpolicy="no-referrer" allow="" loading="eager" title=...>`. Never `allow-top-navigation*`,
`allow-forms`, `allow-popups*`, `allow-modals`, `allow-downloads`, `allow-pointer-lock`, `allow-presentation`. `allow=""` withholds every Permissions Policy feature (no
autoplay with sound that could mask the siren, no camera, no geolocation). The attributes are built in one component and a test asserts the exact string. The
frame is NOT rendered at all (unmounted, not only hidden) during an alert, the "Відбій" screen, the closed access state, a first load without the state, and when the device is
offline (a "Немає зв'язку" stub appears instead of the browser's error page). It mounts again after the alert, which reloads the page.

The Android wrapper (`apps/android`) must not block sub-frame navigations in `shouldOverrideUrlLoading` and must keep third-party cookies at their default; the android-developer
checks it on the emulator. WebView on weak boxes (Mi Box S): one frame only; the nightly reload (ADR 0036) frees leaks.

### 5. "The site forbids embedding": server probe + timeout

A cross-origin frame blocked by `X-Frame-Options` or `frame-ancestors` still fires `load` and cannot be inspected, so the client alone cannot tell. Decision:
- When the admin saves the block and by the button "Перевірити", the server makes ONE request to the URL and reads only the response headers: `X-Frame-Options`
  (`DENY`, `SAMEORIGIN`, `ALLOW-FROM`) and `Content-Security-Policy: frame-ancestors` (anything other than `*` or `https:`-wide patterns that do not cover the board host; `'none'` and
  `'self'` mean blocked). Result into `embed.probe` (`ok | blocked | unreachable | redirect_off_list`) with the time. The board shows the stub at once only for `blocked`
  and `redirect_off_list` (a definite answer), and shows the frame for `ok`, `unreachable`, `inconclusive` or no probe: one timeout or 5xx while saving must not hide a working page until someone checks again. For `unreachable` and `inconclusive` the cabinet says "could not check", never "allowed". A 401, 403 or 429 answer to OUR request (a login page, a bot filter, a rate limit) is `inconclusive`:
  it says nothing about a browser on the board, so the cabinet explains it ("перевірте її на екрані"). Other failures (timeout, network, 4xx/5xx, bad redirect) are `unreachable`.
- The player also has a timeout: no `load` event within 20 s means the stub. The stub is neutral text ("<host> не дозволяє показ на табло", uk/en keys), the technical reason is shown only in the cabinet.
- The probe is an SSRF surface and gets its own module `apps/server/src/settings/embed-probe.ts` with: https only, the socket connects to the address validated inside its own
  `lookup` (`node:https` + `guardedLookup` of `queue/ssrf.ts`, so there is no gap for DNS rebinding), loopback/private/link-local/CGNAT/multicast/metadata ranges refused for every hop (the policy of `queue/ssrf.ts`), no cookies, no credentials, a fixed generic
  User-Agent, 5 s timeout, 3 redirects at most, the body is never read (the request is aborted after the headers), at most 6 probes per minute per organization and ONE running probe per organization
  (a clinic is never refused because another is busy; the process-wide cap of 50 is only a safety limit). A re-probe job is NOT added (the admin sees the date of the last check and the button); a sudden change of the site policy is covered by the timeout stub only partly: stated risk.

### 6. Limits, roles, journal

One block per organization; 20 allowlist entries; entry <= 253 chars; URL <= 2048; the JSON of `embed` <= 8 KB. Roles: `GET /api/settings/embed` any role (the allowlist and probe, not secret);
`PUT /api/settings/embed`, `POST /api/settings/embed/probe`: **`admin` only** (and `owner` as admin); `editor` and `viewer` get 403 (unlike the ticker: the allowlist is a security setting). Access modes: writes
are blocked in `suspended`, `not_started`, `closed` by the existing hook; the board does not show the block in `closed`. The journal (`AuditLog`): `embed.update` with the changed fields, the
host, `embed.allow.add` / `embed.allow.remove` with the entry in full (a domain is not secret), `embed.probe` with the state; never the path or the query.
An unknown key in the body is a 400 (strict Zod).

### Threat model

| Threat | Control |
|---|---|
| Our own origin framed with `allow-same-origin` (sandbox escape) | The deny list of our hosts and registrable domains on save and in the player; our `frame-ancestors 'none'` and `X-Frame-Options: DENY` on every path; test on a redirect to our host. |
| Clinic admin account takeover embeds a hostile page | Only that clinic's screens are affected; allowlist change is admin only and audited; sandbox without top-navigation, forms, popups; no referrer; no permissions. Not a data path to the cabinet (different origin, no cookie of ours). |
| Allowlisted site redirects or navigates its frame to a foreign site | Closed by the meta `frame-src` of option C (browser refuses and never requests it; e2e). |
| Allowlisted site turns hostile in its own page | Residual; sandbox without top-navigation, forms, popups; no permissions. |
| `frame-src https:` on every non-zone response, JSON of `/api` included | Accepted: a CSP on a JSON response is inert (no document to frame), and nginx sets the same string for the whole board server block, so code and nginx stay equal (tests compare them). Narrowing it to HTML would make the two differ. |
| Look-alike domain (`exarnple.com`, IDN homograph) | Punycode and Unicode both shown; exact hosts by default; wildcard needs a registrable base. |
| URL parser tricks (`https://good.com@evil.com`, `https://evil.com\.good.com`, `%2e`, decimal IP) | Parse with `URL` first, compare the parsed `hostname`; userinfo and port refused; the same function in server and player; table-driven test. |
| SSRF through the probe | Rule 5 (pinning, ranges, no body, limits). |
| Frame covers or silences the alert | Unmounted during alerts; `allow=""`; z-order below the alert layer; test. |
| Weak box memory | One frame; nightly reload; admin switch `enabled`. |
| Secret in the URL leaks to boards | Warning in the form; the board state is public to a screen token anyway; journal has no path. |

## Files to change (developer)

- `packages/shared/src/schemas/embed.ts` (new: Zod `embedSettingsSchema`, `parseEmbedUrl`, `normalizeAllowEntry`, `matchesAllow`, `isOwnHost`), export from `packages/shared/src/index.ts`; extend the player-state schema with the optional `embed` (`.catch(undefined)`).
- `apps/server/src/settings/embed-routes.ts`, `embed-probe.ts` (+ tests), registration in `settings/routes.ts`; read the key in the player state builder (`apps/server/src/player/` or the module that builds `/api/player/state`) and bump the state version on change; role map in the route table test.
- `apps/server/src/security-headers.ts`: `BOARD_DIRECTIVES` gets `"frame-src https:"`, the comment on the cabinet is corrected; its tests.
- `deploy/nginx-fastpanel.conf` and `deploy/nginx-site.conf`: the same `frame-src https:` in every board CSP string (server-level `add_header` and each location that repeats it); the existing text-comparison test stays green. `docs/DEPLOY_DISPLAY.md` step 9: add a `curl -sI / | grep frame-src` check.
- `apps/player/src/board/EmbedBlock.tsx` (+ css, i18n keys `embed.*` in `locales/uk` and `locales/en`), layout slot in the board view, hook into the alert state.
- `apps/admin/src/features/appearance/EmbedSettings.tsx` ("Блок на табло": URL, allowlist, placement, size, probe result, "Перевірити"; visible to `admin`, read-only to the others).
- `docs/SECURITY.md` (new section), `docs/USER_GUIDE.md` (the client section), `docs/platform/SPEC-PLATFORM.md` (mark SF-8 done), `docs/adr/README.md`.
- No Cloudflare change (headers pass through; the frame loads from the third party directly). `deploy/cloudflare.md`: one line that the board CSP carries `frame-src https:` on purpose.

## Migrations

None (R2.6 is cancelled). New dependency: `tldts` (needs the code-reviewer's note in `docs/PROGRESS.md`).

## Tests

Unit, table driven, run on server, player and admin through the shared function: `javascript:`, `data:`, `blob:`, `http:`, `//host`, port, `:443`, userinfo, `https://good.com@evil.com`, backslash and `%2e` forms,
IP in decimal/hex/octal/IPv6, `localhost`, single label, reserved suffixes, trailing dot, upper case, IDN and punycode, wildcard on a public suffix, apex versus `*.` entry, our hosts and sibling subdomains,
URL host not in the allowlist, length limits, strict body. Server: roles (admin 200; editor, viewer, other organization 403/404), each access mode, the journal content (no path, no query), concurrent writers keep
`ticker`, `boardView`, `nightReload`. Probe: `X-Frame-Options` variants, CSP `frame-ancestors` variants, redirects (to a private IP, to an off-list host, 4 hops), DNS rebinding (second answer is private), timeout, rate limit.
Headers: the board CSP contains `frame-src https:` and the zones do not; nginx text equals the code. Player: exact iframe attributes, unmounted during red and yellow alerts, "Відбій", closed access and offline, stub on timeout and on `blocked`, offline cache keeps the state. E2E (Playwright, stub site on a second local hostname): frame visible, alert hides it, screenshots in `docs/screenshots/`.

## Risks

- The static `frame-src https:` is wider than the allowlist; the second check is in our code. A bug in `parseEmbedUrl` is therefore the central risk: one function, table tests, security-auditor review. 
- The probe is new SSRF surface (rule 5); if the auditor rates it too risky, the fallback is the timeout stub plus a manual "the site is shown" confirmation by the admin.
- Memory and CPU of a third-party page on weak boxes; clinics may blame the board for a slow site: the switch and the stub help; measure on Mi Box S (performance-engineer).
- Mixed ownership of the exception: the line in `CLAUDE.md` must stay limited to one block and no HTML.

## Questions for the owner

**Answered by the owner on 2026-12-18:** (1) free for every access that is not `closed`; (2) one block per clinic on all screens in the first version. Implementation notes: the board uses `APPROX_RULES` instead of the Public Suffix List (bundle budget, ADR 0006): see `docs/SECURITY.md`, section R3.1; the probe reuses the SSRF code of the queue (`queue/ssrf.ts`) with node `https` instead of undici; the cabinet journal writes `embed.allow.add/remove` as separate rows.

1. (Answered above.) Is the block a paid option? Today it is not gated (the option list `queue|widget|api|branding` is a database CHECK; a new `embed` option would need a migration). Default: free for every access that is not `closed`.
2. One block per clinic on all screens is enough for v1 (a per-floor block is a later JSON extension, no migration)?
