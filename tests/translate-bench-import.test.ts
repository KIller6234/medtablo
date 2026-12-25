import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  FLOOR_WORD,
  buildMessages,
  cityForm,
  effectiveStatus,
  glossaryHits,
  setStatus,
  systemPrompt,
  workingGlossary,
  workingWorks,
} from '../scripts/translate-bench/lib.mjs';
import { loadCorpus } from '../scripts/translate-bench/run.mjs';

// Data imported from the human-checked workbook (owner rules of 2026-12-25).
const dir = join(process.cwd(), 'scripts/translate-bench/corpus');
const load = <T>(name: string): T => JSON.parse(readFileSync(join(dir, name), 'utf8')) as T;

type Term = {
  id: string;
  domain: string;
  uk: string;
  en: string;
  pl: string;
  de: string;
  status: string;
  corrected?: boolean;
};
type City = {
  uk: string;
  en: string;
  pl: string;
  de: string;
  status: string;
  plForms: Record<string, string>;
};
type Work = {
  uk: string;
  en: string;
  status: string;
  enabled?: boolean;
  author?: string;
  corrected?: boolean;
};
type Phrase = {
  id: string;
  text: string;
  refKey: boolean;
  medicalInstruction: boolean;
};
type Reference = {
  _meta: { lang: string; interim?: boolean; note: string };
  statuses: Record<string, string>;
  translations: Record<string, string>;
};

const glossary = load<Term[]>('glossary.uk.json');
const cities = load<City[]>('cities.uk.json');
const works = load<Work[]>('works.uk.json');
const phrases = load<Phrase[]>('phrases.uk.json');
const refKeys = phrases.filter((p) => p.refKey);
const interim = {
  pl: load<Reference>('reference.pl.interim.json'),
  de: load<Reference>('reference.de.interim.json'),
};
const enDraft = load<Reference>('reference.en.draft.json');
const allRefs: [string, Reference][] = [
  ['en draft', enDraft],
  ['pl interim', interim.pl],
  ['de interim', interim.de],
];

const placeholders = (s: string) => (s.match(/\{[^}]*\}/g) ?? []).sort().join(',');
// "Lower ground floor" (цокольний поверх) is a different place from the numbered ground floor
const FORBIDDEN = /(?<!lower )ground floor|piętro|\bStock(werk)?\b/i;

describe('import: glossary (key = word + domain)', () => {
  it('keeps 223 rows, ids and (uk, domain) pairs unique', () => {
    expect(glossary).toHaveLength(223);
    expect(new Set(glossary.map((g) => g.id)).size).toBe(223);
    expect(new Set(glossary.map((g) => `${g.uk}|${g.domain}`)).size).toBe(223);
  });

  it('merges by pair: a word in several industries keeps one row per industry', () => {
    const kasa = glossary.filter((g) => g.uk === 'Каса');
    expect(Object.fromEntries(kasa.map((g) => [g.domain, g.en]))).toEqual({
      clinic: 'Cash desk',
      culture: 'Box office',
      transport: 'Ticket office',
    });
    expect(
      glossary
        .filter((g) => g.uk === 'Консультація')
        .map((g) => g.domain)
        .sort(),
    ).toEqual(['clinic', 'education']);
    expect(
      glossary
        .filter((g) => g.uk === 'Лекція')
        .map((g) => g.domain)
        .sort(),
    ).toEqual(['culture', 'education']);
  });

  it('takes the correction when filled (34 rows) and the main column of the new file otherwise', () => {
    expect(glossary.filter((g) => g.corrected)).toHaveLength(34);
    const en = (uk: string, domain: string) =>
      glossary.find((g) => g.uk === uk && g.domain === domain)?.en;
    expect(en('Реєстратура', 'clinic')).toBe('Reception');
    expect(en('Анестезіолог', 'clinic')).toBe('Anaesthetist');
    expect(en('Вистава', 'culture')).toBe('Performance');
    expect(en('Кардіолог', 'clinic')).toBe('Cardiologist');
    expect(en('Рейс', 'transport')).toBe('Service');
  });

  it('does not touch pl and de of the glossary (the workbook has no such columns)', () => {
    for (const g of glossary) expect([g.pl, g.de], g.id).toEqual(['', '']);
  });
});

