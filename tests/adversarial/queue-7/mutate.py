#!/usr/bin/env python3
"""Mutation check of 7.1-7.3 key logic on a SCRATCH copy (argv[1]); never touches the repo.
usage: mutate.py <scratch-root> <shard> <shards> [full] [indices.json]
Default: only the test files that cover the mutated file, --bail 1; `full` runs the whole scoped set.
Results go to <scratch-root>/../queue7-mutation-results.json"""
import subprocess, sys, json, re
R = sys.argv[1]
only = None
shard = int(sys.argv[2]) if len(sys.argv) > 2 else 0
shards = int(sys.argv[3]) if len(sys.argv) > 3 else 1
full = len(sys.argv) > 4 and sys.argv[4] == 'full'
OUT = sys.argv[5] if len(sys.argv) > 5 else None
Q = 'apps/server/src/queue/'
SS = 'apps/server/src/settings/queue-routes.ts'
SH = 'packages/shared/src/queue/'
PS = 'apps/server/src/screens/player-state.ts'
T = ['apps/server/src/queue', 'apps/server/src/settings/queue-routes.test.ts', 'packages/shared/src/queue', 'apps/server/src/screens']
M = [
 ('floor filter off (floor screen sees all calls)', Q+'service.ts', "const calls = filter\n        ? e.calls.filter((c) => {\n            const key = normalizeCabinet(c.cabinet);\n            return key !== '' && filter.cabinets.has(key);\n          })\n        : e.calls;", "const calls = e.calls;"),
 ('floor filter inverted', Q+'service.ts', "return key !== '' && filter.cabinets.has(key);", "return key !== '' && !filter.cabinets.has(key);"),
 ('empty cabinet key matches', Q+'service.ts', "return key !== '' && filter.cabinets.has(key);", "return filter.cabinets.has(key);"),
 ('floor filter without cabinet normalisation', Q+'service.ts', "const key = normalizeCabinet(c.cabinet);", "const key = c.cabinet;"),
 ('state builder: doctors cabinets not normalised', PS, "rows.map((d) => normalizeCabinet(d.cabinet)).filter((c) => c !== '')", "rows.map((d) => d.cabinet)"),
 ('state builder: empty doctor cabinet kept', PS, ".filter((c) => c !== '')", ""),
 ('all-floors screen gets no calls', Q+'service.ts', "        : e.calls;\n      return { ok: e.ok", "        : [];\n      return { ok: e.ok"),
 ('change detection off (touch every poll)', Q+'service.ts', "if (json === e.json) return;", ""),
 ('updatedAt = last poll, not last change', Q+'service.ts', "updatedAt: iso(e.changedAt)", "updatedAt: iso(now())"),
 ('disable does not announce', Q+'service.ts', "if (old) o.changes.touch(id);\n      return;", "return;"),
 ('SSRF: 169.254/16 not denied', Q+'ssrf.ts', "['169.254.0.0', 16], // link-local, the cloud metadata address 169.254.169.254", ""),
 ('SSRF: 10/8 not denied', Q+'ssrf.ts', "['10.0.0.0', 8],", ""),
 ('SSRF: 172.16/12 not denied', Q+'ssrf.ts', "['172.16.0.0', 12],", ""),
 ('SSRF: 192.168/16 not denied', Q+'ssrf.ts', "['192.168.0.0', 16],", ""),
 ('SSRF: CGNAT not denied', Q+'ssrf.ts', "['100.64.0.0', 10], // carrier-grade NAT", ""),
 ('SSRF: 0.0.0.0/8 not denied', Q+'ssrf.ts', "['0.0.0.0', 8], // \"this network\", 0.0.0.0", ""),
 ('SSRF: multicast/reserved not denied', Q+'ssrf.ts', "['224.0.0.0', 3], // 224/4 multicast + 240/4 reserved + broadcast", ""),
 ('SSRF: loopback always allowed', Q+'ssrf.ts', "if (inRange(a.value, true, V4_LOOPBACK)) return policy.allowLoopback;", "if (inRange(a.value, true, V4_LOOPBACK)) return true;"),
 ('SSRF: ::1 always allowed', Q+'ssrf.ts', "if (a.value === 1n) return policy.allowLoopback; // ::1", "if (a.value === 1n) return true;"),
 ('SSRF: IPv6 allow-list off (fe80/fc00 pass)', Q+'ssrf.ts', "if (!inRange(a.value, false, V6_ALLOW)) return false;", ""),
 ('SSRF: unparsable address allowed (fail open)', Q+'ssrf.ts', "if (!a) return false;", "if (!a) return true;"),
 ('SSRF: 6to4 not denied', Q+'ssrf.ts', "['2002::', 16], // 6to4 (embeds an IPv4 address)", ""),
 ('SSRF: lookup checks only first address', Q+'ssrf.ts', "all.some((a) => !isAllowedAddress(a.address, policy))", "!isAllowedAddress(all[0]!.address, policy)"),
 ('SSRF: lookup check skipped (rebinding window)', Q+'ssrf.ts', "all.length === 0 || all.some((a) => !isAllowedAddress(a.address, policy))", "all.length === 0"),
 ('SSRF: static check skips IP literals', Q+'ssrf.ts', "if (isIP(host) !== 0 || host.includes(':')) {", "if (false) {"),
 ('SSRF: localhost name allowed', Q+'ssrf.ts', "(host === 'localhost' || host.endsWith('.localhost') || !host.includes('.'))", "false"),
 ('SSRF: http allowed in production', Q+'ssrf.ts', "if (url.protocol === 'http:' && !policy.allowHttp)", "if (false)"),
 ('SSRF: userinfo allowed', SH+'settings.ts', "if (u.username !== '' || u.password !== '') return null;", ""),
 ('SSRF: strict policy has loopback', Q+'ssrf.ts', "allowLoopback: false,\n  allowedPorts: [443],", "allowLoopback: true,\n  allowedPorts: [443],"),
 ('SSRF: strict policy any port', Q+'ssrf.ts', "allowedPorts: [443],", "allowedPorts: null,"),
 ('SSRF: own interface address not refused', Q+'ssrf.ts', "return ownSet(policy).has(c);", "return false;"),
 ('production uses DEV policy', Q+'index.ts', "const policy = o.policy ?? (config.queueAllowLocal ? DEV_POLICY : strict);", "const policy = o.policy ?? DEV_POLICY;"),
 ('QUEUE_ALLOW_LOCAL allowed in production', 'apps/server/src/config.ts', "if (isProduction && e.QUEUE_ALLOW_LOCAL) {", "if (false) {"),
 ('dev mock registered in production', Q+'index.ts', "if (config.queueAllowLocal && !config.isProduction)\n    registerQueueDevMock", "if (true)\n    registerQueueDevMock"),
 ('redirects not an error', Q+'fetcher.ts', "if (s >= 300 && s < 400) return { kind: 'redirect', httpStatus: s };", ""),
 ('gzip accepted', Q+'fetcher.ts', "encoding !== 'identity' || !JSON_TYPE", "!JSON_TYPE"),
 ('Accept-Encoding gzip asked', Q+'fetcher.ts', "'accept-encoding': 'identity'", "'accept-encoding': 'gzip'"),
 ('content-type not checked', Q+'fetcher.ts', "|| !JSON_TYPE.test(String(res.headers['content-type'] ?? ''))", ""),
 ('body cap off while streaming', Q+'fetcher.ts', "if (size > maxBytes) {\n          abort", "if (size > maxBytes * 1e6) {\n          abort"),
 ('declared content-length cap off', Q+'fetcher.ts', "declared > maxBytes", "declared > maxBytes * 1e6"),
 ('total timeout off', Q+'fetcher.ts', "hold.timer = setTimeout(() => abort({ kind: 'timeout' }), timeoutMs);", "hold.timer = setTimeout(() => abort({ kind: 'timeout' }), timeoutMs * 1000);"),
 ('key sent in query instead of header', Q+'fetcher.ts', "...(req.key ? { authorization: `Bearer ${req.key}` } : {}),", ""),
 ('key leaked to User-Agent', Q+'fetcher.ts', "'user-agent': 'MedTablo-Queue/1',", "'user-agent': `MedTablo-Queue/1 ${req.key}`,"),
 ('connection pooling (agent default)', Q+'fetcher.ts', "agent: false,", ""),
 ('vault: org id not bound (AAD)', Q+'vault.ts', "c.setAAD(Buffer.from(organizationId, 'utf8'));", ""),
 ('vault: AAD not checked on decrypt', Q+'vault.ts', "d.setAAD(Buffer.from(organizationId, 'utf8'));", ""),
 ('vault: tag length not checked', Q+'vault.ts', "if (tagBytes.length !== TAG_BYTES) return null;", ""),
 ('vault: fixed IV', Q+'vault.ts', "const iv = randomBytes(12);", "const iv = Buffer.alloc(12);"),
 ('key not dropped on origin change', SS, "else if (clearKey || moved) keyEnc = null;", "else if (clearKey) keyEnc = null;"),
 ('key dropped on every save', SS, "let keyEnc: string | null = prevKey;", "let keyEnc: string | null = null;"),
 ('clearKey ignored', SS, "else if (clearKey || moved) keyEnc = null;", "else if (moved) keyEnc = null;"),
 ('origin compare by full URL (path change drops key)', SS, "const moved = originOf(next.url) !== originOf(prev.url);", "const moved = next.url !== prev.url;"),
 ('origin compare by hostname (port change keeps key)', SS, "const moved = originOf(next.url) !== originOf(prev.url);", "const moved = new URL(next.url || 'http://x').hostname !== new URL(prev.url || 'http://x').hostname;"),
 ('save does not check URL target', SS, "if (next.url !== '') {\n      const t = checkTarget", "if (false) {\n      const t = checkTarget"),
 ('keyEnc exposed in view', SS, "keySet,\n});", "keySet, keyEnc: 'x' } as never);"),
 ('PUT open to editor', SS, "app.put('/api/settings/queue', { onRequest: guard('admin') }", "app.put('/api/settings/queue', { onRequest: guard() }"),
 ('check open to editor', SS, "app.post('/api/settings/queue/check', { onRequest: guard('admin') }", "app.post('/api/settings/queue/check', { onRequest: guard() }"),
 ('GET open to anonymous-ish (guard off)', SS, "app.get('/api/settings/queue', { onRequest: guard() }", "app.get('/api/settings/queue', { onRequest: [] }"),
 ('viewer sees URL query', SS, "if (isAdmin || url === '') return url;", "return url;"),
 ('check min gap off', SS, "const CHECK_MIN_GAP_MS = 3_000;", "const CHECK_MIN_GAP_MS = 0;"),
 ('check per-minute cap off', SS, "list.length >= CHECK_PER_MINUTE", "false"),
 ('check rate limit shared across orgs', SS, "const list = (recent.get(orgId) ?? [])", "const list = (recent.get('x') ?? [])"),
 ('check uses draft body url', SS, "const out: QueueCheckView = await app.queue.check(orgId);", "const out: QueueCheckView = await app.queue.check(orgId);\n    void (req.body as unknown);"),
 ('audit journals full URL', SS, "details.url = { from: originOf(prev.url), to: originOf(next.url) };", "details.url = { from: prev.url, to: next.url };"),
 ('audit journals key', SS, "if (apiKey !== undefined) details.keyChange = 'set';", "if (apiKey !== undefined) details.keyChange = apiKey;"),
 ('schema not strict', SH+'settings.ts', "  .strict()\n  .refine((v) => !(v.apiKey", "  .refine((v) => !(v.apiKey"),
 ('interval min 1', SH+'settings.ts', "export const QUEUE_INTERVAL_MIN_SEC = 5;", "export const QUEUE_INTERVAL_MIN_SEC = 1;"),
 ('interval max 300', SH+'settings.ts', "export const QUEUE_INTERVAL_MAX_SEC = 30;", "export const QUEUE_INTERVAL_MAX_SEC = 300;"),
 ('interval accepts non-integers', SH+'settings.ts', "z.number().int().min(", "z.number().min("),
 ('forbidden segments list empty', SH+'settings.ts', "new Set([\n  '__proto__',\n  'constructor',\n  'prototype',\n]);", "new Set([]);"),
 ('path depth unlimited', SH+'settings.ts', "if (parts.length > QUEUE_PATH_MAX_DEPTH) return null;", ""),
 ('key header-injection chars allowed', SH+'settings.ts', "/^[\\x21-\\x7e]{8,512}$/", "/^[\\s\\S]{8,512}$/"),
 ('readPath follows prototype chain', SH+'normalize.ts', "if (!own(cur, seg)) return undefined;", ""),
 ('readPath forbidden check off', SH+'normalize.ts', "if (FORBIDDEN_SEGMENTS.has(seg)) return undefined;", ""),
 ('control chars kept in call text', SH+'normalize.ts', ".replace(UNSAFE, ' ')\n", "\n"),
 ('combining marks kept in call text', SH+'normalize.ts', "    .replace(/\\p{Mn}/gu, '')\n", ""),
 ('call text cap 20 off', SH+'normalize.ts', "Array.from(s).slice(0, MAX_CALL_TEXT)", "Array.from(s)"),
 ('max 20 calls off', SH+'normalize.ts', "calls.length >= MAX_QUEUE_CALLS", "false"),
 ('duplicates kept', SH+'normalize.ts', "seen.has(key) ||", "false ||"),
 ('object ticket stringified', SH+'normalize.ts', "else if (typeof v === 'number' && Number.isFinite(v)) s = String(v);\n  else return null;", "else s = String(v);"),
 ('cabinet prefix not stripped', SH+'cabinet.ts', ".replace(/^(кабінет|кабинет|каб|cabinet|cab|room|office)(?!\\p{L})\\.?/u, '')", ""),
 ('cabinet № not stripped', SH+'cabinet.ts', ".replace(/[№#.]/gu, ' ')", ""),
 ('cabinet lookalike letters not folded', SH+'cabinet.ts', ".replace(/[a-z]/g, (c) => LOOKALIKE[c] ?? c)", ""),
 ('cabinet "12 А" vs "12А" not joined', SH+'cabinet.ts', ".replace(/(\\p{N})[\\s-]+(?=\\p{L})/gu, '$1')", ""),
 ('cabinet case-sensitive', SH+'cabinet.ts', "    .toLowerCase()\n", ""),
 ('raw items unbounded', SH+'normalize.ts', "list.slice(0, MAX_RAW_ITEMS)", "list"),
 ('interval ignored (poll every tick)', Q+'service.ts', "wait = jittered(e.config.intervalSec * 1000);\n        } else {", "wait = 0;\n        } else {"),
 ('interval change does not re-time', Q+'service.ts', "old.nextAt = Math.min(old.nextAt, now() + config.intervalSec * 1000);", ""),
 ('backoff off (constant)', Q+'service.ts', "base * 2 ** Math.max(0, e.failures - 1)", "base"),
 ('backoff cap off', Q+'service.ts', "Math.min(MAX_BACKOFF_MS, base * 2", "Math.min(1e12, base * 2"),
 ('failure threshold 1 (glitch blanks board)', Q+'service.ts', "export const ERRORS_TO_DOWN = 3;", "export const ERRORS_TO_DOWN = 1;"),
 ('failure threshold 100 (stale calls stay)', Q+'service.ts', "export const ERRORS_TO_DOWN = 3;", "export const ERRORS_TO_DOWN = 100;"),
 ('401 not definitive', Q+'service.ts', "  'unauthorized',\n  'forbidden',", "  'forbidden',"),
 ('Retry-After ignored', Q+'service.ts', "if (error.retryAfterSec) wait = Math.max(wait, error.retryAfterSec * 1000);", ""),
 ('definitive min wait 30s off', Q+'service.ts', "if (DEFINITIVE.has(error.kind)) wait = Math.max(wait, 30_000);", ""),
 ('per-minute cap off', Q+'service.ts', "if (sent.length >= maxPerMinute) {", "if (false) {"),
 ('concurrency cap off', Q+'service.ts', "if (running >= MAX_CONCURRENT) break;", ""),
 ('in-flight guard off', Q+'service.ts', "if (!e || e.inFlight) return;", "if (!e) return;"),
 ('stale answer applied after settings change', Q+'service.ts', "if (entries.get(id) !== e || closed) return;", "if (closed) return;"),
 ('answer applied after stop()', Q+'service.ts', "if (entries.get(id) !== e || closed) return;", "if (entries.get(id) !== e) return;"),
 ('TTL of held calls off', Q+'service.ts', "if (now() - e.lastSuccessAt <= ttl) return;", "return;"),
 ('TTL min 60s -> 0', Q+'service.ts', "export const MIN_CALLS_TTL_MS = 60_000;", "export const MIN_CALLS_TTL_MS = 0;"),
 ('settings change keeps old calls', Q+'service.ts', "if (old && old.signature === signature) {", "if (old) {"),
 ('key change not part of signature', Q+'service.ts', "      config.cabinetField,\n      keyEnc,\n    ]);", "      config.cabinetField,\n    ]);"),
 ('poll uses another org key (no AAD id)', Q+'service.ts', "key = o.vault.decrypt(id, e.keyEnc);", "key = o.vault.decrypt('x', e.keyEnc);"),
 ('check sends key of draft/none', Q+'service.ts', "key = o.vault.decrypt(organizationId, keyEnc);\n        if (key === null) return failed({ kind: 'key_unreadable' });", "key = null;"),
 ('unreadable key polls without key', Q+'service.ts', "if (key === null) error = { kind: 'key_unreadable' };", ""),
 ('config reload after save skipped', SS, "await app.queue.reload(orgId);", ""),
 ('soft-deleted orgs polled', Q+'unscoped.ts', "where: { deletedAt: null,", "where: {"),
 ('check concurrency cap off', Q+'service.ts', "checksRunning >= MAX_CONCURRENT_CHECKS ||", ""),
 ('check not counted in request budget', Q+'service.ts', "      sent.push(t);\n      checksRunning++;", "      checksRunning++;"),
 ('DNS in-flight cap off', Q+'ssrf.ts', "if (inFlight >= max) {", "if (false) {"),
 ('DNS timeout off', Q+'ssrf.ts', "        timeoutMs,\n      );\n      timer.unref();", "        timeoutMs * 1e6,\n      );\n      timer.unref();"),
]
QT = 'apps/server/src/queue/'
EDGE = [QT+'queue.edge.test.ts', QT+'ssrf.edge.test.ts']
RT = 'apps/server/src/settings/queue-routes.test.ts'
def tests_for(f):
    if full: return T
    if f.endswith('ssrf.ts'): return [QT+'ssrf.test.ts', QT+'fetcher.test.ts', QT+'config.test.ts', RT] + EDGE
    if f.endswith('fetcher.ts'): return [QT+'fetcher.test.ts', QT+'queue.integration.test.ts'] + EDGE
    if f.endswith('vault.ts'): return [QT+'vault.test.ts', RT, QT+'queue.integration.test.ts'] + EDGE
    if f.endswith('queue/service.ts') or f.endswith('unscoped.ts'): return [QT+'queue.integration.test.ts'] + EDGE
    if f.endswith('queue/index.ts') or f.endswith('config.ts'): return [QT+'config.test.ts', RT, QT+'queue.integration.test.ts'] + EDGE
    if f.endswith('queue-routes.ts'): return [RT]
    if 'shared/src/queue' in f: return ['packages/shared/src/queue', QT+'queue.integration.test.ts', RT] + EDGE
    if f.endswith('player-state.ts'): return ['apps/server/src/screens', QT+'queue.integration.test.ts'] + EDGE
    return T
