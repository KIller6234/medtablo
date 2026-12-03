// @vitest-environment jsdom
// Player-side cost of a state with translations (4.3d): parse, render, language switch, page flip,
// measure-copy DOM size, 24 h of timers. jsdom has no layout: reconcile/DOM-construction cost only
// (layout and paint on a TV box are NOT measured here). Multiply CPU numbers by ~6 for a Mi Box S.
// Run: npx vitest run --config scripts/perf/vitest.perf.config.ts scripts/perf/player-state.perf.tsx
import { gzipSync } from 'node:zlib';
import { playerStateSchema, type PlayerState } from '@medtablo/shared';
import { act, cleanup, render } from '@testing-library/react';
import { Profiler, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Board } from '../../apps/player/src/board/Board.js';
import { I18nProvider, i18nOf, type I18n } from '../../apps/player/src/i18n.js';
import { App } from '../../apps/player/src/App.js';
import type { PlayerSession, SessionSnapshot } from '../../apps/player/src/session/session.js';

let seed = 11;
const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
const SYL = 'ko na ri ma to le vi sha ge bu do zi an st pe th ch'.split(' ');
const word = (n: number) => Array.from({ length: n }, () => SYL[(rnd() * SYL.length) | 0]).join('');
const text = (len: number) => {
  let s = '';
  while (s.length < len) s += (s ? ' ' : '') + word(2 + ((rnd() * 3) | 0));
  return s.slice(0, len);
};
const pool = (size: number, len: number) => Array.from({ length: size }, () => text(len));
let LANGS = ['en', 'de', 'pl', 'fr'];
const ALL_LANGS = ['en', 'de', 'pl', 'fr', 'es', 'cs', 'sk', 'ro', 'hu', 'it'];

function makeState(
  n: number,
  lens: [number, number, number],
  pooled: boolean,
  floor: boolean,
): PlayerState {
  const P = (size: number, len: number) =>
    Object.fromEntries(['uk', ...LANGS].map((c) => [c, pool(size, len)]));
  const spec = P(25, lens[0]),
    sur = P(150, lens[1] - 6),
    note = P(8, lens[2]);
  const doctors = Array.from({ length: n }, (_, i) => {
    const si = (rnd() * 25) | 0,
      ni = (rnd() * 150) | 0,
      oi = (rnd() * 8) | 0,
      hn = rnd() < 0.25;
    const g = (m: Record<string, string[]>, idx: number, c: string, len: number) =>
      pooled ? m[c]![idx]! : text(len);
    const tr = Object.fromEntries(
      LANGS.map((c) => [
        c,
        {
          spec: g(spec, si, c, lens[0]),
          name: g(sur, ni, c, lens[1]) + ' А.Б.',
          ...(pooled ? (hn ? { note: note[c]![oi]! } : {}) : { note: text(lens[2]) }),
        },
      ]),
    );
    return {
      id: `c${String(i).padStart(24, '0')}`,
      floorNumber: 1 + (i % 3),
      spec: g(spec, si, 'uk', lens[0]),
      name: g(sur, ni, 'uk', lens[1]) + ' А.Б.',
      cabinet: String(100 + i),
      hours: ['08:00–14:00', '08:00–14:00', '', '10:00–16:00', ''],
      note: pooled ? (hn ? note.uk![oi]! : '') : text(lens[2]),
      isOff: i % 17 === 0,
      tr,
    };
  });
  const lang = (code: string) => ({ code, name: code, strings: {} as Record<string, string> });
  return {
    serverTime: '2026-01-07T10:00:00.000Z',
    organization: { name: 'Клініка', subtitle: 'Підзаголовок', logoUrl: null },
    floor: floor ? { number: 1, name: 'Поверх' } : null,
    look: { theme: 'blue', largeText: false },
    doctors,
    languages: ['uk', ...LANGS].map(lang),
    langRotation: { langs: ['uk', ...LANGS], seconds: 15 },
  };
}
const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1]!;
const p95 = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length * 0.95)]!;
const f = (x: number) => +x.toFixed(2);
const out = (o: object) => console.log('PERF ' + JSON.stringify(o));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('player: parse', () => {
  for (const [label, lens, pooled] of [
    ['pooled realistic', [30, 34, 20], true],
    ['pooled long', [60, 60, 100], true],
    ['random long (ceiling)', [60, 60, 100], false],
  ] as const) {
    it(`zod parse ${label}`, () => {
      const json = JSON.stringify(makeState(200, lens as [number, number, number], pooled, false));
      const jp: number[] = [],
        zp: number[] = [];
      let first = 0;
      for (let i = 0; i < 40; i++) {
        let t = performance.now();
        const o = JSON.parse(json);
        jp.push(performance.now() - t);
        t = performance.now();
        const r = playerStateSchema.safeParse(o);
        const d = performance.now() - t;
        if (i === 0) first = d;
        else zp.push(d);
        expect(r.success).toBe(true);
      }
      out({
        test: 'parse',
        label,
        rawKB: f(json.length / 1024),
        gzipKB: f(gzipSync(json).length / 1024),
        jsonParseMsMed: f(med(jp)),
        zodFirstMs: f(first),
        zodWarmMsMed: f(med(zp)),
        zodWarmMsP95: f(p95(zp)),
      });
    });
  }
});

const countNodes = (el: Element) => el.querySelectorAll('*').length + 1;
const withRO = () =>
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );

