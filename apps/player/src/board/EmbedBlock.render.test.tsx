// @vitest-environment jsdom
// ADR 0029: the block with a foreign page. The frame element is built in ONE place with fixed attributes;
// it is not drawn at all unless the address passes the shared rules again, the probe did not refuse,
// and the board is live; an alert, the all-clear, a closed access and an offline board show no frame.
import type { PlayerEmbed, PlayerState } from '@medtablo/shared';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App.js';
import { I18nProvider, makeI18n } from '../i18n.js';
import type { PlayerSession, SessionSnapshot } from '../session/session.js';
import { EMBED_LOAD_TIMEOUT_MS, EMBED_RETRY_MS, EmbedBlock } from './EmbedBlock.js';
import { resetFrameSrcPolicyForTests } from './embed-csp.js';

const embed = (over: Partial<PlayerEmbed> = {}): PlayerEmbed => ({
  url: 'https://news.example.com/a?x=1',
  placement: 'right',
  sizePct: 30,
  allow: ['news.example.com'],
  ...over,
});
const OWN = ['tv.hospital.org'];
const mount = (e: PlayerEmbed, live = true, code = 'uk') =>
  render(
    <I18nProvider value={makeI18n(code)}>
      <EmbedBlock embed={e} live={live} own={OWN} />
    </I18nProvider>,
  );
const frame = () => document.querySelector('iframe');