res = []
idx = json.load(open(OUT)) if OUT else None
for i, (name, f, old, new) in enumerate(M):
    if idx is not None:
        if i not in idx: continue
    elif i % shards != shard: continue
    p = f'{R}/{f}'
    src = open(p).read()
    if old not in src:
        res.append((i, name, 'NO-MATCH')); print(i, name, 'NO-MATCH', flush=True); continue
    open(p, 'w').write(src.replace(old, new, 1))
    try:
        r = subprocess.run(['npx', 'vitest', 'run', '--bail', '1'] + tests_for(f), cwd=R, capture_output=True, text=True, timeout=900)
        out = r.stdout + r.stderr
        status = 'KILLED' if r.returncode != 0 else 'SURVIVED'
        m = re.search(r'Tests\s+(.*)', out)
        res.append((i, name, status)); print(i, name, status, m.group(1) if m else '', flush=True)
    except subprocess.TimeoutExpired:
        res.append((i, name, 'TIMEOUT(killed)')); print(i, name, 'TIMEOUT', flush=True)
    finally:
        open(p, 'w').write(src)
json.dump(res, open(f'{R}/../queue7-mutation-results-{shard}{"-full" if full else ""}.json', 'w'))
print('SUMMARY', sum(1 for r in res if r[2].startswith('KILLED')), 'killed,', sum(1 for r in res if r[2]=='SURVIVED'), 'survived,', sum(1 for r in res if r[2]=='NO-MATCH'), 'no-match of', len(res))