describe('player: render', () => {
  for (const withMeasure of [true, false]) {
    it(`Board 200 doctors all floors, measure copy ${withMeasure ? 'ON' : 'OFF'}`, () => {
      if (withMeasure) withRO();
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
      const state = makeState(200, [30, 34, 20], true, false);
      let fields = 0;
      const mk = (code: string): I18n => {
        const i = i18nOf(state, code);
        return { ...i, field: (tr, fld, base) => (fields++, i.field(tr, fld, base)) };
      };
      let commits: number[] = [];
      const tree = (i: I18n): ReactNode => (
        <Profiler id="b" onRender={(_i, _p, actual) => commits.push(actual)}>
          <I18nProvider value={i}>
            <Board state={state} />
          </I18nProvider>
        </Profiler>
      );
      const t0 = performance.now();
      const r = render(tree(mk('uk')));
      const mount = performance.now() - t0;
      const total = countNodes(r.container);
      const measureTbl = r.container.querySelector('table.measure');
      const meas = measureTbl ? countNodes(measureTbl) : 0;
      const vis = total - meas;

      // 10 s page timer: single language i18n kept constant (the same I18n object)
      const same = mk('uk');
      r.rerender(tree(same));
      commits = [];
      fields = 0;
      const flips: number[] = [];
      for (let i = 0; i < 60; i++) {
        const t = performance.now();
        act(() => void vi.advanceTimersByTime(10_000));
        flips.push(performance.now() - t);
      }
      const flipFields = fields / 60;
      const flipCommit = med(commits);

      // language switch: new I18n value (as App does when the rotation slot changes)
      const codes = ['en', 'de', 'pl', 'fr', 'uk'];
      const sw: number[] = [],
        swCommit: number[] = [];
      fields = 0;
      commits = [];
      for (let i = 0; i < 25; i++) {
        const next = mk(codes[i % 5]!);
        const t = performance.now();
        act(() => r.rerender(tree(next)));
        sw.push(performance.now() - t);
      }
      swCommit.push(...commits);
      out({
        test: 'render',
        measureCopy: withMeasure,
        mountMs: f(mount),
        domNodesTotal: total,
        domNodesMeasureCopy: meas,
        domNodesVisible: vis,
        pageFlipMsMed: f(med(flips)),
        pageFlipFieldCallsPerFlip: f(flipFields),
        pageFlipReactCommitMsMed: f(flipCommit),
        langSwitchMsMed: f(med(sw)),
        langSwitchMsP95: f(p95(sw)),
        langSwitchFieldCallsPerSwitch: f(fields / 25),
        langSwitchReactCommitMsMed: f(med(swCommit)),
      });
    });
  }
});

describe('player: 24 h of timers (virtual time)', () => {
  it('state refresh every 30 s with a fresh identical state object, 2 languages rotate, page flips, clock ticks', () => {
    withRO();
    vi.useFakeTimers({
      toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'],
    });
    vi.setSystemTime(new Date('2026-01-07T10:00:00Z'));
    const base = makeState(200, [30, 34, 20], true, false);
    const json = JSON.stringify(base);
    let listener: ((s: SessionSnapshot) => void) | null = null;
    const snap = (): SessionSnapshot => ({
      phase: 'board',
      code: null,
      state: playerStateSchema.parse(JSON.parse(json)),
      offline: false,
    });
    const session: PlayerSession = {
      start() {},
      stop() {},
      subscribe(l) {
        listener = l;
        l(snap());
        return () => {
          listener = null;
        };
      },
    };
    const r = render(<App session={session} />);
    const timerCount = () => vi.getTimerCount?.() ?? -1;
    const heap = () => {
      global.gc?.();
      return process.memoryUsage().heapUsed / 1048576;
    };
    const t0Timers = timerCount();
    const h0 = heap();
    const nodes0 = countNodes(r.container);
    const samples: { h: number; timers: number; nodes: number }[] = [];
    let renderMs = 0;
    const HOURS = 24,
      STEPS = HOURS * 120; // 30 s steps
    const t0 = performance.now();
    for (let i = 1; i <= STEPS; i++) {
      const a = performance.now();
      act(() => {
        vi.advanceTimersByTime(30_000);
        listener!(snap()); // the 30 s poll: a NEW parsed object, same content
      });
      renderMs += performance.now() - a;
      if (i % 720 === 0)
        samples.push({ h: f(heap()), timers: timerCount(), nodes: countNodes(r.container) });
    }
    out({
      test: '24h',
      virtualHours: HOURS,
      wallSec: f((performance.now() - t0) / 1000),
      heapStartMB: f(h0),
      samplesEvery6h: samples,
      timersStart: t0Timers,
      nodesStart: nodes0,
      avgMsPerPollRound: f(renderMs / STEPS),
      gcExposed: typeof global.gc === 'function',
    });
    expect(samples.at(-1)!.timers).toBe(t0Timers);
  }, 600_000);
});

describe('state size by number of translation languages (200 doctors, gzip level 6 and 1)', () => {
  it('scaling', () => {
    const rows: object[] = [];
    for (const [label, lens] of [
      ['pooled realistic', [30, 34, 20]],
      ['pooled long', [60, 60, 100]],
    ] as const) {
      for (const n of [0, 1, 2, 4, 6, 10]) {
        LANGS = ALL_LANGS.slice(0, n);
        const st = makeState(200, lens as [number, number, number], true, false);
        if (n === 0) for (const d of st.doctors) delete d.tr;
        const json = JSON.stringify(st);
        rows.push({
          label,
          translationLangs: n,
          rawKB: f(json.length / 1024),
          gzip6KB: f(gzipSync(json).length / 1024),
          gzip1KB: f(gzipSync(json, { level: 1 }).length / 1024),
        });
      }
    }
    LANGS = ['en', 'de', 'pl', 'fr'];
    out({ test: 'scaling', rows });
  });
});
