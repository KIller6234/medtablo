#!/usr/bin/env node
// Builds docs/tooling/inventory.json: every skill / agent / command found on disk
// (user, plugins, project) plus optional extra entries from the current session list.
//
// Usage: node scripts/tooling-inventory.mjs [--session <file.json>]
//   --session  JSON array of { name, type, description? } taken from the session's skill/agent list;
//              entries not found on disk are appended with source "session".
//
// Re-runnable: classification fields (area, use, reason) already stored in the previous
// inventory.json are preserved, matched by `type:name:source`.
import { readdirSync, readFileSync, statSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname, resolve, basename, sep } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const home = join(homedir(), '.claude');
const outFile = join(root, 'docs', 'tooling', 'inventory.json');
const SCRIPT_EXT = /\.(sh|ps1|py|js|mjs|cjs)$/i;
const SKIP_DIRS = new Set(['node_modules', '.git']);

function parseFrontmatter(text) {
  const m = text.replace(/^\uFEFF/, '').match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return {};
  const fm = {};
  const lines = m[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = lines[i].match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    let [, key, val] = kv;
    if (/^[>|][+-]?$/.test(val.trim())) {
      const parts = [];
      while (i + 1 < lines.length && (/^\s+/.test(lines[i + 1]) || lines[i + 1] === ''))
        parts.push(lines[++i].trim());
      val = parts.join(' ').trim();
    } else if (val === '') {
      const parts = [];
      while (i + 1 < lines.length && /^\s+(- |\S)/.test(lines[i + 1]))
        parts.push(lines[++i].trim().replace(/^- /, ''));
      val = parts.join(', ');
    }
    fm[key] = val.replace(/^(['"])(.*)\1$/, '$2').trim();
  }
  return fm;
}

function walk(dir, visit, depth = 0) {
  if (depth > 8 || !existsSync(dir)) return;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (SKIP_DIRS.has(e.name)) continue;
    const p = join(dir, e.name);
    let isDir = e.isDirectory();
    if (e.isSymbolicLink()) {
      try {
        isDir = statSync(p).isDirectory();
      } catch {
        continue;
      }
    }
    if (isDir) walk(p, visit, depth + 1);
    else visit(p);
  }
}

function dirHasScripts(dir) {
  let found = false;
  walk(dir, (f) => {
    if (basename(f) === 'SKILL.md') return;
    if (SCRIPT_EXT.test(f) || f.split(sep).includes('hooks')) found = true;
  });
  return found;
}

const pluginNameCache = new Map();
function pluginOf(file) {
  let dir = dirname(file);
  for (let i = 0; i < 8; i++) {
    if (pluginNameCache.has(dir)) return pluginNameCache.get(dir);
    const pj = join(dir, '.claude-plugin', 'plugin.json');
    if (existsSync(pj)) {
      let name;
      try {
        name = JSON.parse(readFileSync(pj, 'utf8')).name;
      } catch {
        /* ignore */
      }
      name ||= basename(dir);
      pluginNameCache.set(dir, name);
      return name;
    }
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return 'unknown';
}

const RISK_PATTERNS = {
  network:
    /\b(curl|wget)\b[^\n]*(\|\s*(ba)?sh|-o\b|-O\b)|Invoke-WebRequest|Invoke-Expression|\biwr\b|\biex\b|\bnpx\s+-y\b/i,
  gitWrite:
    /git\s+(commit|push|checkout\s+-b|switch|branch\s+-[dD]|reset|rebase|merge|tag|stash|clean)\b|gh\s+pr\s+(create|merge)/i,
  destructive:
    /\brm\s+-rf?\b|Remove-Item|--no-verify|--force\b|git\s+push\s+-f|drop\s+(table|database)/i,
};

function scanRisks(text) {
  return Object.entries(RISK_PATTERNS)
    .filter(([, re]) => re.test(text))
    .map(([k]) => k);
}

const records = [];

function addRecord({ file, type, source, hasScripts, fallbackName }) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return;
  }
  const fm = parseFrontmatter(text);
  const name = fm.name || fallbackName;
  if (!name) return;
  records.push({
    name,
    type,
    source,
    path: file.startsWith(home)
      ? '~/.claude' + file.slice(home.length)
      : file.startsWith(root)
        ? file.slice(root.length + 1)
        : file,
    description: (fm.description || '').replace(/\s+/g, ' ').trim(),
    ...(fm.tools ? { tools: fm.tools } : {}),
    hasScripts,
    riskFlags: scanRisks(text),
  });
}

function scanRoot(base, sourceFor) {
  walk(base, (f) => {
    const parts = f.split(sep);
    const n = parts.length;
    if (basename(f) === 'SKILL.md') {
      addRecord({
        file: f,
        type: 'skill',
        source: sourceFor(f),
        hasScripts: dirHasScripts(dirname(f)),
        fallbackName: parts[n - 2],
      });
    } else if (f.endsWith('.md') && parts[n - 2] === 'agents') {
      addRecord({
        file: f,
        type: 'agent',
        source: sourceFor(f),
        hasScripts: false,
        fallbackName: basename(f, '.md'),
      });
    } else if (f.endsWith('.md') && parts[n - 2] === 'commands') {
      addRecord({
        file: f,
        type: 'command',
        source: sourceFor(f),
        hasScripts: false,
        fallbackName: basename(f, '.md'),
      });
    }
  });
}

scanRoot(join(home, 'skills'), () => 'user');
scanRoot(join(home, 'agents'), () => 'user');
scanRoot(join(home, 'commands'), () => 'user');
scanRoot(join(home, 'plugins'), (f) => `plugin:${pluginOf(f)}`);
scanRoot(join(root, '.claude'), () => 'project');

// Deduplicate (plugin caches/marketplaces hold several copies of the same plugin).
const byKey = new Map();
for (const r of records) {
  const key = `${r.type}:${r.name}:${r.source}`;
  const prev = byKey.get(key);
  if (!prev) {
    byKey.set(key, r);
    continue;
  }
  prev.hasScripts ||= r.hasScripts;
  prev.riskFlags = [...new Set([...prev.riskFlags, ...r.riskFlags])];
}

// Session list entries that are not on disk.
const sessionArg = process.argv.indexOf('--session');
if (sessionArg > 0) {
  const sessionFile = process.argv[sessionArg + 1];
  const list = JSON.parse(readFileSync(sessionFile, 'utf8'));
  const diskNames = new Set();
  for (const r of byKey.values()) {
    diskNames.add(r.name);
    const plugin = r.source.startsWith('plugin:') ? r.source.slice(7) : null;
    if (plugin) diskNames.add(`${plugin}:${r.name}`);
  }
  for (const s of list) {
    // `alias` = the name under which the item sits on disk, when it differs from the session name.
    const candidates = [
      s.name,
      s.alias,
      s.name.split(':').pop(),
      (s.alias || '').split(':').pop(),
    ].filter(Boolean);
    if (candidates.some((c) => diskNames.has(c))) continue;
    const key = `${s.type}:${s.name}:session`;
    if (!byKey.has(key)) {
      byKey.set(key, {
        name: s.name,
        type: s.type,
        source: 'session',
        path: '',
        description: s.description || '',
        hasScripts: false,
        riskFlags: [],
      });
    }
  }
}

// Preserve earlier classification (area/use/reason) so reruns do not lose work.
let previous = new Map();
if (existsSync(outFile)) {
  try {
    for (const r of JSON.parse(readFileSync(outFile, 'utf8')).items) {
      if (r.use)
        previous.set(`${r.type}:${r.name}:${r.source}`, {
          area: r.area,
          use: r.use,
          reason: r.reason,
        });
    }
  } catch {
    /* ignore broken previous file */
  }
}

const items = [...byKey.entries()]
  .map(([key, r]) => ({ ...r, ...(previous.get(key) || {}) }))
  .sort(
    (a, b) =>
      a.source.localeCompare(b.source) ||
      a.type.localeCompare(b.type) ||
      a.name.localeCompare(b.name),
  );

mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(
  outFile,
  JSON.stringify({ generatedAt: new Date().toISOString(), count: items.length, items }, null, 2) +
    '\n',
);

const summary = {};
for (const r of items)
  summary[`${r.source.startsWith('plugin:') ? 'plugin' : r.source}/${r.type}`] =
    (summary[`${r.source.startsWith('plugin:') ? 'plugin' : r.source}/${r.type}`] || 0) + 1;
console.log(`inventory: ${items.length} items ->`, outFile.replace(root + sep, ''));
console.log(summary);