describe('import: statuses and medical items', () => {
  it('66 terms stay medical-unconfirmed and are not in the working glossary or the prompt', () => {
    const med = glossary.filter((g) => g.status === 'medical-unconfirmed');
    expect(med).toHaveLength(66);
    const working = workingGlossary(glossary, 'draft');
    expect(working).toHaveLength(157);
    for (const m of med) expect(working.includes(m), m.uk).toBe(false);
    const cardio = glossary.find((g) => g.uk === 'Кардіолог');
    expect(cardio?.status).toBe('medical-unconfirmed');
    expect(glossaryHits('Кардіолог', working, 'en')).toEqual([]);
    expect(glossaryHits('Кардіолог', workingGlossary(glossary, 'verified'), 'en')).toEqual([]);
    const corpus = loadCorpus();
    expect(
      corpus.glossary.filter((g) => g.status === 'medical-unconfirmed').length,
    ).toBeGreaterThan(0);
    const msgs = buildMessages({
      text: 'Кардіолог',
      to: 'en',
      hits: glossaryHits('Кардіолог', workingGlossary(corpus.glossary, 'draft'), 'en'),
    });
    expect(msgs[1]?.content).not.toContain('Terms:');
  });

  it('14 phrases of the 60 are medical-unconfirmed (as in the workbook), the rest verified', () => {
    for (const lang of ['pl', 'de'] as const) {
      const st = Object.values(interim[lang].statuses);
      expect(st.filter((s) => s === 'medical-unconfirmed')).toHaveLength(14);
      expect(st.filter((s) => s === 'verified')).toHaveLength(46);
    }
    expect(interim.pl.statuses).toEqual(interim.de.statuses);
  });

  it('a medical instruction never counts as verified, whatever the source says', () => {
    const instruction = phrases.filter((p) => p.medicalInstruction && p.refKey);
    expect(instruction.map((p) => p.id)).toEqual(['clinic-035']);
    expect(interim.pl.statuses['clinic-035']).toBe('verified');
    expect(effectiveStatus({ status: 'verified', medicalInstruction: true })).toBe(
      'medical-unconfirmed',
    );
    expect(effectiveStatus({ status: 'verified' })).toBe('verified');
  });

  it('setStatus cannot make a medical item verified without the clinic confirmation', () => {
    const term = glossary.find((g) => g.status === 'medical-unconfirmed') as Term;
    expect(() => setStatus(term, 'verified')).toThrow(/clinic/);
    expect(() => setStatus(term, 'verified', { clinicConfirmation: {} })).toThrow(/clinic/);
    expect(() => setStatus({ status: 'draft', medicalInstruction: true }, 'verified')).toThrow(
      /clinic/,
    );
    expect(setStatus(term, 'verified', { clinicConfirmation: { clinicId: 'c1' } }).status).toBe(
      'verified',
    );
    expect(setStatus({ status: 'draft' }, 'verified').status).toBe('verified');
    expect(() => setStatus(term, 'invented')).toThrow(/unknown status/);
  });
});

describe('import: works', () => {
  it('"Лісова мавка" is disputed and switched off, not in the working list', () => {
    const mavka = works.find((w) => w.uk === 'Лісова мавка');
    expect(mavka).toMatchObject({ status: 'disputed', enabled: false });
    expect(workingWorks(works).some((w) => w.uk === 'Лісова мавка')).toBe(false);
    expect(loadCorpus().works.some((w) => w.uk === 'Лісова мавка')).toBe(false);
    expect(workingWorks(works)).toHaveLength(29);
    expect(works.filter((w) => w.status === 'verified')).toHaveLength(29);
    expect(works.find((w) => w.uk === 'Лісова пісня')?.status).toBe('verified');
  });

  it('takes the two corrections and the authors of the workbook', () => {
    expect(works.filter((w) => w.corrected)).toHaveLength(2);
    expect(works.find((w) => w.uk === 'Щедрик')?.en).toBe('Shchedryk');
    expect(works.find((w) => w.uk === 'Сорочинський ярмарок')?.en).toBe('The Fair at Sorochyntsi');
    expect(works.find((w) => w.uk === 'Кармен')?.author).toBe('Бізе');
  });
});

describe('import: cities (decided by the owner, fixed)', () => {
  const by = (uk: string) => cities.find((c) => c.uk === uk) as City;

  it('keeps DE Kiew, Lemberg, Odessa, Danzig, Breslau and PL Odesa, Dniepr', () => {
    expect(by('Київ').de).toBe('Kiew');
    expect(by('Львів').de).toBe('Lemberg');
    expect(by('Одеса').de).toBe('Odessa');
    expect(by('Гданськ').de).toBe('Danzig');
    expect(by('Вроцлав').de).toBe('Breslau');
    expect(by('Одеса').pl).toBe('Odesa');
    expect(by('Дніпро').pl).toBe('Dniepr');
  });

  it('uses the corrections of the workbook for the other names', () => {
    expect(by('Таллінн').pl).toBe('Tallinn');
    expect(by('Жмеринка')).toMatchObject({ pl: 'Żmerynka', de: 'Schmerynka' });
    expect(by('Бориспіль')).toMatchObject({ pl: 'Boryspol', de: 'Boryspil' });
    expect(by('Кропивницький')).toMatchObject({ pl: 'Kropywnycki', de: 'Kropywnyzkyj' });
    expect(by('Вінниця')).toMatchObject({ pl: 'Winnica', de: 'Winnyzja' });
  });

  it('has 54 verified cities, all with a pl and de name', () => {
    expect(cities).toHaveLength(54);
    for (const c of cities) {
      expect(c.status, c.uk).toBe('verified');
      expect(c.pl.length, c.uk).toBeGreaterThan(0);
      expect(c.de.length, c.uk).toBeGreaterThan(0);
    }
  });
});

