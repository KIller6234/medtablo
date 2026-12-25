// In-memory stand-in for the screens/floors API used by the component tests (not a test file).
import { vi } from 'vitest';
import type { Floor, Screen, ScreenGroup, ScreenPairPreview } from '@medtablo/shared';
import { errBody, json } from '../../test/helpers.js';

export const NOW = '2026-01-05T12:00:00.000Z';

export const screenOf = (id: string, over: Partial<Screen> = {}): Screen => ({
  id,
  name: `Екран ${id}`,
  floorId: null,
  paired: true,
  status: 'online',
  lastSeenAt: NOW,
  mode: 'schedule',
  playerVersion: '1.0.0',
  client: 'browser',
  appVersion: null,
  groupId: null,
  createdAt: NOW,
  ...over,
});

export const floorOf = (id: string, number: number, name = ''): Floor => ({
  id,
  number,
  name,
  shelter: '',
  doctors: 0,
  screens: 0,
});

export const PREVIEW: ScreenPairPreview = {
  ageSec: 125,
  expiresAt: NOW,
  client: 'android',
  playerVersion: '2.1.0',
  sameNetwork: false,
};

export type SectorKey = 'education' | 'sport' | 'culture' | 'transport';
type Named = { id: string; name: string };

const empty = { customFields: [], translations: {} };
/** The overview answer of a sector product, as little as the cabinet's schema accepts. */
function overviewOf(product: SectorKey, items: Named[], eduMode: 'school' | 'higher'): unknown {
  const rows = items.map((o, i) => ({ ...o, sortOrder: i, translations: {} }));
  if (product === 'education') {
    return {
      groups: rows,
      bells: [],
      settings: { swapParity: false, mode: eduMode },
      customFields: empty.customFields,
      limits: { lessons: 1, groups: 1, importRows: 1 },
    };
  }
  const limits = { sessions: 1, venues: 1, sections: 1, importRows: 1 };
  if (product === 'sport') {
    return {
      venues: rows.map((r) => ({ ...r, capacity: null })),
      sections: [],
      settings: { swapParity: false },
      customFields: empty.customFields,
      limits,
    };
  }
  if (product === 'culture') {
    return {
      venues: rows.map((r) => ({ ...r, capacity: null })),
      events: [],
      settings: { horizonDays: 3 },
      customFields: empty.customFields,
      limits: { shows: 1, venues: 1, events: 1, importRows: 1 },
    };
  }
  return {
    stops: rows.map((r) => ({ ...r, platforms: null })),
    routes: [],
    settings: { pageSize: 10, soonMin: 10, horizonHours: 6, groupBy: 'time' },
    customFields: empty.customFields,
    limits: { departures: 1, stops: 1, routes: 1, importRows: 1 },
  };
}

export interface Call {
  method: string;
  url: string;
  body: unknown;
}

export interface Api {
  calls: Call[];
  screens: Screen[];
  floors: Floor[];
  groups: ScreenGroup[];
  canManageGroups: boolean;
  /** Groups, halls and stops that the overview of each sector product lists. */
  targets: Partial<Record<SectorKey, Named[]>>;
  /** The kind of institution the education overview reports (ADR 0056). */
  eduMode: 'school' | 'higher';
  /** `false` = the account is limited to branches (КК-6). */
  allFloorsAllowed?: boolean;
  /** `METHOD url` -> forced response. */
  fail: Record<string, () => Response>;
  mutations(): Call[];
}

/** Same contract as the server for the routes the screens tab uses. */
export function installApi(
  init: Partial<Pick<Api, 'screens' | 'floors' | 'groups' | 'canManageGroups'>> = {},
): Api {
  const api: Api = {
    calls: [],
    screens: init.screens ?? [],
    floors: init.floors ?? [],
    groups: init.groups ?? [],
    canManageGroups: init.canManageGroups ?? true,
    targets: {},
    eduMode: 'school',
    fail: {},
    mutations: () => api.calls.filter((c) => c.method !== 'GET'),
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(init.body as string) : undefined;
      api.calls.push({ method, url, body });
      const forced = api.fail[`${method} ${url}`];
      if (forced) return forced();
      if (method === 'GET' && url.split('?')[0] === '/api/floors')
        return json(200, {
          items: api.floors,
          ...(api.allFloorsAllowed === false ? { allFloorsAllowed: false } : {}),
        });
      const ov = /^\/api\/(education|sport|culture|transport)\/overview$/.exec(url);
      if (ov && method === 'GET') {
        const key = ov[1] as SectorKey;
        return json(200, overviewOf(key, api.targets[key] ?? [], api.eduMode));
      }
      if (method === 'GET' && url === '/api/screens') {
        return json(200, { items: api.screens, serverTime: NOW });
      }
      if (url === '/api/screen-groups' && method === 'GET')
        return json(200, { items: api.groups, canManage: api.canManageGroups });
      if (url === '/api/screen-groups' && method === 'POST') {
        const created = { id: `g${api.groups.length + 1}`, name: body.name };
        api.groups = [...api.groups, created];
        return json(201, created);
      }
      const g = /^\/api\/screen-groups\/([^/]+)$/.exec(url);
      if (g && method === 'PATCH') {
        api.groups = api.groups.map((x) => (x.id === g[1] ? { ...x, name: body.name } : x));
        return json(200, { id: g[1], name: body.name });
      }
      if (g && method === 'DELETE') {
        api.groups = api.groups.filter((x) => x.id !== g[1]);
        api.screens = api.screens.map((s) => (s.groupId === g[1] ? { ...s, groupId: null } : s));
        return new Response(null, { status: 204 });
      }
      if (url.startsWith('/api/screens/bulk/')) return json(200, { changed: body.ids.length });
      if (url === '/api/screens/pair/preview') return json(200, PREVIEW);
      if (url === '/api/screens/pair') {
        const created = screenOf(`n${api.screens.length + 1}`, {
          name: body.name,
          floorId: body.floorId,
          status: 'never',
          lastSeenAt: null,
          mode: null,
        });
        api.screens = [...api.screens, created];
        return json(201, created);
      }
      const m = /^\/api\/screens\/([^/]+)$/.exec(url);
      if (m && method === 'PATCH') {
        api.screens = api.screens.map((s) => (s.id === m[1] ? { ...s, ...body } : s));
        return json(
          200,
          api.screens.find((s) => s.id === m[1]),
        );
      }
      const un = /^\/api\/screens\/([^/]+)\/unpair$/.exec(url);
      if (un && method === 'POST') {
        api.screens = api.screens.map((s) =>
          s.id === un[1] ? { ...s, paired: false, status: 'offline', mode: null } : s,
        );
        return json(
          200,
          api.screens.find((s) => s.id === un[1]),
        );
      }
      if (m && method === 'DELETE') {
        api.screens = api.screens.filter((s) => s.id !== m[1]);
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unmocked request: ${method} ${url}`);
    }),
  );
  return api;
}

export const invalidCode = () =>
  json(404, errBody('pair_code_invalid', 'Код не знайдено або застарів. Перевірте код на екрані.'));
