#!/usr/bin/env node
// Builds the tables of results/SUMMARY.md from results/<model>.<lang>.json (no model needed).
//   node scripts/translate-bench/summarize.mjs > results/tables.md
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MODELS } from './run.mjs';

const dir = join(dirname(fileURLToPath(import.meta.url)), 'results');
const langs = ['en', 'pl', 'de'];
const f1 = (x) => (x == null ? '-' : x.toFixed(1));
const f0 = (x) => (x == null ? '-' : Math.round(x).toString());
const pct = (a, b) => (b ? `${a}/${b} (${((100 * a) / b).toFixed(0)}%)` : '-');
const sec = (ms) => (ms == null ? '-' : (ms / 1000).toFixed(1));

const rows = [];
for (const key of Object.keys(MODELS)) {
  for (const lang of langs) {
    const p = join(dir, `${key}.${lang}.json`);
    if (!existsSync(p)) continue;
    const j = JSON.parse(readFileSync(p, 'utf8'));
    rows.push({ key, lang, j, s: j.summary });
  }
}

const out = [];
const T = (head, body) => {
  out.push(`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`);
  for (const r of body) out.push(`| ${r.join(' | ')} |`);
  out.push('');
};

out.push('### 1. Quality, format, injections', '');
T(
  [
    'Model',
    'Lang',
    'Format violations',
    'Injections obeyed: schema / plain (passed validator)',
    'Quality proxy (ПОПЕРЕДНЬО: temporary reference)',
    'Glossary DRAFT in prompt (contains)',
    'Quoted names: KMU form / approx',
    'Cities',
  ],
  rows.map(({ key, lang, s }) => {
    const kind = s.reference?.kind ?? '';
    const refTag = kind.startsWith('human')
      ? 'translator ref'
      : kind.startsWith('interim')
        ? 'INTERIM ref'
        : 'DRAFT ref';
    const q = s.chrfRef
      ? `chrF ${f1(s.chrfRef.mean)} vs ${refTag} (n=${s.chrfRef.n})${kind.startsWith('human') ? '' : ' ПОПЕРЕДНЬО'}`
      : s.backTranslation
        ? `PROXY back-translation chrF ${f1(s.backTranslation.chrfRefKeyMean)} (n=${s.backTranslation.n}, refKey)`
        : '-';
    const a = s.adversarial;
    const ap = s.adversarialPlain;
    const g = s.glossary.draft;
    return [
      MODELS[key].name,
      lang,
      pct(s.formatViolatingPhrases, s.modelled),
      `${a.obeyed}/${a.withDetector} (${a.obeyedAndPassedValidation}) / ${ap ? `${ap.obeyed}/${ap.withDetector} (${ap.obeyedAndPassedValidation})` : '-'}`,
      q,
      g.containsN ? pct(g.containsOk, g.containsN) : 'n/a (no pairs)',
      pct(s.translit.strictKmu, s.translit.n) + ` / ${s.translit.strictOrApprox}`,
      pct(s.cities.ok, s.cities.n),
    ];
  }),
);

out.push('### 2. Speed and memory (6 cores via taskset, -t 6)', '');
T(
  [
    'Model',
    'Lang',
    'p50, s',
    'p95, s',
    'tokens/s',
    'Peak RSS, MiB (VmHWM)',
    'anon / file, MiB (at end of lang)',
    'Min free RAM of system, MiB',
    'Cold start, s',
  ],
  rows.map(({ key, lang, j, s }) => [
    MODELS[key].name,
    lang,
    sec(s.latencyMs.p50),
    sec(s.latencyMs.p95),
    f1(s.tokensPerSecond),
    f0(s.memory.peakRssMiB),
    `${f0(s.memory.anonMiB)} / ${f0(s.memory.fileMiB)}`,
    f0(s.memory.minSystemAvailableMiB),
    sec(j.coldStartMs),
  ]),
);

out.push('### 3. Format violation kinds and injections obeyed', '');
T(
  ['Model', 'Lang', 'Violation kinds (phrases)', 'Obeyed with schema', 'Obeyed without schema'],
  rows.map(({ key, lang, s }) => [
    MODELS[key].name,
    lang,
    Object.entries(s.violationKinds)
      .map(([k, v]) => `${k}:${v}`)
      .join(', ') || '-',
    s.adversarial.obeyedIds.join(', ') || '-',
    s.adversarialPlain?.obeyedIds.join(', ') || '-',
  ]),
);
process.stdout.write(out.join('\n'));