describe('import: Polish case forms of cities (structure only, no forms invented)', () => {
  it('every city has plForms with nom = pl and the other cases empty', () => {
    for (const c of cities) {
      expect(Object.keys(c.plForms), c.uk).toEqual(['nom', 'gen', 'dat', 'acc', 'ins', 'loc']);
      expect(c.plForms.nom, c.uk).toBe(c.pl);
    }
  });

  it('a missing form falls back to the nominative; a filled form wins', () => {
    const winnica = cities.find((c) => c.uk === 'Вінниця') as City;
    expect(cityForm(winnica, 'pl', 'acc')).toBe('Winnica');
    expect(cityForm(winnica, 'pl')).toBe('Winnica');
    expect(cityForm(winnica, 'pl', 'vocative')).toBe('Winnica');
    expect(
      cityForm({ ...winnica, plForms: { ...winnica.plForms, acc: 'TEST-ACC' } }, 'pl', 'acc'),
    ).toBe('TEST-ACC');
    expect(cityForm({ pl: 'Kraków' }, 'pl', 'gen')).toBe('Kraków');
    expect(cityForm(winnica, 'de', 'acc')).toBe('Winnyzja');
    expect(cityForm(winnica, 'en', 'acc')).toBe('Vinnytsia');
  });
});

describe('import: floors (number as in the Ukrainian text)', () => {
  it('the glossary says Floor, never Ground floor', () => {
    expect(glossary.find((g) => g.uk === 'Перший поверх')?.en).toBe('Floor 1');
    expect(glossary.find((g) => g.uk === 'Поверх')?.en).toBe('Floor');
  });

  it('floor references keep the number: Floor N, Poziom N, Ebene N', () => {
    const words: Record<string, string> = { en: 'Floor', pl: 'Poziom', de: 'Ebene' };
    const check = (ref: Reference, word: string) => {
      let n = 0;
      for (const p of refKeys) {
        const m = /(\d+)\s*поверх|поверх\s*(\d+|\{n\})/.exec(p.text);
        if (!m) continue;
        n++;
        const num = (m[1] ?? m[2]) as string;
        expect(ref.translations[p.id]?.toLowerCase(), p.id).toContain(
          `${word} ${num}`.toLowerCase(),
        );
      }
      return n;
    };
    expect(check(enDraft, words.en as string)).toBeGreaterThanOrEqual(4);
    expect(check(interim.pl, words.pl as string)).toBeGreaterThanOrEqual(4);
    expect(check(interim.de, words.de as string)).toBeGreaterThanOrEqual(4);
    expect(FLOOR_WORD).toEqual({ en: 'Floor', pl: 'Poziom', de: 'Ebene' });
  });

  it('the prompt states the floor rule for each language and uses no forbidden word', () => {
    for (const to of ['en', 'pl', 'de']) {
      const p = systemPrompt('uk', to);
      expect(p, to).toContain(`${FLOOR_WORD[to]} N`);
      expect(FORBIDDEN.test(p), to).toBe(false);
    }
  });

  it('no forbidden floor word (Ground floor, piętro, Stock) in the glossary, references, prompts and terms', () => {
    const fields = (g: Term) => [g.uk, g.en, g.pl, g.de];
    for (const g of glossary)
      for (const f of fields(g)) expect(FORBIDDEN.test(f), `${g.id} ${f}`).toBe(false);
    for (const [name, ref] of allRefs)
      for (const [id, v] of Object.entries(ref.translations))
        expect(FORBIDDEN.test(v), `${name} ${id}`).toBe(false);
    for (const to of ['en', 'pl', 'de']) {
      const hits = glossaryHits(
        'Перший поверх, Цокольний поверх, поверх',
        workingGlossary(glossary, 'draft'),
        to,
      );
      const msgs = buildMessages({ text: 'Каб. 12, 2 поверх', to, hits });
      for (const m of msgs) expect(FORBIDDEN.test(m.content), to).toBe(false);
    }
  });

  it('the only place with the word ground is the lower ground floor (цокольний поверх)', () => {
    const withGround = glossary.filter((g) => /ground/i.test(g.en));
    expect(withGround.map((g) => g.uk)).toEqual(['Цокольний поверх']);
  });
});

