// The page inside the frame on a clinic's site (ADR 0040). Plain DOM, `textContent` only (names come
// from the clinic's database), no React and no zod. It sends one kind of message (its height) and
// listens to none.
import type { WidgetData } from '@medtablo/shared';
import { HEX_COLOR_RE, textOn } from '@medtablo/shared/src/appearance/contrast.js';
import {
  WIDGET_HEIGHT_MESSAGE,
  WIDGET_KEY_RE,
} from '@medtablo/shared/src/schemas/widget-message.js';
// Named imports: only these three texts of the board catalogue end up in the widget bundle.
import {
  widgetFailed as enFailed,
  widgetTitle as enTitle,
  widgetUnavailable as enUnavailable,
} from '@medtablo/shared/locales/en/board.json';
import {
  widgetFailed as ukFailed,
  widgetTitle as ukTitle,
  widgetUnavailable as ukUnavailable,
} from '@medtablo/shared/locales/uk/board.json';

const THEMES = ['light', 'dark', 'contrast'];
const DAYS = ['day1', 'day2', 'day3', 'day4', 'day5'] as const;
const THROTTLE_MS = 250;

type Doctor = WidgetData['floors'][number]['doctors'][number];
type Strings = WidgetData['strings'];

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  text = '',
  attrs: Record<string, string> = {},
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  node.textContent = text;
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  return node;
}

/** Roles are explicit: on a narrow frame CSS turns the rows into cards, which would drop them. */
function table(doc: Document, doctors: Doctor[], s: Strings, label: string): HTMLTableElement {
  const t = el(doc, 'table', '', { role: 'table', 'aria-label': label });
  const head = t.appendChild(el(doc, 'thead', '', { role: 'rowgroup' }));
  const headRow = head.appendChild(el(doc, 'tr', '', { role: 'row' }));
  const columns = [s.doctor, s.cab, ...DAYS.map((d) => s[d])];
  for (const c of columns) {
    headRow.appendChild(el(doc, 'th', c ?? '', { role: 'columnheader', scope: 'col' }));
  }
  const body = t.appendChild(el(doc, 'tbody', '', { role: 'rowgroup' }));
  for (const d of doctors) {
    const row = body.appendChild(el(doc, 'tr', '', { role: 'row' }));
    if (d.off) row.className = 'off';
    const who = row.appendChild(el(doc, 'th', '', { role: 'rowheader', scope: 'row' }));
    who.append(
      el(doc, 'span', d.name, { class: 'name' }),
      el(doc, 'span', d.spec, { class: 'spec' }),
    );
    row.appendChild(el(doc, 'td', d.cabinet, { role: 'cell', 'data-label': s.cab ?? '' }));
    if (d.off) {
      row.appendChild(el(doc, 'td', s.none ?? '', { role: 'cell', colspan: '5', class: 'none' }));
      continue;
    }
    DAYS.forEach((day, i) => {
      row.appendChild(
        el(doc, 'td', d.hours[i] || '—', {
          role: 'cell',
          class: 'hours',
          'data-label': s[day] ?? '',
        }),
      );
    });
  }
  return t;
}

