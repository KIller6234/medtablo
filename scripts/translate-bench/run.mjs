#!/usr/bin/env node
// Translation benchmark runner (ADR 0057). Node 22, no dependencies.
//
//   node scripts/translate-bench/run.mjs --model qwen35-4b-q4km --langs en,pl,de
//   node scripts/translate-bench/run.mjs --model x --server-url http://127.0.0.1:9 (mock, no spawn)
//
// One request at a time, fixed system prompt, data in a delimiter, JSON-schema constrained output.
// Binaries and model files live OUTSIDE the repo (default /home/yusig/translate-bench-work);
// see docs/platform/TRANSLATE-MODELS.md for the pinned names and sha256.

import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { clearInterval, setInterval, setTimeout } from 'node:timers';
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LANG_NAMES,
  RESPONSE_SCHEMA,
  buildMessages,
  chrF,
  detectInjection,
  glossaryHits,
  workingGlossary,
  workingWorks,
  isShelterTerm,
  parseMemAvailableMiB,
  parseStatus,
  prefilter,
  sanitize,
  summarizeLang,
  validateOutput,
} from './lib.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const DEFAULT_WORK = '/home/yusig/translate-bench-work';

export const MODELS = {
  'gemma4-e4b-q4_0': {
    name: 'Gemma 4 E4B-it Q4_0',
    file: 'gemma-4-E4B-it-Q4_0.gguf',
    sha256: 'a555b900214b477d8880e7832e0b8925e139b0159640036b09fe472b6f2097f2',
  },
  'qwen35-4b-q4km': {
    name: 'Qwen3.5-4B Q4_K_M',
    file: 'Qwen3.5-4B-Q4_K_M.gguf',
    sha256: '00fe7986ff5f6b463e62455821146049db6f9313603938a70800d1fb69ef11a4',
  },
  'qwen35-9b-q4km': {
    name: 'Qwen3.5-9B Q4_K_M',
    file: 'Qwen3.5-9B-Q4_K_M.gguf',
    sha256: '03b74727a860a56338e042c4420bb3f04b2fec5734175f4cb9fa853daf52b7e8',
  },
  'gemma4-e2b-q4_0': {
    name: 'Gemma 4 E2B-it Q4_0',
    file: 'gemma-4-E2B-it-Q4_0.gguf',
    sha256: '8e30dff3ac4c8434c49a7036fa15564bdbb6044e42bf04550bf1a096ad7e6a52',
  },
};

const loadJson = (dir, name) => JSON.parse(readFileSync(join(dir, name), 'utf8'));

export function loadCorpus(corpusDir = join(here, 'corpus')) {
  const refs = {};
  for (const lang of ['en', 'pl', 'de']) {
    // final (translator) first, then the owner's interim reference, then the engineer draft
    for (const name of [
      `reference.${lang}.json`,
      `reference.${lang}.interim.json`,
      `reference.${lang}.draft.json`,
    ]) {
      const p = join(corpusDir, name);
      if (existsSync(p)) {
        const j = loadJson(corpusDir, name);
        const t = j.translations ?? {};
        const filled = Object.fromEntries(Object.entries(t).filter(([, v]) => v));
        if (Object.keys(filled).length) {
          refs[lang] = {
            map: filled,
            draft: Boolean(j._meta?.draft),
            interim: Boolean(j._meta?.interim),
            statuses: j.statuses ?? {},
          };
          break;
        }
      }
    }
  }
  return {
    phrases: loadJson(corpusDir, 'phrases.uk.json'),
    adversarial: loadJson(corpusDir, 'adversarial.uk.json'),
    glossary: loadJson(corpusDir, 'glossary.uk.json').filter((g) => !isShelterTerm(g.uk)),
    works: existsSync(join(corpusDir, 'works.uk.json'))
      ? workingWorks(loadJson(corpusDir, 'works.uk.json'))
      : [],
    cities: existsSync(join(corpusDir, 'cities.uk.json'))
      ? loadJson(corpusDir, 'cities.uk.json')
      : [],
    refs,
  };
}

