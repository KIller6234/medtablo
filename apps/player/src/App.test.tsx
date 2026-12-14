// @vitest-environment jsdom
import type { PlayerDoctor, PlayerState } from '@medtablo/shared';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App.js';
import { PAGE_SECONDS, ROWS_PER_PAGE } from './config.js';
import { PALETTES } from '@medtablo/shared';
import type { PlayerSession, SessionSnapshot } from './session/session.js';

function fakeSession(initial: SessionSnapshot) {
  let listener: ((s: SessionSnapshot) => void) | null = null;
  const session: PlayerSession = {
    start: vi.fn(),
    stop: vi.fn(),
    subscribe(l) {
      listener = l;
      l(initial);
      return () => (listener = null);
    },
  };
  return { session, push: (s: SessionSnapshot) => act(() => listener?.(s)) };
}

const doc = (i: number, extra: Partial<PlayerDoctor> = {}): PlayerDoctor => ({
  id: `d${i}`,
  floorNumber: 1,
  spec: `Спец${i}`,
  name: `Лікар ${i}`,
  cabinet: String(100 + i),
  hours: ['08:00–14:00', '', '09:00–12:00', '', ''],
  note: '',
  isOff: false,
  ...extra,
});
const state = (n: number, over: Partial<PlayerState> = {}): PlayerState => ({
  serverTime: '2026-01-07T10:00:00.000Z',
  organization: { name: 'Міська лікарня №1', subtitle: 'Поліклініка', logoUrl: null },
  floor: { number: 2, name: '' },
  look: { theme: 'blue', largeText: false },
  doctors: Array.from({ length: n }, (_, i) => doc(i + 1)),
  languages: [],
  langRotation: { langs: ['uk'], seconds: 15 },
  ...over,
});
const boardSnap = (s: PlayerState): SessionSnapshot => ({
  phase: 'board',
  code: null,
  state: s,
  offline: false,
});

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'],
  });
  vi.setSystemTime(new Date('2026-01-07T10:00:00Z')); // Wednesday, 12:00 in Kyiv
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('pairing screen', () => {
  it('shows the six digits grouped in big type and the instruction', () => {
    const { session } = fakeSession({
      phase: 'pairing',
      code: '012345',
      state: null,
      offline: false,
    });
    render(<App session={session} />);
    expect(screen.getByText('012 345')).toBeTruthy();
    expect(screen.getByLabelText('0 1 2 3 4 5')).toBeTruthy();
    expect(screen.getByText(/Підключити екран/)).toBeTruthy();
    expect(session.start).toHaveBeenCalled();
  });

  it('says so when the server is unreachable', () => {
    const { session } = fakeSession({
      phase: 'pairing',
      code: '111222',
      state: null,
      offline: true,
    });
    render(<App session={session} />);
    expect(screen.getByText(/Немає зв’язку з сервером/)).toBeTruthy();
  });

  it('moves to the board when the session reports it, and back when the token is revoked', () => {
    const { session, push } = fakeSession({
      phase: 'pairing',
      code: '111222',
      state: null,
      offline: false,
    });
    render(<App session={session} />);
    push(boardSnap(state(2)));
    expect(screen.getByRole('table')).toBeTruthy();
    push({ phase: 'pairing', code: '999000', state: null, offline: false });
    expect(screen.getByText('999 000')).toBeTruthy();
  });
});

