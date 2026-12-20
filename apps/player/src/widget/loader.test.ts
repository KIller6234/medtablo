// @vitest-environment jsdom
// ADR 0040 section 3: what the loader inserts into the clinic's page and which messages it obeys.
import { afterEach, describe, expect, it } from 'vitest';
import { mountWidget } from './loader-core.js';

const KEY = `wk_${'k'.repeat(22)}`;
const ORIGIN = 'https://display.example-clinic.com';

function scriptTag(data: Record<string, string> = {}, parent: HTMLElement = document.body) {
  const s = document.createElement('script');
  s.type = 'text/plain'; // never executed by jsdom
  s.src = `${ORIGIN}/widget.js`;
  Object.assign(s.dataset, { key: KEY, ...data });
  parent.appendChild(s);
  return s;
}
const message = (data: unknown, origin: string, source: MessageEventSource | null) =>
  window.dispatchEvent(new MessageEvent('message', { data, origin, source }));
const height = (h: unknown, key = KEY) => ({
  type: 'medtablo-widget:height',
  v: 1,
  key,
  height: h,
});

afterEach(() => {
  document.body.innerHTML = '';
  document.head.innerHTML = '';
});

describe('mountWidget', () => {
  it('inserts a sandboxed frame of our origin right after its script', () => {
    const script = scriptTag({ zone: '2', lang: 'en', theme: 'dark' });
    const frame = mountWidget(script, window)!;
    expect(script.nextElementSibling).toBe(frame);
    expect(frame.getAttribute('src')).toBe(`${ORIGIN}/widget/${KEY}?zone=2&lang=en&theme=dark`);
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin');
    expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(frame.getAttribute('loading')).toBe('lazy');
    expect(frame.title).toBe('Doctors’ schedule');
    expect(frame.style.width).toBe('100%');
    expect(frame.style.height).toBe('600px');
  });

  it('defaults the attributes; a script in <head> puts the frame into the body', () => {
    const frame = mountWidget(scriptTag({}, document.head), window)!;
    expect(frame.parentElement).toBe(document.body);
    expect(frame.getAttribute('src')).toContain('?zone=all&lang=uk&theme=light');
  });

  it('does nothing without a well-formed key', () => {
    for (const key of ['', 'wk_1', `${KEY}/../x`]) {
      expect(mountWidget(scriptTag({ key }), window)).toBeNull();
    }
    expect(document.querySelector('iframe')).toBeNull();
  });

  it('takes a height only from its own frame, its own origin and its key, clamped', () => {
    const frame = mountWidget(scriptTag(), window)!;
    const own = frame.contentWindow;
    const other = document.body.appendChild(document.createElement('iframe')).contentWindow;
    const at = () => frame.style.height;

    message(height(900), 'https://evil.example', own);
    message(height(900), ORIGIN, other);
    message(height(900), ORIGIN, window);
    message(height(900, `wk_${'x'.repeat(22)}`), ORIGIN, own);
    message(height(900.5), ORIGIN, own);
    message(height('900'), ORIGIN, own);
    message('900', ORIGIN, own);
    expect(at()).toBe('600px');

    message(height(900), ORIGIN, own);
    expect(at()).toBe('900px');
    message(height(1), ORIGIN, own);
    expect(at()).toBe('120px');
    message(height(1e9), ORIGIN, own);
    expect(at()).toBe('20000px');
  });
});
