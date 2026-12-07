// In-memory stand-in for the languages API used by the component tests (not a test file).
import { vi } from 'vitest';
import {
  BUILTIN_STRINGS,
  buildLocaleFiles,
  parseLocaleFolder,
  planLocaleImport,
  STRING_KEYS,
  type LanguageListItem,
  type StringKey,
} from '@medtablo/shared';
import type { DoctorRow, FloorRow } from '../../api/languages.js';
import { errBody, json } from '../../test/helpers.js';

export interface Call {
  method: string;
  url: string;
  body: unknown;
}

type Own = Record<string, string | undefined>;

export interface Api {
  calls: Call[];
  list: LanguageListItem[];
  /** own overrides per language code */
  strings: Record<string, Record<string, string>>;
  doctors: DoctorRow[];
  floors: FloorRow[];
  org: { base: { name: string; subtitle: string }; own: Own };
  /** `METHOD url` -> forced response (once, then removed unless `sticky`). */
  fail: Record<string, () => Response>;
  /** Requests whose answer waits for the promise. */
  gate: Record<string, Promise<void>>;
  rotation: { langs: string[]; seconds: number };
  mutations(): Call[];
}

export const item = (code: string, name: string, over: Partial<LanguageListItem> = {}) =>
  ({
    code,
    name,
    enabled: true,
    builtin: code === 'uk' || code === 'en',
    inRotation: code === 'uk',
    strings: { done: 0, total: STRING_KEYS.length },
    doctors: { done: 0, total: 0 },
    floors: { done: 0, total: 0 },
    ...over,
  }) satisfies LanguageListItem;

export const doctorRow = (
  id: string,
  floorNumber: number | null,
  base: { spec: string; name: string; note?: string },
  own: Own = {},
): DoctorRow => ({ id, floorNumber, base: { note: '', ...base }, own });

export const floorRow = (
  id: string,
  number: number,
  base: { name: string; shelter?: string },
  own: Own = {},
): FloorRow => ({ id, number, base: { shelter: '', ...base }, own });

export function installApi(init: Partial<Omit<Api, 'calls' | 'mutations'>> = {}): Api {
  const api: Api = {
    calls: [],
    list: init.list ?? [item('uk', 'Українська'), item('en', 'English'), item('de', 'Deutsch')],
    strings: init.strings ?? {},
    doctors: init.doctors ?? [],
    floors: init.floors ?? [],
    org: init.org ?? { base: { name: 'Лікарня', subtitle: 'Розклад' }, own: {} },
    fail: init.fail ?? {},
    gate: init.gate ?? {},
    rotation: init.rotation ?? { langs: ['uk'], seconds: 15 },
    mutations: () => api.calls.filter((c) => c.method !== 'GET'),
  };

  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const body = init?.body ? (JSON.parse(init.body as string) as unknown) : undefined;
      api.calls.push({ method, url, body });
      const key = `${method} ${url}`;
      await api.gate[key];
      const forced = api.fail[key];
      if (forced) {
        delete api.fail[key];
        return forced();
      }
      return route(api, method, url, body);
    }),
  );
  return api;
}

const own = (o: Own): Record<string, string> =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Record<
    string,
    string
  >;