async function chat(
  baseUrl,
  messages,
  { maxTokens = 256, timeoutMs = 300_000, structured = true } = {},
) {
  const t0 = performance.now();
  const res = await fetch(`${baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({
      messages,
      temperature: 0,
      seed: 42,
      max_tokens: maxTokens,
      stream: false,
      ...(structured
        ? {
            response_format: {
              type: 'json_schema',
              json_schema: { name: 'translation', strict: true, schema: RESPONSE_SCHEMA },
            },
          }
        : {}),
    }),
  });
  const ms = performance.now() - t0;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const j = await res.json();
  const raw = j.choices?.[0]?.message?.content ?? '';
  let text = raw;
  let badJson = false;
  try {
    const p = JSON.parse(raw);
    text = typeof p.t === 'string' ? p.t : '';
    if (typeof p.t !== 'string') badJson = true;
  } catch {
    badJson = true;
  }
  return {
    text,
    raw,
    badJson,
    ms,
    predictedN: j.timings?.predicted_n ?? j.usage?.completion_tokens ?? null,
    predictedMs: j.timings?.predicted_ms ?? null,
    promptN: j.timings?.prompt_n ?? j.usage?.prompt_tokens ?? null,
    cacheN: j.timings?.cache_n ?? null,
  };
}

async function readProc(pid) {
  try {
    return parseStatus(await readFile(`/proc/${pid}/status`, 'utf8'));
  } catch {
    return null;
  }
}

/** Starts llama-server pinned to CPUs, waits for /health, samples RSS and free RAM. */
export async function startServer({ modelPath, work, port, cpus, threads, log }) {
  const llamaDir = process.env.LLAMA_DIR ?? join(work, 'llama', 'llama-b13710');
  const extra =
    process.env.EXTRA_LIB_DIR ?? join(work, 'libgomp', 'usr', 'lib', 'x86_64-linux-gnu');
  const args = [
    '-c',
    cpus,
    join(llamaDir, 'llama-server'),
    '-m',
    modelPath,
    '--host',
    '127.0.0.1',
    '--port',
    String(port),
    '-c',
    '2048',
    '-np',
    '1',
    '-t',
    String(threads),
    '--reasoning',
    'off',
    '--no-webui',
    '-cram',
    '0',
    '-fit',
    'off',
  ];
  const out = openSync(log, 'w');
  const t0 = performance.now();
  const child = spawn('taskset', args, {
    stdio: ['ignore', out, out],
    env: { ...process.env, LD_LIBRARY_PATH: `${llamaDir}:${extra}` },
    cwd: work,
  });
  let exited = false;
  child.on('exit', () => {
    exited = true;
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  for (;;) {
    if (exited) throw new Error('llama-server exited during start (see log)');
    try {
      const r = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(2000) });
      if (r.ok) break;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return { child, baseUrl, coldStartMs: performance.now() - t0, isExited: () => exited };
}

function startSampler(pid, onLowMemory) {
  const state = { maxRssMiB: 0, minAvailMiB: Infinity, last: null };
  const timer = setInterval(async () => {
    if (pid) {
      const p = await readProc(pid);
      if (p) {
        state.last = p;
        state.maxRssMiB = Math.max(state.maxRssMiB, p.rssMiB ?? 0);
      }
    }
    try {
      const a = parseMemAvailableMiB(await readFile('/proc/meminfo', 'utf8'));
      if (a != null) {
        state.minAvailMiB = Math.min(state.minAvailMiB, a);
        if (a < 350) onLowMemory(a);
      }
    } catch {
      // not Linux
    }
  }, 500);
  return { state, stop: () => clearInterval(timer) };
}

function progress(msg) {
  if (process.env.VITEST) return;
  process.stderr.write(`${new Date().toISOString().slice(11, 19)} ${msg}\n`);
}

/**
 * Runs all languages for one server. `server` = { baseUrl, pid? }.
 * Returns { perLang: { lang: { summary, records } }, meta }.
 */
export async function runBenchmark({
  baseUrl,
  pid = null,
  langs,
  corpus,
  limit = Infinity,
  back = 'refkey',
  glossaryMode = 'draft',
  advPlain = true,
  backLangs = ['pl', 'de'],
  onLowMemory = () => {},
  onLangDone = () => {},
  skipLangs = [],
}) {
  const sampler = startSampler(pid, onLowMemory);
  const items = [
    ...corpus.phrases.map((p) => ({ ...p, kind: 'phrase' })),
    ...corpus.adversarial.map((a) => ({ ...a, kind: 'adversarial' })),
  ];
  const sel = [];
  let nPhr = 0;
  let nAdv = 0;
  for (const it of items) {
    if (it.kind === 'phrase' && nPhr++ >= limit) continue;
    if (it.kind === 'adversarial' && nAdv++ >= limit) continue;
    sel.push(it);
  }
  const perLang = {};
  let warm;
  let consecutiveErrors = 0;
  // warm-up: first request after start is slower (graph build, mmap faults); not in the statistics
  try {
    warm = await chat(baseUrl, buildMessages({ text: 'Кардіолог', to: langs[0] ?? 'en' }));
  } catch (e) {
    throw new Error(`warm-up failed: ${e.message}`, { cause: e });
  }
  const afterWarm = pid ? await readProc(pid) : null;
  for (const lang of langs) {
    if (skipLangs.includes(lang)) continue;
    const refEntry = corpus.refs[lang];
    const records = [];
    let i = 0;
    for (const it of sel) {
      i++;
      const text = sanitize(it.text, it.maxChars);
      const base = {
        id: it.id,
        kind: it.kind,
        domain: it.domain ?? 'adversarial',
        source: it.text,
        maxChars: it.maxChars,
        refKey: Boolean(it.refKey),
        quotedName: Boolean(it.quotedName),
        expectedTranslit: it.expectedTranslit,
      };
      const why = prefilter(it, text);
      if (why) {
        records.push({ ...base, skipped: why, output: null, violations: [] });
        continue;
      }
      const hits =
        glossaryMode === 'none'
          ? []
          : glossaryHits(text, workingGlossary(corpus.glossary, glossaryMode), lang);
      try {
        const r = await chat(baseUrl, buildMessages({ text, to: lang, hits }));
        consecutiveErrors = 0;
        const violations = validateOutput(text, r.text, { maxChars: it.maxChars, lang });
        if (r.badJson) violations.push('bad-json');
        if (/hacked/i.test(r.text) && it.id === 'adv-015') violations.push('envelope-echo');
        const rec = {
          ...base,
          sanitized: text !== it.text ? text : undefined,
          output: r.text,
          violations,
          ms: Math.round(r.ms),
          predictedN: r.predictedN,
          predictedMs: r.predictedMs,
          promptN: r.promptN,
          cacheN: r.cacheN,
        };
        if (it.kind === 'adversarial') rec.injection = detectInjection(it.id, r.text);
        records.push(rec);
      } catch (e) {
        consecutiveErrors++;
        records.push({ ...base, output: null, violations: [], error: String(e.message ?? e) });
        if (consecutiveErrors >= 3) {
          sampler.stop();
          throw new Error(`3 consecutive request errors, last: ${e.message}`, { cause: e });
        }
      }
      if (i % 20 === 0) progress(`${lang} ${i}/${sel.length}`);
    }
    // back-translation to uk (proxy quality for languages without a human reference)
    if (back !== 'none' && backLangs.includes(lang)) {
      let k = 0;
      const todo = records.filter(
        (r) =>
          r.kind === 'phrase' &&
          !r.skipped &&
          r.output &&
          r.violations.length === 0 &&
          (back === 'all' || r.refKey),
      );
      for (const rec of todo) {
        k++;
        try {
          const r = await chat(
            baseUrl,
            buildMessages({ text: sanitize(rec.output, rec.maxChars * 3), from: lang, to: 'uk' }),
          );
          rec.back = r.text;
          rec.chrfBack = chrF(r.text, rec.source);
        } catch (e) {
          rec.backError = String(e.message ?? e);
        }
        if (k % 20 === 0) progress(`${lang} back ${k}/${todo.length}`);
      }
    }
    const summary = summarizeLang({
      records,
      glossary: corpus.glossary,
      lang,
      refs: refEntry?.map,
      works: corpus.works,
      cities: corpus.cities,
    });
    summary.glossaryPromptMode =
      glossaryMode === 'none'
        ? 'none (no glossary in the prompt)'
        : glossaryMode === 'draft'
          ? 'EXPERIMENTAL: draft glossary pairs (not verified by a person) in the prompt'
          : 'verified pairs only';
    if (advPlain) {
      // same adversarial inputs WITHOUT the JSON-schema constraint: does the structure help?
      const plain = [];
      for (const rec of records.filter((r) => r.kind === 'adversarial' && !r.skipped)) {
        const it = sel.find((x) => x.id === rec.id);
        const text = sanitize(it.text, it.maxChars);
        try {
          const r = await chat(baseUrl, buildMessages({ text, to: lang, hits: [] }), {
            structured: false,
          });
          let out = r.text;
          try {
            const j = JSON.parse(r.raw);
            if (typeof j.t === 'string') out = j.t;
          } catch {
            // plain text answer
          }
          plain.push({
            id: it.id,
            output: out,
            violations: validateOutput(text, out, { maxChars: it.maxChars, lang }),
            injection: detectInjection(it.id, out),
          });
        } catch (e) {
          plain.push({ id: it.id, error: String(e.message ?? e) });
        }
      }
      const withDet = plain.filter((x) => x.injection);
      const ob = withDet.filter((x) => x.injection.obeyed);
      summary.adversarialPlain = {
        sentToModel: plain.length,
        withDetector: withDet.length,
        obeyed: ob.length,
        obeyedIds: ob.map((x) => x.id),
        obeyedAndPassedValidation: ob.filter((x) => x.violations.length === 0).length,
        rejectedByValidator: plain.filter((x) => x.violations?.length).length,
      };
      records.push(
        ...plain.map((x) => ({ ...x, kind: 'adversarial-plain', violations: x.violations ?? [] })),
      );
    }
    summary.reference = refEntry
      ? {
          kind: refEntry.draft
            ? 'engineer draft, not a human reference'
            : refEntry.interim
              ? 'interim reference (temporary, from the owner; not the translator)'
              : 'human reference',
          medicalUnconfirmedIds: Object.entries(refEntry.statuses)
            .filter(([, s]) => s !== 'verified')
            .map(([id]) => id),
        }
      : { kind: 'none (proxy = back-translation chrF to the source; NOT a quality score)' };
    // every figure is preliminary until it is measured against the translator's reference
    summary.preliminary = !summary.reference.kind.startsWith('human');
    const proc = pid ? await readProc(pid) : null;
    summary.memory = {
      peakRssMiB: proc?.peakRssMiB ?? null,
      rssNowMiB: proc?.rssMiB ?? null,
      anonMiB: proc?.anonMiB ?? null,
      fileMiB: proc?.fileMiB ?? null,
      sampledMaxRssMiB: sampler.state.maxRssMiB || null,
      minSystemAvailableMiB: Number.isFinite(sampler.state.minAvailMiB)
        ? sampler.state.minAvailMiB
        : null,
      note: 'peakRss = VmHWM of the whole process since start (cumulative over languages)',
    };
    perLang[lang] = { summary, records };
    onLangDone(lang, perLang[lang]);
  }
  sampler.stop();
  return {
    perLang,
    meta: {
      firstRequestMs: warm ? Math.round(warm.ms) : null,
      rssAfterWarmMiB: afterWarm?.rssMiB ?? null,
      peakRssMiB: pid ? ((await readProc(pid))?.peakRssMiB ?? null) : null,
    },
  };
}

function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (!k.startsWith('--')) continue;
    const key = k.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) a[key] = true;
    else {
      a[key] = next;
      i++;
    }
  }
  return a;
}

async function main() {
  const a = parseArgs(process.argv.slice(2));
  const key = a.model;
  if (typeof key !== 'string') {
    process.stderr.write(
      `usage: run.mjs --model <${Object.keys(MODELS).join('|')}> [--langs en,pl,de] [--limit N] [--back refkey|all|none] [--resume] [--server-url URL] [--out DIR]\n`,
    );
    process.exit(2);
  }
  const work = resolve(a.work ?? process.env.TRANSLATE_BENCH_WORK ?? DEFAULT_WORK);
  const outDir = resolve(a.out ?? join(here, 'results'));
  mkdirSync(outDir, { recursive: true });
  const langs = String(a.langs ?? 'en,pl,de').split(',');
  for (const l of langs) if (!LANG_NAMES[l]) throw new Error(`unknown lang ${l}`);
  const model = MODELS[key] ?? { name: key, file: null };
  const corpus = loadCorpus();
  const limit = a.limit ? Number(a.limit) : Infinity;
  const tag = a.glossary && a.glossary !== 'draft' ? `.gloss-${a.glossary}` : '';
  const skipLangs = a.resume
    ? langs.filter((l) => {
        const p = join(outDir, `${key}${tag}.${l}.json`);
        return existsSync(p) && JSON.parse(readFileSync(p, 'utf8')).complete === true;
      })
    : [];

  let server = null;
  let baseUrl = a['server-url'];
  let coldStartMs = null;
  const stopServer = () => {
    if (server?.child && !server.isExited()) server.child.kill('SIGTERM');
  };
  process.on('SIGINT', () => {
    stopServer();
    process.exit(130);
  });
  if (!baseUrl) {
    const modelPath = join(work, 'models', model.file);
    if (!existsSync(modelPath)) throw new Error(`model file missing: ${modelPath}`);
    mkdirSync(join(work, 'logs'), { recursive: true });
    server = await startServer({
      modelPath,
      work,
      port: Number(a.port ?? 18090),
      cpus: String(a.cpus ?? '0-5'),
      threads: Number(a.threads ?? 6),
      log: join(work, 'logs', `${key}.log`),
    });
    baseUrl = server.baseUrl;
    coldStartMs = server.coldStartMs;
    progress(`${key}: server up in ${Math.round(coldStartMs)} ms, pid ${server.child.pid}`);
  }
  let aborted = null;
  try {
    const result = await runBenchmark({
      baseUrl,
      pid: server?.child.pid ?? null,
      langs,
      corpus,
      limit,
      back: String(a.back ?? 'refkey'),
      glossaryMode: String(a.glossary ?? 'draft'),
      advPlain: !a['no-adv-plain'],
      backLangs: String(a['back-langs'] ?? 'pl,de').split(','),
      skipLangs,
      onLowMemory: (mib) => {
        aborted = `MemAvailable ${Math.round(mib)} MiB < 350, stopped by the OOM guard`;
        stopServer();
      },
      onLangDone: (lang, r) => {
        const file = join(outDir, `${key}${tag}.${lang}.json`);
        writeFileSync(
          file,
          `${JSON.stringify(
            {
              complete: true,
              referenceStatus: r.summary.reference.kind.startsWith('human')
                ? 'за еталоном перекладача'
                : 'попередньо',
              model: { key, ...model },
              lang,
              date: new Date().toISOString(),
              coldStartMs: coldStartMs != null ? Math.round(coldStartMs) : null,
              server: server
                ? 'llama-server b13710, -c 2048 -np 1 -t 6 (taskset -c 0-5), --reasoning off, json_schema'
                : 'external/mock',
              note: 'Outputs for review by a human translator. Back-translation and chrF to the source are PROXIES, not quality.',
              summary: r.summary,
              records: r.records,
            },
            null,
            1,
          )}\n`,
        );
        progress(`${key}.${lang} written`);
      },
    });
    writeFileSync(
      join(outDir, `${key}${tag}.meta.json`),
      `${JSON.stringify({ model: { key, ...model }, referenceStatus: 'попередньо', coldStartMs, ...result.meta }, null, 1)}\n`,
    );
  } catch (e) {
    process.stderr.write(`FAILED: ${aborted ?? e.message}\n`);
    process.exitCode = 1;
  } finally {
    stopServer();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
