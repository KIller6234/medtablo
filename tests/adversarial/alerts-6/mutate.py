#!/usr/bin/env python3
"""Mutation check of 6.1/6.2 key logic on a SCRATCH copy (argv[1]); never touches the repo.
usage: mutate.py <scratch-root> [only-index]"""
import subprocess, sys, json
R = sys.argv[1]
only = int(sys.argv[2]) if len(sys.argv) > 2 else None
S = 'apps/server/src/'
SH = 'packages/shared/src/alerts/level.ts'
T = ['apps/server/src/alerts', 'apps/server/src/settings', 'packages/shared/src/alerts']
M = [
 ('P rule always yellow', SH, "return i.partialAsYellow ? 'yellow' : 'none';", "return 'yellow';"),
 ('hromada N does not override', SH, "Boolean(i.hromadaUid) && i.hromada != null", "Boolean(i.hromadaUid) && i.hromada != null && i.hromada !== 'N'"),
 ('hromada ignored', SH, "Boolean(i.hromadaUid) && i.hromada != null", "false"),
 ('budget unlimited', S+'alerts/budget.ts', "stamps.length >= max - (opts.reserve ?? 0)", "stamps.length >= 1000"),
 ('budget reserve ignored', S+'alerts/budget.ts', "stamps.length >= max - (opts.reserve ?? 0)", "stamps.length >= max"),
 ('snapshot age guard off', S+'alerts/service.ts', "now() - oblasts.at <= oblastMaxAgeMs &&", "true &&"),
 ('org isolation: always oblast 0', S+'alerts/service.ts', "oblasts.value[cfg.oblast] as AlertStatusChar", "oblasts.value[0] as AlertStatusChar"),
 ('map coalescing off', S+'alerts/service.ts', "t - e.touchedAt >= MAP_TOUCH_MIN_MS", "true"),
 ('own change not announced', S+'alerts/service.ts', "if (own !== e.ownJson) {", "if (false) {"),
 ('uid normalisation off', 'packages/shared/src/alerts/level.ts', "uid.replace(/^0+/, '')", "uid"),
 ('uid rate limit off', S+'settings/alerts-routes.ts', "history.length >= MAX_UID_CHANGES_PER_DAY", "history.length >= 100000"),
 ('uid rate limit 24h window ignored', S+'settings/alerts-routes.ts', "now - t < DAY_MS", "true"),
 ('mutex off', S+'settings/alerts-routes.ts', "const run = chain.then(fn, fn);", "const run = fn();"),
 ('hold forever', S+'alerts/service.ts', "t - lastSuccessAt <= holdMaxMs", "true"),
 ('401 not definitive', S+'alerts/service.ts', "new Set(['unauthorized', 'forbidden'])", "new Set([])"),
 ('403 not definitive', S+'alerts/service.ts', "new Set(['unauthorized', 'forbidden'])", "new Set(['unauthorized'])"),
 ('hold survives region change', S+'alerts/service.ts', "e.apiKey === key &&\n        lastSuccessAt", "lastSuccessAt"),
 ('429 skips no cycles', S+'alerts/service.ts', "d = Math.max(d, 3 * intervalMs, (error.retryAfterSec ?? 0) * 1000);", "d = Math.max(d, 0);"),
 ('Retry-After ignored', S+'alerts/service.ts', "(error.retryAfterSec ?? 0) * 1000);\n    }\n    return Math.max(d, extraMs)", "0);\n    }\n    return Math.max(d, extraMs)"),
 ('distinct hromada cap off', S+'alerts/service.ts', "others.has(uid) || others.size < MAX_DISTINCT_HROMADAS", "true"),
 ('hromada staleness ignored', S+'alerts/service.ts', "h && t - h.at <= hromadaMaxAgeMs ? h.value : null", "h ? h.value : null"),
 ('slot check skipped', S+'settings/alerts-routes.ts', "const slotNeeded = polled && (uidChanged || prev.oblast === null);", "const slotNeeded = false;"),
 ('PUT open to editor', S+'settings/alerts-routes.ts', "app.put('/api/settings/alerts', { onRequest: guard('admin') }", "app.put('/api/settings/alerts', { onRequest: guard() }"),
 ('schema not strict', S+'settings/alerts-routes.ts', "alertSettingsSchema.strict()", "alertSettingsSchema"),
 ('no-op save writes', S+'settings/alerts-routes.ts', "if (!diff) return", "if (false) return"),
 ('unknown uid keeps old snapshot', S+'alerts/service.ts', "hromadas.delete(uid);\n        }\n        if (error.kind === 'rate_limited')", "}\n        if (error.kind === 'rate_limited')"),
 ('unknown uid hammered', S+'alerts/service.ts', "hromadaNotBefore.set(uid, now() + HROMADA_NOT_FOUND_RETRY_MS);", ""),
 ('redirects followed', S+'alerts/upstream.ts', "redirect: 'error'", "redirect: 'follow'"),
 ('body cap off', S+'alerts/upstream.ts', "if (size > max) {", "if (size > max * 1000) {"),
 ('token in query', S+'alerts/upstream.ts', "`${base}${path}`", "`${base}${path}?token=${o.token}`"),
 ('stale hold no reason', S+'alerts/service.ts', "reason = 'stale';", ""),
 ('reload does not bump ver', S+'alerts/service.ts', "e.ver++;", ""),
 ('status leaks other orgs errors', S+'alerts/service.ts', "lastError: uid === undefined ? lastError : relevantError(uid),", "lastError,"),
 ('hromada requests also when oblast failed', S+'alerts/service.ts', "extra = await pollHromadas();\n    }", "}\n    extra = await pollHromadas();"),
]
res = []
for i, (name, f, old, new) in enumerate(M):
    if only is not None and i != only: continue
    p = f'{R}/{f}'
    src = open(p).read()
    if old not in src:
        res.append((i, name, 'NO-MATCH')); print(i, name, 'NO-MATCH', flush=True); continue
    open(p, 'w').write(src.replace(old, new, 1))
    try:
        r = subprocess.run(['npx', 'vitest', 'run'] + T, cwd=R, capture_output=True, text=True, timeout=900)
        out = r.stdout + r.stderr
        status = 'KILLED' if r.returncode != 0 else 'SURVIVED'
        import re
        m = re.search(r'Tests\s+(.*)', out)
        res.append((i, name, status)); print(i, name, status, m.group(1) if m else '', flush=True)
    finally:
        open(p, 'w').write(src)
json.dump(res, open(f'{R}/../mutation-results.json', 'w'))