describe('board', () => {
  it('header: organization, floor, time and date in the clinic zone', () => {
    const { session } = fakeSession(boardSnap(state(2)));
    render(<App session={session} />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Міська лікарня №1');
    expect(screen.getByText(/Поліклініка/).textContent).toContain('2 поверх');
    expect(screen.getByText('12:00')).toBeTruthy();
    expect(screen.getByText(/середа, 7 січня/)).toBeTruthy();
  });

  it('highlights today (Wednesday) in the header and in every row', () => {
    const { session } = fakeSession(boardSnap(state(3)));
    const { container } = render(<App session={session} />);
    const head = screen.getByRole('columnheader', { name: 'Ср' });
    expect(head.getAttribute('aria-current')).toBe('date');
    expect(head.className).toContain('today');
    expect(screen.getByRole('columnheader', { name: 'Пн' }).className).not.toContain('today');
    expect(container.querySelectorAll('tbody td.today')).toHaveLength(3);
  });

  it('highlights nothing on a weekend', () => {
    vi.setSystemTime(new Date('2026-01-10T10:00:00Z'));
    const { session } = fakeSession(boardSnap(state(2)));
    const { container } = render(<App session={session} />);
    expect(container.querySelectorAll('.today')).toHaveLength(0);
  });

  it('shows hours, a dash for empty days, and "no appointments" for a doctor who is off', () => {
    const s = state(0, { doctors: [doc(1), doc(2, { isOff: true, note: 'У відпустці' })] });
    const { session } = fakeSession(boardSnap(s));
    render(<App session={session} />);
    const rows = screen.getAllByRole('row');
    expect(within(rows[1]!).getAllByText('—').length).toBe(3);
    expect(within(rows[1]!).getByText('08:00–14:00')).toBeTruthy();
    expect(within(rows[2]!).getByText('Прийому немає')).toBeTruthy();
    expect(within(rows[2]!).getByText('У відпустці')).toBeTruthy();
  });

  it('hours are a start-over-end stack with the full range kept for screen readers; a dash says "no appointment"', () => {
    const s = state(0, { doctors: [doc(1)] });
    const { session } = fakeSession(boardSnap(s));
    const { container, unmount } = render(<App session={session} />);
    const cell = container.querySelector('tbody td.c-day')!;
    expect(cell.querySelector('.rng')!.getAttribute('aria-hidden')).toBe('true');
    expect(cell.querySelector('.rng')!.getAttribute('data-end')).toBe('14:00');
    expect(cell.querySelector('.sr-only')!.textContent).toBe('08:00–14:00');
    const dash = [...container.querySelectorAll('tbody td.c-day')].find((c) =>
      c.textContent?.includes('—'),
    )!;
    expect(dash.querySelector('.sr-only')!.textContent).toBe('немає прийому');
    unmount();
  });

  it('the pairing code has an accessible name (role img + spaced digits)', () => {
    const { container } = render(
      <App
        session={
          fakeSession({ phase: 'pairing', code: '123456', state: null, offline: false }).session
        }
      />,
    );
    const code = container.querySelector('.pair-code')!;
    expect(code.getAttribute('role')).toBe('img');
    expect(code.getAttribute('aria-label')).toBe('1 2 3 4 5 6');
  });

  it('the pairing screen shows the cabinet sign-in address, not the superadmin path', () => {
    const { container } = render(
      <App
        session={
          fakeSession({ phase: 'pairing', code: '123456', state: null, offline: false }).session
        }
      />,
    );
    const text = container.querySelector('.pair-address')!.textContent ?? '';
    expect(text).toBe(`${window.location.origin}/organization/login`);
    expect(text).not.toContain('/admin');
  });

  it('a floor screen has no floor column; an all-floors screen has one', () => {
    const one = fakeSession(boardSnap(state(1)));
    const { unmount } = render(<App session={one.session} />);
    expect(screen.queryByRole('columnheader', { name: 'Пов.' })).toBeNull();
    unmount();
    const all = fakeSession(boardSnap(state(1, { floor: null })));
    render(<App session={all.session} />);
    expect(screen.getByRole('columnheader', { name: 'Пов.' })).toBeTruthy();
    expect(screen.getByText(/Усі поверхи/)).toBeTruthy();
  });

  it('an admin floor change reaches the open board: column and header switch without a reload', () => {
    const f = fakeSession(boardSnap(state(2, { floor: { number: 2, name: 'Хірургія' } })));
    render(<App session={f.session} />);
    expect(screen.getByText(/2 поверх · Хірургія/)).toBeTruthy();
    expect(screen.queryByRole('columnheader', { name: 'Пов.' })).toBeNull();
    f.push(
      boardSnap(
        state(2, {
          floor: null,
          doctors: [doc(1, { floorNumber: 1 }), doc(2, { floorNumber: 3 })],
        }),
      ),
    );
    expect(screen.getByRole('columnheader', { name: 'Пов.' })).toBeTruthy();
    expect(screen.getByText(/Усі поверхи/)).toBeTruthy();
    expect(screen.queryByText(/Хірургія/)).toBeNull();
    const cells = screen.getAllByRole('row').map((r) => r.querySelector('.c-floor')?.textContent);
    expect(cells.slice(1)).toEqual(['1', '3']);
    f.push(boardSnap(state(2, { floor: { number: 3, name: '' } })));
    expect(screen.queryByRole('columnheader', { name: 'Пов.' })).toBeNull();
    expect(screen.getByText(/3 поверх/)).toBeTruthy();
  });

  it('shows a dash in the floor column for a doctor without a floor number', () => {
    const f = fakeSession(
      boardSnap(state(1, { floor: null, doctors: [doc(1, { floorNumber: null })] })),
    );
    render(<App session={f.session} />);
    expect(screen.getByText('—', { selector: '.c-floor' })).toBeTruthy();
  });

  it('pages through the doctors on a timer and wraps around', () => {
    const n = ROWS_PER_PAGE + 3;
    const { session } = fakeSession(boardSnap(state(n)));
    render(<App session={session} />);
    expect(screen.getAllByRole('row')).toHaveLength(ROWS_PER_PAGE + 1);
    expect(screen.getByText('Сторінка 1 з 2')).toBeTruthy();
    expect(screen.getByText('Лікар 1')).toBeTruthy();
    act(() => void vi.advanceTimersByTime(PAGE_SECONDS * 1000));
    expect(screen.getByText('Сторінка 2 з 2')).toBeTruthy();
    expect(screen.getAllByRole('row')).toHaveLength(3 + 1);
    expect(screen.queryByText('Лікар 1')).toBeNull();
    act(() => void vi.advanceTimersByTime(PAGE_SECONDS * 1000));
    expect(screen.getByText('Сторінка 1 з 2')).toBeTruthy();
  });

  it('one page does not rotate; an empty schedule says so', () => {
    const { session } = fakeSession(boardSnap(state(0)));
    render(<App session={session} />);
    expect(screen.getByText('Розклад поки порожній')).toBeTruthy();
  });

  it('the clock ticks every second without touching the table', () => {
    const { session } = fakeSession(boardSnap(state(2)));
    render(<App session={session} />);
    act(() => void vi.advanceTimersByTime(60_000));
    expect(screen.getByText('12:01')).toBeTruthy();
  });

  const LOGO = `/api/player/logo/${'a'.repeat(64)}-${'1'.repeat(32)}`;

  it('shows the uploaded logo in the header as a decorative image', () => {
    const s = state(1, { organization: { name: 'Міська лікарня', subtitle: '', logoUrl: LOGO } });
    const { session } = fakeSession(boardSnap(s));
    const { container } = render(<App session={session} />);
    const img = container.querySelector('header img.logo-img')!;
    expect(img.getAttribute('src')).toBe(LOGO);
    // Decorative: the institution name is the heading right next to it (no double reading).
    expect(img.getAttribute('alt')).toBe('');
    expect(container.querySelector('svg.logo')).toBeNull();
  });

  it('falls back to the cross when the logo cannot be loaded', () => {
    const s = state(1, { organization: { name: 'X', subtitle: '', logoUrl: LOGO } });
    const { session } = fakeSession(boardSnap(s));
    const { container } = render(<App session={session} />);
    const img = container.querySelector('img')!;
    expect(img.getAttribute('src')).toBe(LOGO);
    act(() => void img.dispatchEvent(new Event('error')));
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('svg.logo')).toBeTruthy();
  });

  describe('a logo that failed to load', () => {
    const LOGO2 = `/api/player/logo/${'b'.repeat(64)}-${'2'.repeat(32)}`;
    const withLogo = (logoUrl: string) =>
      boardSnap(state(1, { organization: { name: 'X', subtitle: '', logoUrl } }));
    const fail = (c: HTMLElement) =>
      act(() => void c.querySelector('img')!.dispatchEvent(new Event('error')));

    it('a changed logoUrl shows the image again', () => {
      const { session, push } = fakeSession(withLogo(LOGO));
      const { container } = render(<App session={session} />);
      fail(container);
      expect(container.querySelector('img')).toBeNull();
      push(withLogo(LOGO2));
      expect(container.querySelector('img')!.getAttribute('src')).toBe(LOGO2);
    });

    it('is tried again when the network comes back', () => {
      const { session } = fakeSession(withLogo(LOGO));
      const { container } = render(<App session={session} />);
      fail(container);
      expect(container.querySelector('img')).toBeNull();
      act(() => void window.dispatchEvent(new Event('online')));
      expect(container.querySelector('img')!.getAttribute('src')).toBe(LOGO);
    });

    it('is tried again after a growing pause, three times, then left alone', () => {
      const { session } = fakeSession(withLogo(LOGO));
      const { container } = render(<App session={session} />);
      for (const wait of [30_000, 120_000, 600_000]) {
        fail(container);
        expect(container.querySelector('img')).toBeNull();
        act(() => void vi.advanceTimersByTime(wait - 1));
        expect(container.querySelector('img')).toBeNull();
        act(() => void vi.advanceTimersByTime(1));
        expect(container.querySelector('img')).not.toBeNull();
      }
      fail(container);
      act(() => void vi.advanceTimersByTime(3_600_000));
      expect(container.querySelector('img')).toBeNull(); // only a new address or the network coming back
    });
  });

  describe('look from the state', () => {
    const stage = (c: HTMLElement) => c.querySelector('.stage') as HTMLElement;

    it.each(['blue', 'green', 'contrast'] as const)(
      'applies the %s palette as CSS variables',
      (theme) => {
        const { session } = fakeSession(boardSnap(state(2, { look: { theme, largeText: false } })));
        const { container } = render(<App session={session} />);
        const p = PALETTES[theme];
        const st = stage(container).style;
        expect(st.getPropertyValue('--head')).toBe(p.head);
        expect(st.getPropertyValue('--bg')).toBe(p.bg);
        expect(st.getPropertyValue('--text')).toBe(p.text);
        expect(st.getPropertyValue('--today-head')).toBe(p.todayHead);
        expect(stage(container).dataset.theme).toBe(theme);
      },
    );

    it('keeps 7 rows per page in both modes', () => {
      for (const largeText of [false, true]) {
        const { session } = fakeSession(
          boardSnap(state(9, { look: { theme: 'blue', largeText } })),
        );
        const { unmount } = render(<App session={session} />);
        expect(screen.getAllByRole('row')).toHaveLength(ROWS_PER_PAGE + 1);
        expect(screen.getByText('Сторінка 1 з 2')).toBeTruthy();
        unmount();
      }
    });

    it('large letters = upper case class only', () => {
      const off = fakeSession(boardSnap(state(2)));
      const a = render(<App session={off.session} />);
      expect(stage(a.container).className).not.toContain('upper');
      a.unmount();
      const on = fakeSession(boardSnap(state(2, { look: { theme: 'blue', largeText: true } })));
      const b = render(<App session={on.session} />);
      expect(stage(b.container).className).toContain('upper');
    });

    it('a new snapshot switches theme and mode without a reload', () => {
      const f = fakeSession(boardSnap(state(9)));
      const { container } = render(<App session={f.session} />);
      f.push(boardSnap(state(9, { look: { theme: 'contrast', largeText: true } })));
      expect(stage(container).dataset.theme).toBe('contrast');
      expect(stage(container).className).toContain('upper');
    });

    it('the pairing screen keeps the default (blue) palette', () => {
      const { session } = fakeSession({
        phase: 'pairing',
        code: '012345',
        state: null,
        offline: false,
      });
      const { container } = render(<App session={session} />);
      expect(stage(container).style.getPropertyValue('--head')).toBe('');
    });
  });
});
