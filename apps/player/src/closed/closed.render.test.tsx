// @vitest-environment jsdom
import { NO_ALERT, type PlayerState } from '@medtablo/shared';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App.js';
import type { WebAudio } from '../sound/audio.js';
import type { PlayerSession, SessionSnapshot } from '../session/session.js';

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
const state = (over: Partial<PlayerState> = {}): PlayerState => ({
  serverTime: '2026-01-07T10:00:00.000Z',
  organization: { name: 'Міська лікарня №1', subtitle: '', logoUrl: null },
  floor: null,
  look: { theme: 'blue', largeText: false },
  doctors: [],
  languages: [],
  langRotation: { langs: ['uk'], seconds: 15 },
  ...over,
});
const snap = (s: PlayerState): SessionSnapshot => ({
  phase: 'board',
  code: null,
  state: s,
  offline: false,
});

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'],
  });
  vi.setSystemTime(new Date('2026-01-07T10:00:00Z'));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('closed access on the board (ДП-4, ДП-5)', () => {
  it('shows "access ended" in Ukrainian and English, as the main landmark, no schedule', () => {
    const { session } = fakeSession(snap(state({ closed: true })));
    render(<App session={session} />);
    const main = screen.getByRole('main');
    expect(main.textContent).toContain('Доступ до сервісу завершено');
    expect(main.textContent).toContain('Access to the service has ended');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toContain('Доступ завершено');
    expect(document.querySelector('.sched')).toBeNull();
  });

  it('without a configured contact the text names the platform administrator, no contact line', () => {
    const { session } = fakeSession(snap(state({ closed: true })));
    render(<App session={session} />);
    const main = screen.getByRole('main');
    expect(main.textContent).toContain('адміністратора платформи');
    expect(main.textContent).toContain('platform administrator');
    expect(document.querySelector('.closed-contact')).toBeNull();
  });

  it('shows the email and the phone of the platform support, both languages', () => {
    const support = { email: 'help@example.org', phone: '+380 44 123 45 67' };
    const { session } = fakeSession(snap(state({ closed: true, support })));
    render(<App session={session} />);
    const main = screen.getByRole('main');
    expect(main.textContent).toContain('підтримки платформи');
    expect(main.textContent).toContain('platform support');
    expect(main.textContent).toContain('help@example.org');
    expect(main.textContent).toContain('+380 44 123 45 67');
    expect(main.textContent).not.toContain('адміністратора платформи');
    expect(document.querySelectorAll('.closed-contact')).toHaveLength(2);
  });

  it('shows only the part that is set', () => {
    const { session } = fakeSession(
      snap(state({ closed: true, support: { phone: '0800 123 456' } })),
    );
    render(<App session={session} />);
    const text = screen.getByRole('main').textContent!;
    expect(text).toContain('0800 123 456');
    expect(text).not.toContain('@');
  });

  it('a long contact does not break the layout classes and stays text (no markup injected)', () => {
    const email = `${'a'.repeat(60)}@${'b'.repeat(60)}.example.org`;
    const { session } = fakeSession(snap(state({ closed: true, support: { email } })));
    render(<App session={session} />);
    expect(document.querySelector('.closed-contact')?.textContent).toContain(email);
    expect(document.querySelector('.closed script')).toBeNull();
  });

  it('an open client never shows the contact, even if the state carries one', () => {
    const { session } = fakeSession(snap(state({ support: { email: 'help@example.org' } })));
    render(<App session={session} />);
    expect(screen.queryByText(/help@example.org/)).toBeNull();
  });

  it('the English part is marked as English', () => {
    const { session } = fakeSession(snap(state({ closed: true })));
    render(<App session={session} />);
    expect(document.querySelector('[lang="en"]')?.textContent).toContain('ended');
  });

  it('never shows "all clear" to a closed client, even with a fresh clearedAt', () => {
    const clearedAt = new Date(Date.now() - 5_000).toISOString();
    const { session } = fakeSession(
      snap(state({ closed: true, alert: { ...NO_ALERT, clearedAt } })),
    );
    render(<App session={session} />);
    expect(document.querySelector('.alert-screen')).toBeNull();
    expect(screen.queryByText(/ВІДБІЙ/)).toBeNull();
    expect(screen.getByRole('main').textContent).toContain('Доступ до сервісу завершено');
  });

  it('an open client with the same clearedAt still gets the all-clear screen', () => {
    const clearedAt = new Date(Date.now() - 5_000).toISOString();
    const { session } = fakeSession(snap(state({ alert: { ...NO_ALERT, clearedAt } })));
    render(<App session={session} />);
    expect(document.querySelector('.alert-screen')).not.toBeNull();
  });

  it('a state without the flag shows the schedule board, not the closed screen', () => {
    const { session } = fakeSession(snap(state()));
    render(<App session={session} />);
    expect(screen.queryByText('Доступ до сервісу завершено')).toBeNull();
  });

  it('active -> closed -> active without a reload: the screen comes and goes with the state', () => {
    const { session, push } = fakeSession(snap(state()));
    render(<App session={session} />);
    expect(screen.queryByText('Доступ до сервісу завершено')).toBeNull();
    push(snap(state({ closed: true })));
    expect(screen.getByRole('main').textContent).toContain('Доступ до сервісу завершено');
    push(snap(state()));
    expect(screen.queryByText('Доступ до сервісу завершено')).toBeNull();
    expect(screen.getByText('Міська лікарня №1')).toBeTruthy();
  });

  it('an active alert, then closed: the siren stops and no all-clear is shown', () => {
    const audio = {
      play: vi.fn(),
      chime: vi.fn(),
      stop: vi.fn(),
      close: vi.fn(),
      locked: () => false,
      unlock: vi.fn(),
      onChange: () => () => undefined,
    } as unknown as WebAudio;
    const red = {
      ...NO_ALERT,
      level: 'red' as const,
      since: new Date().toISOString(),
      data: true,
      siren: true,
    };
    const { session, push } = fakeSession({
      ...snap(state({ alert: NO_ALERT })),
      source: 'network',
    });
    render(<App session={session} makeAudio={() => audio} />);
    push({ ...snap(state({ alert: red })), source: 'network' });
    expect(document.querySelector('.alert-screen')).not.toBeNull();
    expect(audio.play).toHaveBeenCalled();
    const stops = vi.mocked(audio.stop).mock.calls.length;
    const clearedAt = new Date(Date.now()).toISOString();
    push({
      ...snap(state({ closed: true, alert: { ...NO_ALERT, clearedAt } })),
      source: 'network',
    });
    expect(document.querySelector('.alert-screen')).toBeNull();
    expect(screen.queryByText(/ВІДБІЙ/)).toBeNull();
    expect(screen.getByRole('main').textContent).toContain('Доступ до сервісу завершено');
    expect(vi.mocked(audio.stop).mock.calls.length).toBeGreaterThan(stops);
    expect(audio.chime).not.toHaveBeenCalled();
  });
});
