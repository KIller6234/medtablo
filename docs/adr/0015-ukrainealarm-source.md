# ADR 0015: Alert source replaced by Ukraine Alarm (API v3)

Status: accepted (customer decision, 2026-12-06). Supersedes ADR 0013 for: provider, API, level mapping, request budget, per-hromada polling and everything that exists only because of the alerts.in.ua limits. ADR 0013 stays valid for the decisions listed under "Kept from ADR 0013".

## Context

The alerts.in.ua token never worked (401, `docs/PLAN.md` A.5). The customer chose Ukraine Alarm (https://api.ukrainealarm.com, API v3, Stfalcon) and supplied a key. The API was probed with it; samples (public data, no secrets) are in `/home/yusig/ukrainealarm-samples/{regions,alerts,status}.json` plus `*.headers.txt`. Facts relied on below:

- Auth: `Authorization: <key>` AS IS, no "Bearer" (not tried with Bearer; we do not use it). Key: 41 chars. Cloudflare in front (`server: cloudflare`, `cf-cache-status: DYNAMIC`); no ETag / Last-Modified / Cache-Control.
- `GET /api/v3/regions` (204 KB): `{ states: [ { regionId, regionName, regionType: "State", regionChildIds: [ District { regionChildIds: [ Community ] } ] } ] }`. 30 top-level "states": 24 oblasts, Crimea (`9999`, no children), Kyiv city (`31`), three city-communities that the provider lists as top-level "State" (`564` Zaporizhzhia, `926` Mykolaiv, `1293` Kharkiv) and a test region (`0`). 1606 ids in total (30 State, 122 District, 1454 Community), ids unique. Sevastopol is absent.
- `GET /api/v3/alerts` (45 entries, 20 KB): a flat array of regions that have alerts: `{ regionId, regionType, regionName, regionEngName, lastUpdate, activeAlerts: [ { regionId, regionType, type, lastUpdate, activeAlertLevels: [ { alertLevel: "Red"|"Yellow", reason, createdAt } ] } ] }`. Semantics read from the sample: an entry of type District/State carries only its own alert; an entry of type Community carries its OWN alerts (`type` AIR / ARTILLERY / URBAN_FIGHTS) AND a copy of the alert inherited from its parent DISTRICT (`activeAlerts[].regionId` is the district id, e.g. Nikopol community 351 lists AIR 351 plus AIR 47 "Nikopolskyi raion"). So alert identity is `(activeAlerts[].regionId, type)`, never the entry's own `regionId`, and the same district alert appears many times. Full-oblast alerts appear as `regionType: State` (Luhansk 16 Red since 2026-11-02; the three city-communities 564, 1293 as top-level State entries). An oblast declared by listing all its districts has NO State entry (sample: Donetsk 8/8 districts Red, Zaporizhzhia 5/5 Red, no State entries). Crimea has a permanent stale AIR Red from 2022-12-10. Front-line communities show long-living community AIR alerts (Lypetska AIR Red from 2026-03, Pokrovska/Chervonohryhorivska AIR Yellow from 2026-09).
- `GET /api/v3/alerts/status` -> `{ "lastActionIndex": <number> }` ("use to check whether data needs refreshing"); `GET /api/v3/alerts/{regionId}`; history endpoints (not used); webhook `POST/PATCH/DELETE /api/v3/webhook` (new sirens and all-clears; needs a public HTTPS endpoint).
- The rate limit is very low and unknown: a 429 (`The number of requests in 1 minute has been exceeded. Please wait 60 seconds`, `Retry-After: 60`, text/plain from Cloudflare) came after about 5 requests inside a minute; one request per 65 s works. The customer's cabinet/docs should state the exact number (open question 1).

## Decisions

### 1. Polling: one `GET /api/v3/alerts` per interval, for ALL organizations; no `/alerts/status`

- One shared snapshot for the whole process. Never per organization, never per region: `/alerts` already contains every region, so the number of clinics and of configured regions costs 0 extra requests. The old per-hromada requests, the 8/min budget, round robin, the 30-uid cap and the "hromada snapshot older than 10 min" rule disappear (Kept/Dropped below).
- **`/alerts/status` is deliberately NOT used.** The limit is per REQUEST (the 429 text counts requests), not per byte. A status check followed by `/alerts` on change costs 2 requests exactly when something is happening (alerts change every few minutes in a wave), while a plain `/alerts` poll costs 1 always and the payload is 20 KB. Status would only help if the limit were weighted by cost, which nothing indicates. It stays available as a later optimization if the customer's docs say so (the poller is one function, swapping is small). No forced "every N min" refresh is needed because every poll is a full read.
- **Budget:** a process-wide governor (`budget.ts` kept, new numbers): default `UKRAINEALARM_POLL_INTERVAL_SEC = 30` (allowed 20-300; below 20 the value is clamped with a warning) and a hard rolling cap `UKRAINEALARM_MAX_REQ_PER_MIN = 2` (allowed 1-6). So normally 2 requests/min, never more; every request of the service (poll, forced poll, later webhook-triggered poll) passes the governor. The measured evidence (429 at about 5/min, 1 per 65 s OK) suggests the real limit is above 2/min, but the margin is unproven: the defaults are the largest design we dare, and both are env knobs, so an unlucky limit of 1/min is fixed by configuration without a release.
- **Adaptive backoff:** on 429 wait `max(Retry-After, 60 s)` (capped 5 min; no header = 60 s), then run at TWICE the configured interval (never above 300 s) and return to the configured interval after 10 consecutive OK polls. Other errors: 30, 60, 120, 240 s, then 5 min (as in ADR 0013). The first poll after start: 2-5 s jitter (kept).
- **Latency, accepted:** a real alarm reaches the boards after the provider's own lag + up to one interval (30 s) + the realtime path (<= 5 s): typically < 40 s, up to about 70 s when a 429 pushed the interval to 60 s, up to about 130 s in the worst degraded mode. This is no worse than the alerts.in.ua design (30 s). It is an information screen, not a siren network; `docs/ALERTS.md` and the admin guide say so.
- **Webhook = later optional task (U.11), not designed on guesses.** The provider's webhook schema, signing and retry behaviour are unknown, so nothing is built now. The structure that makes it cheap later: the service has one normalizer `normalizeAlerts(json) -> AlertSnapshot` and one evaluator `ingest(snapshot, source: 'poll' | 'push')` (all organizations re-evaluated, in-memory states, `changes.touch`). A webhook handler may then (a) only TRIGGER an immediate governed `/alerts` fetch (payload never trusted, so the unknown schema does not matter; abuse is bounded by the governor), or (b) feed `ingest` directly once the schema is known. Preconditions for U.11: customer supplies the webhook docs, a public HTTPS route behind Cloudflare, a random secret path segment or the provider's documented signature, and polling stays as the safety net (push lowers latency, never replaces polling). Polling alone is the supported baseline.

### 2. Settings, region ids, selection of a community/district

- **Our 27 oblast slots stay.** `alerts.oblast` (index 0-26, order of `ALERT_OBLASTS`) remains the persisted value, the map slot index and the board's highlighted contour: no DB migration, no player change for the index. A static, committed table in `packages/shared/src/alerts/level.ts`, `ALERT_OBLAST_REGION_IDS` (index -> provider id), is the mapping layer; a test asserts that every Ukrainian name in `ALERT_OBLASTS` matches the provider name of that id in the regions snapshot (guards the "stable by name" requirement):

  | idx | oblast | id | idx | oblast | id | idx | oblast | id |
  |---|---|---|---|---|---|---|---|---|
  | 0 | АР Крим | 9999 | 9 | м. Київ | 31 | 19 | Сумська | 20 |
  | 1 | Волинська | 8 | 10 | Київська | 14 | 20 | Тернопільська | 21 |
  | 2 | Вінницька | 4 | 11 | Кіровоградська | 15 | 21 | Харківська | 22 |
  | 3 | Дніпропетровська | 9 | 12 | Луганська | 16 | 22 | Херсонська | 23 |
  | 4 | Донецька | 28 | 13 | Львівська | 27 | 23 | Хмельницька | 3 |
  | 5 | Житомирська | 10 | 14 | Миколаївська | 17 | 24 | Черкаська | 24 |
  | 6 | Закарпатська | 11 | 15 | Одеська | 18 | 25 | Чернівецька | 26 |
  | 7 | Запорізька | 12 | 16 | Полтавська | 19 | 26 | Чернігівська | 25 |
  | 8 | Івано-Франківська | 13 | 17 | Рівненська | 5 | 18 | м. Севастополь | null (not in the provider) |

  Slot 18 has no provider id, slot 0 is ignored by rule (see 3): both are "no data" slots, and an organization may still select them but will never get a real alert (the admin form says "Для цього регіону джерело не надає даних").
- **The three city-communities** (`564` -> slot 7, `926` -> slot 14, `1293` -> slot 21) are listed by the provider as top-level "State", but for us they are communities of their oblast. The static hierarchy file assigns them `parent = oblast id` explicitly (`syntheticParent`). Kyiv city `31` is slot 9 (an oblast of its own) and has no children.
- **`hromadaUid` is replaced by `regionId`** (string, provider id of a District or Community, `null` = whole oblast). Old values are alerts.in.ua uids from a different numbering and mean nothing; the data migration (see 8/9) removes `hromadaUid` and `uidChanges` from every `Settings.alerts` JSON; the tolerant reader (`toAlertSettings`) already ignores unknown fields, so a missed row is harmless. No in-app hint for legacy values is added (none remain after the migration). `Organization.hromadaUid`/`region` columns stay unused as before (ADR 0013 decision 7; CLAUDE.md should say `regionId` for the settings field: task U.9).
- **How the admin finds a region:** server endpoint `GET /api/alerts/regions?oblast=<0..26>` (any authenticated role, `no-store`) returns `[{ id, name, type: 'District'|'Community', districtId? }]` for that oblast from a static hierarchy file (no provider call at request time, so zero budget cost; one oblast is at most about 150 items, about 10 KB). The admin form is: oblast select, then an optional searchable combobox (client-side filter by name, districts first, communities show their district). Chosen to avoid free text.
- **Source of the list: a static file shipped with the server, refreshed by a manual script.** `apps/server/src/alerts/regions/ua-regions.json` (generated, about 110 KB: `id, name, type, parent` per region, no `regionChildIds` nesting) is built by `node apps/server/scripts/refresh-ua-regions.mjs` which needs `UKRAINEALARM_TOKEN`, makes exactly ONE request (with the same 1 MiB cap), prints a diff (added/removed/renamed ids) and refuses to drop below 1500 regions or to lose an id referenced by the slot table. Rejected: fetching `/regions` daily at runtime (spends budget and adds a failure path for data that changes a few times a year); the runtime only counts unknown region ids met in `/alerts` (log once per id, `unknownRegions` in the admin status) as the signal that the file needs a refresh.
- **Validation (closes the old LOW "uid not validated")**: `PUT /api/settings/alerts` accepts `regionId` only if it exists in the static hierarchy, is a District or Community, and belongs to the chosen oblast slot (`stateOf(regionId) === slot id`; 422 with a Ukrainian message otherwise). Changing the oblast clears an incompatible `regionId` in the same save (rejected as 422 if both are sent inconsistently). With the whole list local, the shape-only validation, the 30-uid cap, the 3-changes-per-24-h anti-squatting limit and the cap mutex are not needed any more and are deleted (they protected a request budget that no longer depends on the number of uids).

### 3. `computeLevel` and the derivation of statuses

Two layers, both pure and exhaustively tested.

**Layer A, derivation (server `alerts/derive.ts`, input: normalized snapshot + regions hierarchy).**
1. Only `type === 'AIR'` alerts count. ARTILLERY, URBAN_FIGHTS and any unknown type are ignored for the alert screen, the siren and the map (customer's scope is air raids; documented in `docs/ALERTS.md`). Other types are counted in `ignoredTypes` for the admin status only.
2. An alert's level is the highest of its `activeAlertLevels`: `Red` -> R, `Yellow` -> Y; any other value is ignored (counted, not fatal). An alert with no usable level is dropped.
3. Alerts are keyed by `activeAlerts[].regionId` and deduplicated (inherited copies inside Community entries collapse into the one district alert; the highest level wins).
4. Excluded regions (static deny list in `regions/`): `0` (test region) and `9999` (Crimea: the permanent 2022 Red is not an alert; also protects against showing a false red). Alerts whose id is not in the hierarchy are ignored (counted as `unknownRegions`). No general age filter on `lastUpdate`: long-running front-line alerts are the provider's truth, and an age heuristic could hide a real one. Risk noted in the open questions.
5. Region status char for a region X (`R`/`Y`/`P`/`N`):
   - `R`/`Y` if X itself or one of its ancestors (District -> oblast; city-community -> its oblast; the oblast "State" alert covers everything below) has an AIR alert: the highest level among them.
   - else `P`: for an OBLAST if one of its DISTRICTS has an AIR alert; for a DISTRICT if one of its communities has one (so a clinic that selected the district shows yellow, subject to `partialAsYellow`). Community alerts, city-communities included, never make an oblast partial (customer decisions 2026-12-07);
   - else `N`.
6. **Whole-oblast promotion:** an oblast with no State alert whose EVERY district has an AIR alert (the Donetsk/Zaporizhzhia case in the sample) is treated as alerted itself, at the LOWEST level among those districts (one Red among Yellows gives Yellow: the oblast as a whole is only as much alerted as its calmest district). Reason: otherwise the whole oblast reads "partial" and a clinic that left `partialAsYellow` off would show no warning while every district is alerted. Oblast-level only: nothing below inherits it, a selected district/community does not get the promoted level. Switch: `UKRAINEALARM_PROMOTE_OBLAST=false` (default on). Open question 3 asks the provider whether a State entry is promised in this case.

**Layer B, `computeLevel` (shared, kept; names change only).** `ComputeLevelInput { oblast, regionId, region, partialAsYellow, test }`: `oblast` = status char of the organization's oblast, `region` = status char of its selected District/Community, `regionId` null/absent = none. Unchanged semantics: a KNOWN region status overrides the oblast in both directions (it already includes inherited oblast and district alerts, so a state-wide red still gives red); unknown (snapshot missing/too old) falls back to the oblast; `P` -> yellow only with `partialAsYellow`, else none; test mode wins only when more severe than the real level. Summary of the org rules: state-level Red -> red; Yellow -> yellow; district/community alerts inside the oblast with no selection -> `P` -> yellow only if `partialAsYellow`; a selected district/community overrides the oblast.

### 4. Map data (`state.alert.map`)

- Still 27 characters in slot order, derived from the same single `/alerts` response, for ALL slots (finding A.4: every region with an alert shows, not just the organization's). Per slot: the Layer A status of the slot's oblast id. Slot 9 (Kyiv city, id 31) and slot 10 (Kyiv oblast, id 14) are independent slots; no merging (the map model already has both). The map follows the same rule as the level: community alerts do not change a slot.
- **Alphabet widened to `[RYPNU]`.** `U` = the provider has no usable data for this slot: slot 0 Crimea (stale/excluded) and slot 18 Sevastopol (absent). The player map already knows `U` (`MapStatus = AlertStatusChar | 'U'`). Honest "no data" is better than a false `N` for Crimea and Sevastopol. Changes: `OBLAST_STRING` regex and `playerAlertSchema.map` accept `U`; a cached block with the old alphabet still parses; `parseOblastStatuses` is replaced by `buildOblastString`.
- The whole map is `null` ("Немає даних") when there is no trusted snapshot (as before).
- Test mode (A.4 remainder): unchanged, colours only the organization's oblast; a demo distribution of other oblasts in test mode is task U.8 (optional, shown with the "ТЕСТ" mark, never persisted as real).

### 5. Errors, hold, snapshot guard

| Condition | Kind | Behaviour |
|---|---|---|
| 401 / 403 | `auth` | "no data" at once; retry only every 5 min (a wrong key must not be hammered; repeated bad auth can get the key blocked); admin text "Невірний ключ Ukraine Alarm (HTTP 401/403)" |
| 429 | `rate_limit` | honor `Retry-After` (min 60 s, cap 5 min), then interval x2 for 10 OK polls; not counted toward "3 in a row" by itself but the snapshot guard still applies; the text/plain body is never read for content |
| 5xx, Cloudflare 52x HTML, timeout, network error, redirect | `upstream` / `timeout` / `network` | backoff 30/60/120/240 s then 5 min; "no data" from the 3rd consecutive failure |
| 200 with a body that is not JSON, not an array, over a cap, or over 5000 entries | `bad_response` | same as above; the previous snapshot is kept untouched |
| 200 `[]` | ok | valid "no alerts" |

- **Hold of a running alert <= 2 h on errors** (`HOLD_MAX_MS`, kept); it ends with `reason: "stale"` in the journal. It is dropped on settings change (kept).
- **Snapshot guard (amended 2026-12-07, security audit):** the snapshot is data only while younger than 3 effective intervals, held between 3 and 5 min (and at least one interval + 1 min for slow configured intervals); a timer applies the expiry even when no poll runs. Two 429 answers in a row also end "data" at once. A running alert is still held up to 2 h.
- **Asymmetric debounce (amended 2026-12-07):** an alert is raised by one answer and ends only when a second successful poll still lacks it; a change of level or of the organization settings applies at once.
- **Admin status page (`GET /api/settings/alerts/status`, trimmed view):** status (`starting|no_token|idle|ok|degraded|no_data`), `hasData`, `consecutiveErrors`, `lastError { kind in auth|rate_limit|upstream|timeout|network|bad_response, httpStatus?, retryAfterSec?, at }` (kept after recovery, with time), `lastSuccessAt`, `nextAttemptAt`, `effectiveIntervalSec`, `unknownRegions`, `ignoredTypes` counts, `snapshotAgeSec`. No upstream text, no token. The `scope` field of ADR 0013 (oblast/uid) is dropped: there is a single scope now.

### 6. Security

- Key only in `UKRAINEALARM_TOKEN` (Config only). Format check: printable ASCII without whitespace/CR/LF, length 16-128; a malformed value is ignored with a warning, never printed. Sent ONLY as `Authorization: <key>` (never in a URL/query), never logged, never in the status, errors, player body or audit (tests grep for it, as for the old token). Never sent to a client; no client calls the provider.
- Base URL `UKRAINEALARM_API_BASE` (origin, default `https://api.ukrainealarm.com`); in production https is required and the host must be `api.ukrainealarm.com` unless `UKRAINEALARM_API_BASE_ALLOW_CUSTOM=true` (tests/stand). The path is fixed (`/api/v3/alerts`); there is NO variable URL part any more (no uid in a path), which removes the old SSRF-by-uid surface. The regions script uses the same pinned base.
- `redirect: 'error'`; `Accept: application/json`, `Accept-Encoding: identity`.
- **Caps:** `/alerts` body 2 MiB (now 20 KB), `/regions` 1 MiB (script only), counted on DECODED bytes in a streaming reader, so a compressed bomb is cut even if Cloudflare ignores `identity`; at most 5000 entries and 32 alerts per entry.
- **Hard overall deadline including the body read** (`REQUEST_DEADLINE_MS` 15 s, kept; lesson from the alerts.in.ua HIGH: `AbortSignal` does not end a stalled body read): the whole request+read is raced against a timer and the controller aborted on loss. Per-phase connect/headers timeout 10 s kept.
- Own resolver / c-ares: not needed (fixed host, pinned in production, no user-controlled URL).
- **Log hygiene:** only kind, HTTP status, duration, entry count, ignored/unknown counts; never the body, headers or the key. Region names of the user are not logged.
- The webhook (U.11), if built, adds an unauthenticated-by-default public route and gets its own security review before it is enabled.

### 7. Test mode and fixtures

- Test mode (`setTest`, route, limiter, 10 min expiry, "more severe wins", `hiddenByTest` journaling, `ТЕСТ` mark) is unchanged, except (U.8): with no real alert behind it the board gets an invented demo map (some oblasts red, some yellow, the clinic's oblast = tested level), under the «ТЕСТ» mark, never stored or journaled.
- A malformed entry or alert is skipped and counted; the answer is refused only when it is not an array, has more than 5000 entries, or nothing in a non-empty body is readable.
- Fixtures: `apps/server/src/alerts/fixtures/alerts.sample.json` (trimmed: Crimea stale Red, Luhansk State Red, Nikopol community with inherited district alert and an ARTILLERY alert, two Chernihiv districts Yellow, Kharkiv city State, 3 districts of one oblast for the "all districts" promotion with a small hand-made oblast, an unknown id, a `Yellow` community AIR) and `regions.sample.json` (only the matching branches, about 5 KB). Total under 25 KB. The full 204 KB regions snapshot is committed ONCE as the generated `regions/ua-regions.json` (trimmed shape), not as a fixture. Samples contain public data only; the key and headers are never committed.
- `fake-upstream.ts` serves the v3 shapes (`/api/v3/alerts`, optional `/api/v3/regions`), checks `Authorization` equals the configured test key exactly (no Bearer), can inject 401/403/429(+Retry-After)/5xx/garbage/stall/oversize/redirect, and counts requests so tests assert the governor.

### 8. What is deleted or rewritten

Deleted: the by-oblast string path and `/v2/iot/*` URLs, Bearer header, `ALERT_UID_PATTERN` and `normalizeAlertUid`, hromada polling, `MAX_HROMADA_PER_CYCLE`, `HROMADA_BUDGET_RESERVE`, `MAX_DISTINCT_HROMADAS`, `HROMADA_MAX_AGE_MS`, `HROMADA_NOT_FOUND_RETRY_MS`, `canUseHromada` + mutex, `hromada_limit` / `hromada_rate_limit` responses, `uidChanges` bookkeeping, `parseOblastStatuses` (27-char answer from the API), the `If-Modified-Since` code, env `ALERTS_TOKEN`, `ALERTS_API_BASE`, `ALERTS_API_BASE_ALLOW_CUSTOM`.
Renamed: `ALERTS_TOKEN` -> `UKRAINEALARM_TOKEN`; `ALERTS_API_BASE` -> `UKRAINEALARM_API_BASE`; `ALERTS_API_BASE_ALLOW_CUSTOM` -> `UKRAINEALARM_API_BASE_ALLOW_CUSTOM`; new `UKRAINEALARM_POLL_INTERVAL_SEC`, `UKRAINEALARM_MAX_REQ_PER_MIN`. Files that mention the old provider (from `grep`): `apps/server/src/{config.ts,alerts/*,settings/alerts-routes.ts}`, `apps/server/prisma/schema.prisma` (comment), `packages/shared/src/alerts/{level.ts,player-alert.ts}`, `apps/admin/src/{i18n/uk.ts,features/alerts/AlertStatusPanel.tsx,features/alerts/AlertsTab.test.tsx}`, `e2e/support/alerts-api.ts`, `e2e/alert-real.prod.spec.ts`, `tests/adversarial/alerts-6/lib.mjs`, `.env.example`, `docs/{ALERTS,SECURITY,ARCHITECTURE,SPEC,QUESTIONS,PROGRESS,CHEEKLIST}.md`, `deploy/README.md`, `START.md`, `CLAUDE.md`, `.claude/skills/{integrations,security,testing,documentation}/SKILL.md`, `.claude/agents/{integrations-engineer,security-auditor}.md`, `reference/prototype/*` (reference only: leave as is, it is the prototype), `docs/tooling/inventory.json`, `docs/adr/0005-screens-pairing.md` (mention only: check, probably a wording fix). The map attribution and the player map code are not touched except the `U` letter.

## Kept from ADR 0013 (still valid)

Evaluation per organization from one shared snapshot (decision 1 spirit); in-memory per-org state with `changes.touch` AFTER the state update; hold of a running alert on errors up to 2 h (`reason: stale`) and dropping the hold on settings change; snapshot-age guard (new threshold); map-only coalescing: a change of only the map is announced at most once per `MAP_TOUCH_MIN_MS = 60 s` per organization, any change of the organization's own block at once; the 60 s "ВІДБІЙ" window on the player; test mode as a whole (Amendment 3); audit rows `alert_start|alert_change|alert_end` with `source` and `hiddenByTest`; the single unscoped read of organizations (`alerts/unscoped.ts`) and tenant-scoped everything else; token server-only and no client ever calls the provider; per-organization status view and the `idle` rule (an organization without an oblast sees no errors or counters); no-token = no loop, status `no_token`; restart forgets running alert/test (accepted); siren and player behaviour (Amendments 6.5/8.2). Rate limits that stay meaningful: the test-mode start limiter (30 s / 3 per min / 20 per h), `/api/auth/*`, and the new process-wide request governor.

## Migration plan

1. Shared first (types, slot table, map alphabet), then the server pure modules, then the client/service, then settings/admin, then fakes/e2e, then docs; the repo is green after each task.
2. Data: one Prisma migration `…_alerts_provider_ukrainealarm` with raw SQL `UPDATE "Settings" SET alerts = alerts - 'hromadaUid' - 'uidChanges'` (idempotent; `oblast`, `partialAsYellow`, `siren` untouched). It writes no AuditLog (system migration, noted in PROGRESS). No data copy needed: no production data exists yet (deploy happens after the plan).
3. The old env names are not honoured as fallbacks (silent use of an alerts.in.ua key as a Ukraine Alarm key must not happen); a start with `ALERTS_TOKEN` set and `UKRAINEALARM_TOKEN` missing logs one warning "ALERTS_TOKEN is no longer used".

## Consequences

- Positive: one cheap request per 30 s serves any number of clinics; the model is simpler (no budget juggling, no per-uid state); region selection is validated locally; the map shows every region.
- Negative: the real limit is unknown; the oblast promotion rule and the inherited-ancestor model are inferred from one sample; frontline communities may show alerts that look permanent; Crimea/Sevastopol show "no data".
- Single-process assumption (ADR 0012) unchanged: two instances would double requests, the governor is in memory.

## Risks

- R1 The limit may be lower than 2/min: mitigated by env knobs, 429 adaptation, hold and snapshot guard; confirm with the customer (Q1).
- R2 Semantics inferred from one snapshot (inherited alerts, missing State entries for full oblasts, Yellow meaning): wrong promotion gives an extra alert (safe side) or a missed partial; mitigated by Layer A tests on the fixtures and live check U.9.
- R3 The provider changes ids/names: unknown ids are counted and shown; the refresh script is manual.
- R4 Frontline permanent community alerts cause alert fatigue for clinics that select such a community: product decision, not code (Q4).
- R5 A provider glitch returning `[]` could clear a real alert: one such answer no longer does (two successive polls are needed, about 30 s more).
- R6 A 429 storm delays an alarm up to about 5 min: boards show the held state; documented.
- R7 Webhook details unknown: not built.

## Open questions for the customer

1. The exact rate limit of the key (cabinet or provider docs: requests per minute/hour and whether limits differ per endpoint); can it be raised.
2. Webhook documentation (payload schema, authentication/signature, retries, whether HTTPS on a Cloudflare-proxied domain is accepted); do they want instant push (U.11)?
3. Does the provider promise a State-level alert when all districts are alerted? (decides whether the promotion rule is needed.)
4. ~~Front-line communities with permanent alerts~~ Decided 2026-12-07: community alerts do not make the oblast partial; they are seen by a clinic that selected that community, or its district (as partial).
5. Crimea and Sevastopol: "no data" on the map is acceptable?
6. Terms of use / attribution required by Ukraine Alarm for displaying their data on a public screen.