/** Case, apostrophe variants and extra spaces do not matter to the search. */
const fold = (text: string) => text.toLocaleLowerCase('uk').replace(/[’ʼ‘`]/g, "'");

interface Section {
  node: HTMLElement;
  rows: { node: HTMLTableRowElement; text: string }[];
}

/**
 * The search field over the data already received: no request, no form (the sandbox has no
 * allow-forms). It only hides rows, so the field keeps its focus and the frame follows the height.
 */
function search(doc: Document, sections: Section[], s: Strings): HTMLElement[] {
  const label = el(doc, 'label', s.widgetSearch ?? '', { class: 'search' });
  const input = label.appendChild(
    el(doc, 'input', '', { type: 'search', autocomplete: 'off', spellcheck: 'false' }),
  );
  // Present from the start: a screen reader announces changes of a live region, not its arrival.
  const nothing = el(doc, 'p', '', { class: 'note empty', role: 'status' });
  input.addEventListener('input', () => {
    const words = fold(input.value).split(/\s+/).filter(Boolean);
    let found = 0;
    for (const section of sections) {
      let shown = 0;
      for (const row of section.rows) {
        row.node.hidden = !words.every((w) => row.text.includes(w));
        if (!row.node.hidden) shown++;
      }
      section.node.hidden = shown === 0;
      found += shown;
    }
    nothing.textContent = found === 0 ? (s.widgetNotFound ?? '') : '';
  });
  return [label, nothing];
}

/** The title bar in the brand colour of the clinic, set through the CSSOM (the CSP allows that). */
function title(doc: Document, data: WidgetData): HTMLElement {
  const h1 = el(doc, 'h1', data.organization);
  const colour = data.brandColor;
  if (colour && HEX_COLOR_RE.test(colour)) {
    h1.className = 'brand';
    h1.style.setProperty('background-color', colour);
    h1.style.setProperty('color', textOn(colour));
  }
  return h1;
}

export function renderSchedule(root: HTMLElement, data: WidgetData): void {
  const doc = root.ownerDocument;
  const s = data.strings;
  const nodes: Node[] = [title(doc, data)];
  if (data.stale) nodes.push(el(doc, 'p', s.widgetStale ?? '', { class: 'stale', role: 'status' }));
  const sections: Section[] = [];
  for (const floor of data.floors) {
    const heading =
      floor.number === null
        ? (s.widgetTitle ?? '')
        : [(s.floorTitle ?? '{n}').replace('{n}', String(floor.number)), floor.name]
            .filter(Boolean)
            .join(' · ');
    const node = el(doc, 'section');
    const list = table(doc, floor.doctors, s, heading);
    node.append(el(doc, 'h2', heading), list);
    const rows = [...list.tBodies[0]!.rows].map((row, i) => ({
      node: row,
      text: fold(`${floor.doctors[i]!.name} ${floor.doctors[i]!.spec}`),
    }));
    sections.push({ node, rows });
  }
  if (sections.length > 0) nodes.push(...search(doc, sections, s));
  nodes.push(...sections.map((x) => x.node));
  if (data.floors.length === 0) nodes.push(el(doc, 'p', s.empty ?? '', { class: 'note' }));
  if (data.updated) {
    const date = data.updated.split('-').reverse().join('.');
    nodes.push(el(doc, 'p', `${s.widgetUpdated ?? ''}: ${date}`, { class: 'note' }));
  }
  root.replaceChildren(...nodes);
}

/** The height of the content to the parent, at most four times a second. */
function reportHeight(win: Window, key: string): void {
  if (win.parent === win) return;
  const node = win.document.documentElement;
  let timer: ReturnType<Window['setTimeout']> | null = null;
  let last = 0;
  const send = () => {
    timer = null;
    const height = Math.ceil(node.getBoundingClientRect().height);
    if (height === last) return;
    last = height;
    // The parent's origin is unknown (no referrer): the message holds a number and a public key.
    win.parent.postMessage({ type: WIDGET_HEIGHT_MESSAGE, v: 1, key, height }, '*');
  };
  last = -1;
  send();
  const Observer = (win as Window & typeof globalThis).ResizeObserver;
  if (!Observer) return;
  new Observer(() => {
    timer ??= win.setTimeout(send, THROTTLE_MS);
  }).observe(node);
}

export async function startWidgetPage(
  win: Window,
  root: HTMLElement,
  fetcher: typeof fetch = win.fetch.bind(win),
): Promise<void> {
  const params = new URLSearchParams(win.location.search);
  const theme = params.get('theme') ?? '';
  const doc = win.document;
  doc.documentElement.dataset.theme = THEMES.includes(theme) ? theme : 'light';
  const en = params.get('lang') === 'en';
  // Replaced by the language of the data; the texts without data are in this one.
  doc.documentElement.lang = en ? 'en' : 'uk';
  const own = en
    ? { title: enTitle, unavailable: enUnavailable, failed: enFailed }
    : { title: ukTitle, unavailable: ukUnavailable, failed: ukFailed };
  const key = win.location.pathname.split('/')[2] ?? '';
  const say = (text: string) => {
    root.replaceChildren(el(doc, 'p', text, { class: 'note', role: 'status' }));
  };

  if (!WIDGET_KEY_RE.test(key)) return say(own.unavailable);
  const query = new URLSearchParams({
    zone: params.get('zone') ?? 'all',
    lang: params.get('lang') ?? 'uk',
  });
  try {
    const res = await fetcher(`/api/widget/${key}/schedule?${query.toString()}`, {
      credentials: 'omit',
    });
    if (res.status === 404) say(own.unavailable);
    else if (!res.ok) say(own.failed);
    else {
      const data = (await res.json()) as WidgetData;
      doc.documentElement.lang = data.lang;
      doc.title = data.strings.widgetTitle ?? own.title;
      renderSchedule(root, data);
    }
  } catch {
    say(own.failed);
  }
  reportHeight(win, key);
}
