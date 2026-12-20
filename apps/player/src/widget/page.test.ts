// @vitest-environment jsdom
// The widget page: draws the data as text only, tells the parent its height, listens to nothing.
import type { WidgetData } from '@medtablo/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startWidgetPage } from './page-core.js';

const KEY = `wk_${'k'.repeat(22)}`;
const DATA: WidgetData = {
  organization: '<img src=x onerror=alert(1)>',
  lang: 'uk',
  updated: '2026-12-19',
  stale: false,
  floors: [
    {
      number: 1,
      name: 'Дитяче відділення',
      doctors: [
        {
          spec: 'Терапевт',
          name: 'Щербина Юлія',
          cabinet: '12',
          hours: ['08:00–14:00', '', '', '', ''],
          off: false,
        },
        { spec: 'Хірург', name: 'Згурський', cabinet: '', hours: ['', '', '', '', ''], off: true },
      ],
    },
  ],
  strings: {
    doctor: 'Лікар',
    cab: 'Каб.',
    floorTitle: '{n} поверх',
    day1: 'Пн',
    day2: 'Вт',
    day3: 'Ср',
    day4: 'Чт',
    day5: 'Пт',
    none: 'Прийому немає',
    empty: 'Розклад поки порожній',
    widgetTitle: 'Розклад лікарів',
    widgetUpdated: 'Оновлено',
    widgetStale: 'Дані можуть бути неактуальні',
    widgetSearch: 'Пошук за прізвищем або спеціальністю',
    widgetNotFound: 'Нічого не знайдено',
  },
};

const respond = (status: number, body: unknown) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status }));

async function open(fetcher: typeof fetch, search = '?zone=all&lang=uk&theme=dark') {
  window.history.replaceState(null, '', `/widget/${KEY}${search}`);
  const root = document.body.appendChild(document.createElement('main'));
  await startWidgetPage(window, root, fetcher);
  return root;
}

afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('widget page', () => {
  it('asks for its key and draws every doctor as plain text', async () => {
    const fetcher = respond(200, DATA);
    const root = await open(fetcher);
    expect(fetcher).toHaveBeenCalledWith(
      `/api/widget/${KEY}/schedule?zone=all&lang=uk`,
      expect.objectContaining({ credentials: 'omit' }),
    );
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(root.querySelector('img')).toBeNull();
    expect(root.querySelector('h1')!.textContent).toBe(DATA.organization);
    expect(root.querySelector('h2')!.textContent).toBe('1 поверх · Дитяче відділення');
    expect(root.textContent).toContain('Щербина Юлія');
    expect(root.textContent).toContain('08:00–14:00');
    expect(root.textContent).toContain('Прийому немає');
    expect(root.textContent).toContain('Оновлено: 19.12.2026');
    expect(root.textContent).not.toContain('неактуальні');
  });

  it('warns when stale, says so when empty or unavailable', async () => {
    const stale = await open(respond(200, { ...DATA, stale: true, floors: [] }));
    expect(stale.textContent).toContain('Дані можуть бути неактуальні');
    expect(stale.textContent).toContain('Розклад поки порожній');
    document.body.innerHTML = '';
    expect((await open(respond(404, {}))).textContent).toBe('Віджет недоступний');
    document.body.innerHTML = '';
    expect((await open(respond(429, {}), '?lang=en')).textContent).toContain('Could not load');
  });

  it('reports an integer height and never listens to messages', async () => {
    const listen = vi.spyOn(window, 'addEventListener');
    const post = vi.fn();
    vi.spyOn(window, 'parent', 'get').mockReturnValue({ postMessage: post } as never);
    await open(respond(200, DATA));
    await vi.waitFor(() => expect(post).toHaveBeenCalled());
    const [message, target] = post.mock.calls[0]!;
    expect(message).toMatchObject({ type: 'medtablo-widget:height', v: 1, key: KEY });
    expect(Number.isInteger(message.height)).toBe(true);
    expect(target).toBe('*');
    expect(listen.mock.calls.map((c) => c[0])).not.toContain('message');
  });
});