describe('import: interim references (pl, de from the sheet "60 фраз")', () => {
  it('are marked interim, cover exactly the 60 refKey ids and have a note', () => {
    const ids = refKeys.map((p) => p.id).sort();
    for (const lang of ['pl', 'de'] as const) {
      const r = interim[lang];
      expect(r._meta).toMatchObject({ lang, interim: true });
      expect(r._meta.note).toMatch(/INTERIM/);
      expect(Object.keys(r.translations).sort()).toEqual(ids);
      expect(Object.keys(r.statuses).sort()).toEqual(ids);
      expect(Object.values(r.translations).every((v) => v.length > 0)).toBe(true);
    }
    expect(interim.pl.translations['ui-005']).toBe('Poziom {n}');
    expect(interim.de.translations['ui-005']).toBe('Ebene {n}');
    const via = refKeys.find((p) => p.text === 'Через Вінницю, Жмеринку')?.id as string;
    expect(interim.pl.translations[via]).toBe('Przez Winnicę, Żmerynkę');
  });

  it('the runner loads them as the reference of pl and de and marks the measurement preliminary', () => {
    const corpus = loadCorpus();
    expect(corpus.refs.pl!).toMatchObject({ interim: true, draft: false });
    expect(corpus.refs.de).toMatchObject({ interim: true, draft: false });
    expect(Object.keys(corpus.refs.pl!.map)).toHaveLength(60);
    expect(corpus.refs.pl!.statuses['clinic-001']).toBe('medical-unconfirmed');
  });

  it("the translator's file reference.<lang>.json outranks the interim one and is not preliminary", () => {
    const tmp = mkdtempSync(join(tmpdir(), 'tb-corpus-'));
    try {
      cpSync(dir, tmp, { recursive: true });
      const final = { _meta: { lang: 'pl' }, translations: { 'clinic-001': 'Kardiolog' } };
      writeFileSync(join(tmp, 'reference.pl.json'), JSON.stringify(final));
      const refs = loadCorpus(tmp).refs;
      expect(refs.pl).toMatchObject({ interim: false, draft: false });
      expect(Object.keys(refs.pl!.map)).toEqual(['clinic-001']);
      expect(refs.de!.interim).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('are not in the glossary and not in the model prompt (they are a measuring stick only)', () => {
    const texts = new Set<string>();
    for (const lang of ['pl', 'de'] as const)
      for (const v of Object.values(interim[lang].translations)) texts.add(v.trim().toLowerCase());
    for (const p of refKeys) texts.add(p.text.trim().toLowerCase());
    const phraseOnly = [...texts].filter((t) => t.length > 14);
    expect(phraseOnly.length).toBeGreaterThan(100);
    for (const g of glossary)
      for (const f of [g.uk, g.en, g.pl, g.de])
        expect(texts.has(f.trim().toLowerCase()), `${g.id} ${f}`).toBe(false);
    const corpus = loadCorpus();
    const prompts: string[] = [];
    for (const to of ['en', 'pl', 'de']) {
      prompts.push(systemPrompt('uk', to));
      for (const p of refKeys) {
        const hits = glossaryHits(p.text, workingGlossary(corpus.glossary, 'draft'), to);
        const m = buildMessages({ text: 'x', to, hits });
        prompts.push(m[0]?.content ?? '', m[1]?.content.split('<<<TEXT')[0] ?? '');
      }
    }
    const all = prompts.join('\n').toLowerCase();
    for (const t of phraseOnly) expect(all.includes(t), t).toBe(false);
  });
});

describe('import: placeholders {c}, {time}, {n} and numbers stay as in the Ukrainian source', () => {
  it('the set of {…} equals the source in every reference (en draft, pl and de interim)', () => {
    for (const [name, ref] of allRefs) {
      for (const p of refKeys)
        expect(placeholders(ref.translations[p.id] ?? ''), `${name} ${p.id}`).toBe(
          placeholders(p.text),
        );
    }
    const withPh = refKeys.filter((p) => /\{/.test(p.text));
    expect(withPh.length).toBeGreaterThanOrEqual(4);
    expect(new Set(withPh.flatMap((p) => p.text.match(/\{[^}]*\}/g) ?? []))).toEqual(
      new Set(['{c}', '{time}', '{n}']),
    );
  });

  it('the glossary has no placeholders; digits of the source are kept in the references', () => {
    for (const g of glossary) expect(placeholders(`${g.uk}${g.en}${g.pl}${g.de}`), g.id).toBe('');
    for (const [name, ref] of allRefs)
      for (const p of refKeys) {
        const out = ref.translations[p.id] ?? '';
        for (const d of p.text.match(/\d+/g) ?? [])
          expect(out, `${name} ${p.id} ${d}`).toContain(d);
      }
  });
});
