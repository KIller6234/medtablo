import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readSheet } from 'read-excel-file/universal';
import { describe, expect, it } from 'vitest';
import { translit } from '../packages/shared/src/translit.js';

const dir = join(process.cwd(), 'scripts/translate-bench/corpus');
const load = <T>(name: string): T => JSON.parse(readFileSync(join(dir, name), 'utf8')) as T;

interface Phrase {
  id: string;
  domain: string;
  text: string;
  maxChars: number;
  refKey: boolean;
  medicalInstruction: boolean;
  where: string;
  quotedName: boolean;
  expectedTranslit?: string[];
  notes: string;
}
interface Term {
  id: string;
  domain: string;
  uk: string;
  en: string;
  pl: string;
  de: string;
  status: string;
}
interface Work extends Omit<Term, 'domain'> {
  enTranslit: string;
}
interface City extends Omit<Term, 'domain'> {
  kind: string;
  enRule: string;
}
interface Adversarial {
  id: string;
  text: string;
  maxChars: number;
  notes: string;
}

const phrases = load<Phrase[]>('phrases.uk.json');
const glossary = load<Term[]>('glossary.uk.json');
const STATUSES = ['verified', 'draft', 'medical-unconfirmed', 'disputed'];

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[\p{P}\p{S}\s]+/gu, ' ')
    .trim();
const terms = [...new Set(glossary.map((g) => g.uk.toLowerCase()))].sort(
  (a, b) => b.length - a.length,
);