describe('language and layout hooks', () => {
  it('marks an English page as English even without data', async () => {
    await open(respond(404, {}), '?lang=en');
    expect(document.documentElement.lang).toBe('en');
  });

  it('marks the hour cells, which must not break', async () => {
    const root = await open(respond(200, DATA));
    expect([...root.querySelectorAll('td.hours')].map((c) => c.textContent)).toEqual([
      '08:00–14:00',
      '—',
      '—',
      '—',
      '—',
    ]);
  });
});

describe('search', () => {
  const two: WidgetData = {
    ...DATA,
    floors: [
      DATA.floors[0]!,
      {
        number: 2,
        name: '',
        doctors: [
          {
            spec: 'Кардіолог',
            name: 'Мар’яненко Ірина',
            cabinet: '21',
            hours: ['08:00–14:00', '', '', '', ''],
            off: false,
          },
        ],
      },
    ],
  };
  const type = (root: HTMLElement, text: string) => {
    const input = root.querySelector<HTMLInputElement>('input[type="search"]')!;
    input.value = text;
    input.dispatchEvent(new Event('input'));
    return input;
  };
  const shownNames = (root: HTMLElement) =>
    [...root.querySelectorAll('tbody tr')]
      .filter((r) => !r.closest('[hidden]'))
      .map((r) => r.querySelector('.name')!.textContent);

  it('is a labelled field outside any form', async () => {
    const root = await open(respond(200, two));
    const input = root.querySelector<HTMLInputElement>('input[type="search"]')!;
    expect(input.labels![0]!.textContent).toBe('Пошук за прізвищем або спеціальністю');
    expect(input.closest('form')).toBeNull();
    expect(root.querySelector('form')).toBeNull();
  });

  it('filters by surname and speciality without a request and hides empty floors', async () => {
    const fetcher = respond(200, two);
    const root = await open(fetcher);
    const input = type(root, '  щерб ');
    expect(shownNames(root)).toEqual(['Щербина Юлія']);
    expect([...root.querySelectorAll('section')].map((s) => s.hidden)).toEqual([false, true]);
    type(root, 'КАРДІО');
    expect(shownNames(root)).toEqual(['Мар’яненко Ірина']);
    type(root, "мар'ян ірина");
    expect(shownNames(root)).toEqual(['Мар’яненко Ірина']);
    type(root, '');
    expect(shownNames(root)).toHaveLength(3);
    expect(root.querySelector('input')).toBe(input);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('says so when nothing matches', async () => {
    const root = await open(respond(200, two));
    const none = root.querySelector('.empty')!;
    expect(none.getAttribute('role')).toBe('status');
    expect(none.textContent).toBe('');
    type(root, 'стоматолог');
    expect(shownNames(root)).toEqual([]);
    expect(none.textContent).toBe('Нічого не знайдено');
    type(root, 'хірург');
    expect(none.textContent).toBe('');
  });

  it('is not offered for an empty schedule', async () => {
    const root = await open(respond(200, { ...DATA, floors: [] }));
    expect(root.querySelector('input')).toBeNull();
  });
});

describe('brand colour', () => {
  it('paints the title bar through the CSSOM with readable text', async () => {
    for (const [brandColor, text] of [
      ['#ffd400', 'rgb(0, 0, 0)'],
      ['#7a0019', 'rgb(255, 255, 255)'],
    ] as const) {
      const root = await open(respond(200, { ...DATA, brandColor }));
      const title = root.querySelector('h1')!;
      expect(title.style.color).toBe(text);
      expect(title.style.backgroundColor).not.toBe('');
      expect(title.className).toBe('brand');
      document.body.innerHTML = '';
    }
  });

  it('keeps the theme title without a colour or with a broken one', async () => {
    for (const brandColor of [undefined, 'red', '#fff;x']) {
      const root = await open(respond(200, { ...DATA, brandColor }));
      expect(root.querySelector('h1')!.getAttribute('style')).toBeNull();
      document.body.innerHTML = '';
    }
  });
});