beforeEach(() => {
  resetFrameSrcPolicyForTests();
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('the frame element', () => {
  it('has exactly the attributes of ADR 0029 and nothing else', () => {
    mount(embed());
    const f = frame()!;
    expect(f.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin');
    expect(f.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(f.getAttribute('allow')).toBe('');
    expect(f.getAttribute('loading')).toBe('eager');
    expect(f.getAttribute('src')).toBe('https://news.example.com/a?x=1');
    expect(f.getAttribute('title')).toBe('Вбудована сторінка: news.example.com');
    expect(f.hasAttribute('srcdoc')).toBe(false);
    expect(f.hasAttribute('allowfullscreen')).toBe(false);
    expect([...f.attributes].map((a) => a.name).sort()).toEqual(
      ['allow', 'class', 'loading', 'referrerpolicy', 'sandbox', 'src', 'tabindex', 'title'].sort(),
    );
    // None of the dangerous sandbox tokens.
    for (const bad of [
      'allow-top-navigation',
      'allow-forms',
      'allow-popups',
      'allow-modals',
      'allow-downloads',
      'allow-pointer-lock',
      'allow-presentation',
    ])
      expect(f.getAttribute('sandbox')).not.toContain(bad);
  });

  it('is one frame; the title follows the language of the board', () => {
    mount(embed(), true, 'en');
    expect(document.querySelectorAll('iframe')).toHaveLength(1);
    expect(frame()!.getAttribute('title')).toBe('Embedded page: news.example.com');
  });

  it('carries the layout: place and size', () => {
    const { container, rerender } = mount(embed({ placement: 'right', sizePct: 25 }));
    const box = container.querySelector('.bembed') as HTMLElement;
    expect(box.classList.contains('bembed-right')).toBe(true);
    expect(box.style.width).toBe('25%');
    rerender(
      <I18nProvider value={makeI18n('uk')}>
        <EmbedBlock embed={embed({ placement: 'bottom', sizePct: 25 })} live own={OWN} />
      </I18nProvider>,
    );
    const b = container.querySelector('.bembed') as HTMLElement;
    expect(b.classList.contains('bembed-bottom')).toBe(true);
    expect(b.style.height).toBe('25%');
  });
});

describe('no frame at all', () => {
  const none = (e: PlayerEmbed) => {
    const { container } = mount(e);
    expect(frame()).toBeNull();
    // A neutral stub, never an empty hole and never the address.
    expect(container.textContent).toBe('Сторінка тимчасово недоступна');
  };
  it('when the address no longer passes the shared rules (a tampered or cached state)', () => {
    none(embed({ url: 'javascript:alert(1)' }));
    none(embed({ url: 'http://news.example.com/' }));
    none(embed({ url: 'https://evil.example.org/', allow: ['news.example.com'] }));
    none(embed({ url: 'https://news.example.com:8443/' }));
    none(embed({ url: 'https://user@news.example.com/' }));
    none(embed({ url: 'https://127.0.0.1/', allow: ['news.example.com'] }));
    none(embed({ url: 'data:text/html,x' }));
  });
  it('for the board host itself and its whole domain (allow-same-origin would unbox the sandbox)', () => {
    none(embed({ url: 'https://tv.hospital.org/', allow: ['tv.hospital.org'] }));
    none(embed({ url: 'https://www.hospital.org/', allow: ['www.hospital.org'] }));
  });
  it('also when the host of the page itself is the board (location.hostname by default)', () => {
    const host = window.location.hostname;
    const { container } = render(
      <I18nProvider value={makeI18n('uk')}>
        <EmbedBlock
          embed={embed({ url: `https://${host}.example.com/`, allow: [`${host}.example.com`] })}
          live
        />
      </I18nProvider>,
    );
    // `localhost.example.com` is not ours; but the bare host is:
    expect(container.querySelector('iframe')).not.toBeNull();
    expect(container.querySelector('iframe')?.getAttribute('title')).toContain(host);
    cleanup();
    const r = render(
      <I18nProvider value={makeI18n('uk')}>
        <EmbedBlock embed={embed({ url: `https://${host}/`, allow: [host] })} live />
      </I18nProvider>,
    );
    expect(r.container.querySelector('iframe')).toBeNull();
    expect(r.container.textContent).toBe('Сторінка тимчасово недоступна');
  });
});

describe('stubs', () => {
  it.each(['blocked', 'redirect_off_list'] as const)(
    'probe %s: a neutral text with the host, no frame',
    (state) => {
      mount(embed({ probe: { state, at: '2026-12-18T10:00:00.000Z' } }));
      expect(frame()).toBeNull();
      expect(screen.getByRole('status').textContent).toBe(
        'news.example.com не дозволяє показ на табло',
      );
    },
  );
  it('probe ok or none: the frame', () => {
    mount(embed({ probe: { state: 'ok', at: '2026-12-18T10:00:00.000Z' } }));
    expect(frame()).not.toBeNull();
  });
  it('the stub is in the language of the board', () => {
    mount(embed({ probe: { state: 'blocked', at: '2026-12-18T10:00:00.000Z' } }), true, 'en');
    expect(screen.getByRole('status').textContent).toBe(
      'news.example.com does not allow display on the board',
    );
  });
  it('an IDN host is shown the way a person reads it', () => {
    const host = new URL('https://пошта.укр').hostname;
    mount(
      embed({
        url: 'https://пошта.укр/',
        allow: [host],
        probe: { state: 'blocked', at: '2026-12-18T10:00:00.000Z' },
      }),
    );
    expect(screen.getByRole('status').textContent).toContain('пошта.укр');
  });
  it('offline: the frame is not drawn, a "no connection" stub is', () => {
    mount(embed(), false);
    expect(frame()).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Немає зв’язку');
  });
  it('no load event within 20 s: the stub; a load event in time: the frame stays', () => {
    mount(embed());
    act(() => void vi.advanceTimersByTime(EMBED_LOAD_TIMEOUT_MS - 1));
    expect(frame()).not.toBeNull();
    act(() => void vi.advanceTimersByTime(2));
    expect(frame()).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('news.example.com');
    cleanup();

    mount(embed());
    act(() => void vi.advanceTimersByTime(5_000));
    fireEvent.load(frame()!);
    act(() => void vi.advanceTimersByTime(60_000));
    expect(frame()).not.toBeNull();
  });
  it('a new address starts a new wait', () => {
    const { rerender } = mount(embed());
    act(() => void vi.advanceTimersByTime(19_000));
    rerender(
      <I18nProvider value={makeI18n('uk')}>
        <EmbedBlock embed={embed({ url: 'https://news.example.com/b' })} live own={OWN} />
      </I18nProvider>,
    );
    act(() => void vi.advanceTimersByTime(19_000));
    expect(frame()).not.toBeNull();
  });
  it('coming back online mounts the frame again', () => {
    const { rerender } = mount(embed(), false);
    expect(frame()).toBeNull();
    rerender(
      <I18nProvider value={makeI18n('uk')}>
        <EmbedBlock embed={embed()} live own={OWN} />
      </I18nProvider>,
    );
    expect(frame()).not.toBeNull();
  });
});

// ---- the app: what hides the frame --------------------------------------------------------------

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
const NOW = '2026-01-07T10:00:00.000Z';
const alertOf = (over: object = {}) => ({
  level: 'red' as const,
  since: NOW,
  source: 'api' as const,
  data: true,
  oblast: 10,
  map: 'NNNNNNNNNNRNNNNNNNNNNNNNNNN',
  clearedAt: null,
  siren: false,
  sirenSeconds: 10,
  showMap: false,
  ...over,
});
const stateOf = (over: Partial<PlayerState> = {}): PlayerState => ({
  serverTime: NOW,
  organization: { name: 'Лікарня', subtitle: '', logoUrl: null },
  floor: { number: 1, name: '' },
  look: { theme: 'blue', largeText: false },
  doctors: [
    {
      id: 'd1',
      floorNumber: 1,
      spec: 'Терапевт',
      name: 'Іваненко',
      cabinet: '1',
      hours: ['08:00–14:00', '', '', '', ''],
      note: '',
      isOff: false,
    },
  ],
  languages: [],
  langRotation: { langs: ['uk'], seconds: 15 },
  embed: embed(),
  ...over,
});
const snap = (s: PlayerState, over: Partial<SessionSnapshot> = {}): SessionSnapshot => ({
  phase: 'board',
  code: null,
  state: s,
  offline: false,
  source: 'network',
  offlineSince: null,
  ...over,
});
const mountApp = (s: SessionSnapshot) => {
  vi.setSystemTime(new Date(NOW));
  const f = fakeSession(s);
  render(<App session={f.session} makeAudio={() => null} />);
  return f;
};

describe('in the app', () => {
  it('a live board with the block shows one frame next to the schedule', () => {
    mountApp(snap(stateOf()));
    expect(document.querySelectorAll('iframe')).toHaveLength(1);
    expect(document.querySelector('table.sched')).not.toBeNull();
  });

  it('no block in the state: no frame, no empty box', () => {
    const rest: Partial<PlayerState> = stateOf();
    delete rest.embed;
    mountApp(snap(rest as PlayerState));
    expect(frame()).toBeNull();
    expect(document.querySelector('.bembed')).toBeNull();
  });

  it.each(['yellow', 'red'] as const)(
    'a %s alert removes the frame from the document, the end brings it back',
    (level) => {
      const { push } = mountApp(snap(stateOf()));
      expect(frame()).not.toBeNull();
      push(snap(stateOf({ alert: alertOf({ level }) })));
      expect(document.querySelector('.alert-screen')).not.toBeNull();
      expect(document.querySelector('iframe')).toBeNull();
      expect(document.querySelector('.bembed')).toBeNull();
      // The all-clear screen ("Відбій") shows no frame either.
      push(snap(stateOf({ alert: alertOf({ level: 'none', since: null, clearedAt: NOW }) })));
      expect(document.querySelector('.alert-clear')).not.toBeNull();
      expect(document.querySelector('iframe')).toBeNull();
      // After the all-clear minute the schedule is back and the page loads again (a new element).
      act(() => void vi.advanceTimersByTime(61_000));
      push(snap(stateOf({ alert: alertOf({ level: 'none', since: null, clearedAt: null }) })));
      expect(document.querySelector('.alert-screen, .alert-clear')).toBeNull();
      expect(document.querySelectorAll('iframe')).toHaveLength(1);
    },
  );

  it('a closed access shows no frame', () => {
    mountApp(snap(stateOf({ closed: true })));
    expect(document.querySelector('iframe')).toBeNull();
    expect(document.querySelector('.bembed')).toBeNull();
  });

  it('a state from the cache, or one older than the badge threshold, shows the "no connection" stub', () => {
    const { push } = mountApp(snap(stateOf(), { source: 'cache', offlineSince: 1 }));
    expect(frame()).toBeNull();
    expect(document.querySelector('.bembed-stub')?.textContent).toBe('Немає зв’язку');
    push(snap(stateOf()));
    expect(frame()).not.toBeNull();
    push(snap(stateOf(), { offline: true, offlineSince: 1 }));
    expect(frame()).toBeNull();
  });

  it('a short network blip keeps the loaded page (no reload of the foreign site)', () => {
    const { push } = mountApp(snap(stateOf()));
    const before = frame();
    push(snap(stateOf(), { offline: true }));
    expect(frame()).toBe(before);
  });

  it('a state with an own-host address never gets a frame', () => {
    mountApp(
      snap(
        stateOf({
          embed: embed({
            url: `https://${window.location.hostname}/`,
            allow: [window.location.hostname],
          }),
        }),
      ),
    );
    expect(frame()).toBeNull();
  });
});

describe('round 2: size, scale, policy, stubs, retry', () => {
  it('a stored size outside the range of its place is brought to the bound', () => {
    const { container, rerender } = mount(embed({ placement: 'right', sizePct: 90 }));
    expect((container.querySelector('.bembed') as HTMLElement).style.width).toBe('30%');
    rerender(
      <I18nProvider value={makeI18n('uk')}>
        <EmbedBlock embed={embed({ placement: 'bottom', sizePct: 90 })} live own={OWN} />
      </I18nProvider>,
    );
    expect((container.querySelector('.bembed') as HTMLElement).style.height).toBe('35%');
    rerender(
      <I18nProvider value={makeI18n('uk')}>
        <EmbedBlock embed={embed({ placement: 'bottom', sizePct: 3 })} live own={OWN} />
      </I18nProvider>,
    );
    expect((container.querySelector('.bembed') as HTMLElement).style.height).toBe('20%');
  });
  it('the page is laid out in a scaler (logical 1920 px basis) and the box has a name', () => {
    const { container } = mount(embed());
    const aside = container.querySelector('aside.bembed') as HTMLElement;
    expect(aside.getAttribute('aria-label')).toBe('Вбудована сторінка: news.example.com');
    expect(aside.style.getPropertyValue('--embed-scale')).toBe('1');
    expect(container.querySelector('.bembed-box > .bembed-scaler > iframe')).not.toBeNull();
  });
  it('puts a frame-src policy with exactly the allowlist on the document BEFORE the frame', () => {
    mount(embed({ allow: ['news.example.com', '*.clinic.org.ua'] }));
    const meta = document.head.querySelector('meta[http-equiv="Content-Security-Policy"]');
    expect(meta?.getAttribute('content')).toBe(
      'frame-src https://news.example.com https://*.clinic.org.ua',
    );
    expect(frame()).not.toBeNull();
  });
  it('a second block with the same list adds no second policy', () => {
    mount(embed());
    cleanup();
    mount(embed());
    expect(
      document.head.querySelectorAll('meta[http-equiv="Content-Security-Policy"]'),
    ).toHaveLength(1);
  });
  it('a host the applied policy does not cover reloads the document once instead of a refused frame', () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, hostname: 'localhost', reload });
    mount(embed());
    cleanup();
    mount(embed({ url: 'https://other.example.org/', allow: ['other.example.org'] }));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(frame()).toBeNull();
    vi.unstubAllGlobals();
  });
  it('the check could not reach the site (timeout, 5xx): the page is still shown', () => {
    mount(embed({ probe: { state: 'unreachable', at: '2026-12-18T10:00:00.000Z' } }));
    expect(frame()).not.toBeNull();
  });
  it('an entry that is not a plain host never gets into the policy (no directive injection)', () => {
    mount(
      embed({
        allow: [
          'news.example.com',
          'evil.org; script-src *',
          "'self'",
          '*',
          'https://a.org',
          'a.org b.org',
        ],
      }),
    );
    const meta = document.head.querySelector('meta[http-equiv="Content-Security-Policy"]');
    expect(meta?.getAttribute('content')).toBe('frame-src https://news.example.com');
  });
  it('a NARROWED list reloads the document once, and only once', () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, hostname: 'localhost', reload });
    const view = mount(embed({ allow: ['news.example.com', 'other.example.org'] }));
    expect(reload).not.toHaveBeenCalled();
    const narrowed = (
      <I18nProvider value={makeI18n('uk')}>
        <EmbedBlock embed={embed({ allow: ['news.example.com'] })} live own={OWN} />
      </I18nProvider>
    );
    view.rerender(narrowed);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(frame()).toBeNull();
    view.rerender(narrowed);
    cleanup();
    mount(embed({ allow: ['news.example.com'] }));
    expect(reload).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });
  it('the same list in another order does not reload', () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, hostname: 'localhost', reload });
    mount(embed({ allow: ['news.example.com', '*.clinic.org.ua'] }));
    cleanup();
    mount(embed({ allow: ['*.clinic.org.ua', 'news.example.com'] }));
    expect(reload).not.toHaveBeenCalled();
    expect(frame()).not.toBeNull();
    vi.unstubAllGlobals();
  });
  it('the probe could not tell (401/403/429): the page is still shown', () => {
    mount(embed({ probe: { state: 'inconclusive', at: '2026-12-18T10:00:00.000Z' } }));
    expect(frame()).not.toBeNull();
  });
  it('after the stub a new attempt is made (the site was only down for a while)', () => {
    mount(embed());
    act(() => void vi.advanceTimersByTime(EMBED_LOAD_TIMEOUT_MS + 1));
    expect(frame()).toBeNull();
    act(() => void vi.advanceTimersByTime(EMBED_RETRY_MS));
    expect(frame()).not.toBeNull();
    fireEvent.load(frame()!);
    act(() => void vi.advanceTimersByTime(EMBED_LOAD_TIMEOUT_MS * 3));
    expect(frame()).not.toBeNull();
  });
  it('registrable domains of the server make the real domain, not "the last two labels"', () => {
    // A clinic site on a shared suffix (`*.com.ua`) is not refused because the board is on `display.com.ua`.
    mount(
      embed({
        url: 'https://clinic.com.ua/',
        allow: ['clinic.com.ua'],
        ownDomains: ['itbells.com.ua'],
      }),
    );
    expect(frame()).not.toBeNull();
    cleanup();
    mount(
      embed({
        url: 'https://news.itbells.com.ua/',
        allow: ['news.itbells.com.ua'],
        ownDomains: ['itbells.com.ua'],
      }),
    );
    expect(frame()).toBeNull();
  });
});