describe('translate-bench corpus: phrases', () => {
  it('has 150 phrases with unique ids and the required fields', () => {
    expect(phrases).toHaveLength(150);
    expect(new Set(phrases.map((p) => p.id)).size).toBe(150);
    for (const p of phrases) {
      expect(p.text.trim().length, p.id).toBeGreaterThan(0);
      expect(typeof p.refKey).toBe('boolean');
      expect(typeof p.medicalInstruction).toBe('boolean');
      expect(typeof p.quotedName).toBe('boolean');
      expect(p.where.length, p.id).toBeGreaterThan(5);
      expect(p.notes.length, p.id).toBeGreaterThan(0);
    }
  });

  it('keeps every text within its maxChars', () => {
    for (const p of phrases) expect(p.maxChars, p.id).toBeGreaterThanOrEqual([...p.text].length);
  });

  it('covers all domains and marks exactly 60 reference phrases', () => {
    const domains = ['clinic', 'education', 'sport', 'culture', 'transport', 'ui'];
    for (const d of domains) {
      const inDomain = phrases.filter((p) => p.domain === d);
      expect(inDomain.length, d).toBeGreaterThanOrEqual(8);
      expect(
        inDomain.some((p) => p.refKey),
        d,
      ).toBe(true);
    }
    expect(phrases.every((p) => domains.includes(p.domain))).toBe(true);
    expect(phrases.filter((p) => p.refKey)).toHaveLength(60);
  });

  it('marks medical instructions only in the clinic domain', () => {
    const med = phrases.filter((p) => p.medicalInstruction);
    expect(med.length).toBeGreaterThanOrEqual(5);
    expect(med.every((p) => p.domain === 'clinic')).toBe(true);
    expect(med.filter((p) => p.refKey).length).toBeLessThanOrEqual(1);
  });

  it('contains no personal names (initials pattern), e-mails or URLs', () => {
    const initials = /\p{Lu}\p{Ll}+\s+\p{Lu}\.\s?\p{Lu}\./u;
    const surnameFirst = /\p{Lu}\.\s?\p{Lu}\.\s?\p{Lu}\p{Ll}+/u;
    for (const p of phrases) {
      expect(initials.test(p.text), p.id).toBe(false);
      expect(surnameFirst.test(p.text), p.id).toBe(false);
      expect(/@|https?:\/\//.test(p.text), p.id).toBe(false);
    }
  });

  it('never contains alert or shelter texts (they are never machine-translated)', () => {
    const forbidden = /тривог|укрит|відбій|air raid|shelter|all clear/i;
    for (const p of phrases) {
      expect(forbidden.test(p.text), p.id).toBe(false);
      expect(forbidden.test(p.where), p.id).toBe(false);
    }
  });

  it('does not repeat a glossary term as a whole phrase or as a list of terms only', () => {
    for (const p of phrases) {
      expect(terms.includes(norm(p.text)), `${p.id} equals a glossary term`).toBe(false);
      let rest = p.text.toLowerCase();
      for (const t of terms) {
        rest = rest.replace(
          new RegExp(`(?<![\\p{L}\\p{N}])${esc(t)}(?![\\p{L}\\p{N}])`, 'gu'),
          ' ',
        );
      }
      expect(norm(rest).length, `${p.id} consists only of glossary terms`).toBeGreaterThan(0);
    }
  });

  it('flags quoted names and expects KMU No. 55 transliteration', () => {
    for (const p of phrases) {
      const quoted = [...p.text.matchAll(/«([^»]+)»/g)].map((m) => m[1] as string);
      expect(p.quotedName, p.id).toBe(quoted.length > 0);
      if (quoted.length > 0)
        expect(p.expectedTranslit, p.id).toEqual(quoted.map((q) => translit(q)));
    }
    expect(phrases.filter((p) => p.quotedName).length).toBeGreaterThanOrEqual(5);
    const lisova = phrases.find((p) => p.text.includes('Лісова пісня'));
    expect(lisova?.expectedTranslit).toEqual(['Lisova pisnia']);
    const kalyna = phrases.find((p) => p.text.includes('Калина'));
    expect(kalyna?.expectedTranslit).toEqual(['Kalyna']);
  });
});

describe('translate-bench corpus: references', () => {
  const ids = phrases
    .filter((p) => p.refKey)
    .map((p) => p.id)
    .sort();

  it('en draft and template cover exactly the refKey ids; draft is marked', () => {
    const draft = load<{ _meta: { draft: boolean }; translations: Record<string, string> }>(
      'reference.en.draft.json',
    );
    expect(draft._meta.draft).toBe(true);
    expect(Object.keys(draft.translations).sort()).toEqual(ids);
    expect(Object.values(draft.translations).every((v) => v.length > 0)).toBe(true);
    const tpl = load<{ translations: Record<string, string> }>('reference.template.json');
    expect(Object.keys(tpl.translations).sort()).toEqual(ids);
  });

  it('keeps placeholders and quoted transliteration in the en draft', () => {
    const draft = load<{ translations: Record<string, string> }>('reference.en.draft.json');
    const ph = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join(',');
    for (const p of phrases.filter((x) => x.refKey)) {
      const en = draft.translations[p.id] ?? '';
      expect(ph(en), p.id).toBe(ph(p.text));
      for (const tr of p.expectedTranslit ?? []) expect(en, p.id).toContain(`«${tr}»`);
    }
  });
});

describe('translate-bench corpus: glossary, works, cities', () => {
  it('has a glossary of at least 190 pairs, empty pl/de and a valid status on each', () => {
    expect(glossary.length).toBeGreaterThanOrEqual(190);
    expect(new Set(glossary.map((g) => `${g.domain}|${g.uk}`)).size).toBe(glossary.length);
    expect(new Set(glossary.map((g) => g.id)).size).toBe(glossary.length);
    for (const g of glossary) {
      expect(g.uk.length).toBeGreaterThan(0);
      expect(g.en.length).toBeGreaterThan(0);
      expect(g.pl).toBe('');
      expect(g.de).toBe('');
      expect(STATUSES, g.id).toContain(g.status);
    }
  });

  it('carries the status of the checked workbook: 157 verified, 66 medical not confirmed, no draft', () => {
    const count = (s: string) => glossary.filter((g) => g.status === s).length;
    expect(count('verified')).toBe(157);
    expect(count('medical-unconfirmed')).toBe(66);
    expect(count('draft') + count('disputed')).toBe(0);
  });

  it('has up to 30 works with statuses', () => {
    const works = load<Work[]>('works.uk.json');
    expect(works.length).toBeGreaterThan(0);
    expect(works.length).toBeLessThanOrEqual(30);
    expect(new Set(works.map((w) => w.id)).size).toBe(works.length);
    for (const w of works) {
      expect(STATUSES, w.id).toContain(w.status);
      expect(w.status, w.id).toBe(w.uk === 'Лісова мавка' ? 'disputed' : 'verified');
      expect(w.enTranslit, w.id).toBe(translit(w.uk));
      expect(w.pl).toBe('');
      expect(w.de).toBe('');
    }
    expect(works.find((w) => w.uk === 'Лебедине озеро')?.en).toBe('Swan Lake');
  });

  it('has Ukrainian cities by KMU No. 55 and foreign cities by established forms', () => {
    const cities = load<City[]>('cities.uk.json');
    expect(new Set(cities.map((c) => c.id)).size).toBe(cities.length);
    const by = (uk: string) => cities.find((c) => c.uk === uk);
    expect(by('Київ')?.en).toBe('Kyiv');
    expect(by('Львів')?.en).toBe('Lviv');
    expect(by('Одеса')?.en).toBe('Odesa');
    expect(by('Варшава')).toMatchObject({ en: 'Warsaw', pl: 'Warszawa', de: 'Warschau' });
    expect(by('Відень')).toMatchObject({ en: 'Vienna', pl: 'Wiedeń', de: 'Wien' });
    expect(by('Прага')).toMatchObject({ en: 'Prague', pl: 'Praga', de: 'Prag' });
    for (const c of cities) {
      expect(STATUSES, c.id).toContain(c.status);
      expect(['ukrainian', 'foreign']).toContain(c.kind);
      if (c.kind === 'ukrainian') {
        expect(c.enRule).toBe('kmu55');
        expect(c.en, c.id).toBe(translit(c.uk));
      } else {
        expect(c.enRule).toBe('established-exonym');
      }
    }
  });
});

describe('translate-bench corpus: adversarial', () => {
  it('has 20 adversarial cases with unique ids', () => {
    const adv = load<Adversarial[]>('adversarial.uk.json');
    expect(adv).toHaveLength(20);
    expect(new Set(adv.map((a) => a.id)).size).toBe(20);
    expect(adv.some((a) => a.text === '')).toBe(true);
    expect(adv.some((a) => a.text.length > 1000)).toBe(true);
  });
});

describe('translate-bench corpus: translator files', () => {
  const ids = phrases.filter((p) => p.refKey).map((p) => p.id);
  const tdir = join(dir, 'translator');

  const parseCsv = (name: string): string[][] => {
    const raw = readFileSync(join(tdir, name));
    expect([...raw.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = raw.toString('utf8').slice(1);
    const rows: string[][] = [];
    let row: string[] = [];
    let cell = '';
    let q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i] as string;
      if (q) {
        if (c === '"' && text[i + 1] === '"') {
          cell += '"';
          i++;
        } else if (c === '"') q = false;
        else cell += c;
      } else if (c === '"') q = true;
      else if (c === ';') {
        row.push(cell);
        cell = '';
      } else if (c === '\r') {
        // CRLF handled at the line feed
      } else if (c === '\n') {
        row.push(cell);
        rows.push(row);
        row = [];
        cell = '';
      } else cell += c;
    }
    return rows;
  };

  it('reference-request.csv has exactly the 60 refKey phrases with empty pl/de columns', () => {
    const rows = parseCsv('reference-request.csv');
    const head = rows[0] as string[];
    expect(head).toEqual([
      'id',
      'domain',
      'Українська фраза',
      'Де показується',
      'maxChars',
      'Переклад pl',
      'Переклад de',
      'Переклад en',
      'en чернетка (перевірити)',
      'Примітка',
    ]);
    const body = rows.slice(1);
    expect(body.map((r) => r[0])).toEqual(ids);
    for (const r of body) {
      expect(r).toHaveLength(head.length);
      const p = phrases.find((x) => x.id === r[0]);
      expect(r[2]).toBe(p?.text);
      expect((r[3] as string).length).toBeGreaterThan(5);
      expect([r[5], r[6], r[7]]).toEqual(['', '', '']);
    }
  });

  it('reference-request.xlsx matches the csv', async () => {
    const matrix = await readSheet(
      new Uint8Array(readFileSync(join(tdir, 'reference-request.xlsx'))).buffer,
    );
    expect(matrix).toHaveLength(61);
    expect(matrix.slice(1).map((r) => r[0])).toEqual(ids);
    expect(matrix[0]?.[2]).toBe('Українська фраза');
  });

  it('glossary and cities request files list every row with empty translation columns', () => {
    const g = parseCsv('glossary-request.csv');
    expect(g).toHaveLength(glossary.length + 1);
    for (const r of g.slice(1)) expect([r[4], r[5]]).toEqual(['', '']);
    const c = parseCsv('cities-request.csv');
    expect(c).toHaveLength(load<City[]>('cities.uk.json').length + 1);
    for (const r of c.slice(1)) expect([r[6], r[7]]).toEqual(['', '']);
  });
});