function route(api: Api, method: string, url: string, body: unknown): Response {
  if (url === '/api/settings/lang-rotation') {
    if (method === 'PUT') {
      api.rotation = body as Api['rotation'];
      // Like the server: a listed language that was switched off is switched on (one transaction).
      for (const l of api.list) if (api.rotation.langs.includes(l.code)) l.enabled = true;
      for (const l of api.list) l.inRotation = api.rotation.langs.includes(l.code);
    }
    return json(200, {
      ...api.rotation,
      available: api.list.filter((l) => l.enabled).map((l) => ({ code: l.code, name: l.name })),
    });
  }
  if (url === '/api/languages' && method === 'GET') return json(200, { items: api.list });
  if (url === '/api/languages' && method === 'POST') {
    const b = body as { code: string; name: string };
    if (api.list.some((l) => l.code === b.code))
      return json(409, errBody('language_exists', 'Мова вже є'));
    const created = item(b.code, b.name);
    api.list.push(created);
    return json(201, created);
  }
  if (url === '/api/languages/import/preview' || url === '/api/languages/import/commit') {
    const b = body as {
      files: Record<string, string>;
      mode: 'merge' | 'replace';
      name?: string;
      expect?: { added: number; changed: number; cleared: number };
    };
    const parsed = parseLocaleFolder(b.files);
    const found = parsed.code ? api.list.find((l) => l.code === parsed.code) : undefined;
    const plan =
      parsed.code && parsed.errors.length === 0
        ? planLocaleImport(parsed.code, api.strings[parsed.code] ?? {}, parsed.strings, b.mode)
        : null;
    const name = found?.name ?? parsed.name ?? b.name ?? null;
    if (url.endsWith('commit')) {
      if (
        plan &&
        b.expect &&
        (b.expect.added !== plan.added ||
          b.expect.changed !== plan.changed ||
          b.expect.cleared !== plan.cleared)
      ) {
        return json(409, errBody('import_changed', 'x'));
      }
      if (!plan || (!found && name === null))
        return json(400, {
          error: { code: 'invalid_import', message: 'x', details: parsed.errors },
        });
      if (!found) api.list.push(item(parsed.code!, name!));
      api.strings[parsed.code!] = plan.next as Record<string, string>;
      return json(200, {
        code: parsed.code,
        created: !found,
        added: plan.added,
        changed: plan.changed,
        unchanged: plan.unchanged,
        cleared: plan.cleared,
      });
    }
    return json(200, {
      code: parsed.code ?? '',
      name,
      exists: !!found,
      builtin: found?.builtin ?? false,
      mode: b.mode,
      added: plan?.added ?? 0,
      changed: plan?.changed ?? 0,
      unchanged: plan?.unchanged ?? 0,
      cleared: plan?.cleared ?? 0,
      needsName: !!parsed.code && !found && name === null,
      errors: parsed.errors,
      ignored: parsed.ignored,
      ignoredTotal: parsed.ignoredTotal,
    });
  }
  const exp = /^\/api\/languages\/([^/]+)\/export$/.exec(url);
  if (exp) {
    const code = decodeURIComponent(exp[1]!);
    const found = api.list.find((l) => l.code === code);
    if (!found) return json(404, errBody('not_found', 'Мову не знайдено'));
    return json(200, {
      code,
      name: found.name,
      files: buildLocaleFiles(code, found.name, api.strings[code] ?? {}),
    });
  }
  const m = /^\/api\/languages\/([^/]+)(?:\/(strings|translations))?$/.exec(url);
  if (!m) throw new Error(`Unmocked ${method} ${url}`);
  const code = decodeURIComponent(m[1]!);
  const found = api.list.find((l) => l.code === code);
  if (!found) return json(404, errBody('not_found', 'Мову не знайдено'));
  if (!m[2]) {
    if (method === 'PATCH') {
      Object.assign(found, body);
      return json(200, found);
    }
    if (method === 'DELETE') {
      api.list = api.list.filter((l) => l.code !== code);
      return new Response(null, { status: 204 });
    }
  }
  if (m[2] === 'strings') {
    const base = Object.fromEntries(STRING_KEYS.map((k) => [k, BUILTIN_STRINGS.uk[k]]));
    if (method === 'GET')
      return json(200, {
        code,
        name: found.name,
        builtin: found.builtin,
        own: api.strings[code] ?? {},
        base,
      });
    const patch = (body as { strings: Record<string, string> }).strings;
    const next = { ...(api.strings[code] ?? {}) };
    let changed = 0;
    for (const [k, v] of Object.entries(patch)) {
      if (v === '') delete next[k];
      else next[k] = v;
      changed += 1;
    }
    api.strings[code] = next;
    return json(200, { changed, own: next });
  }
  if (m[2] === 'translations') {
    if (method === 'GET')
      return json(200, {
        doctors: api.doctors.map((d) => ({ ...d, own: own(d.own) })),
        floors: api.floors.map((f) => ({ ...f, own: own(f.own) })),
        organization: { base: api.org.base, own: own(api.org.own) },
      });
    const b = body as {
      doctors?: ({ id: string } & Own)[];
      floors?: ({ id: string } & Own)[];
      organization?: Own;
    };
    const merge = (target: Own, patch: Own) => {
      for (const [k, v] of Object.entries(patch)) {
        if (k === 'id' || v === undefined) continue;
        if (v === '') delete target[k];
        else target[k] = v;
      }
    };
    for (const p of b.doctors ?? []) merge(api.doctors.find((d) => d.id === p.id)!.own, p);
    for (const p of b.floors ?? []) merge(api.floors.find((f) => f.id === p.id)!.own, p);
    if (b.organization) merge(api.org.own, b.organization);
    return json(200, {
      changed: (b.doctors?.length ?? 0) + (b.floors?.length ?? 0) + (b.organization ? 1 : 0),
      doctors: b.doctors?.length ?? 0,
      floors: b.floors?.length ?? 0,
      organization: b.organization ? 1 : 0,
    });
  }
  throw new Error(`Unmocked ${method} ${url}`);
}

export const ukKey = (key: StringKey) => BUILTIN_STRINGS.uk[key];
