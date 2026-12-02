#!/usr/bin/env node
// Generates docs/TOOLING.md, the "## Додаткові скіли" section of every .claude/agents/*.md,
// and the marked "tooling approvals" block of docs/QUESTIONS.md from docs/tooling/inventory.json.
// Idempotent: generated parts are replaced, never duplicated.
// Usage: node scripts/tooling-registry.mjs [--skills-frontmatter]
//   --skills-frontmatter  also write a `skills:` list into each agent's frontmatter (only if supported).
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const inv = JSON.parse(readFileSync(join(root, 'docs/tooling/inventory.json'), 'utf8')).items;
const withFrontmatter = process.argv.includes('--skills-frontmatter');

// Agent -> ordered external skills (most useful first, max 8) and helper agents.
// Names are the Skill-tool names; every skill must be `use: yes` in the inventory (checked below).
const AGENTS = {
  architect: {
    skills: ['architecture-designer', 'api-and-interface-design', 'api-design-principles'],
    helpers: [
      [
        'code-modernization:architecture-critic',
        "незалежне адверсарне рев'ю запропонованої архітектури (maybe)",
      ],
    ],
  },
  developer: {
    skills: [
      'fastify',
      'nodejs-backend-patterns',
      'api-design-principles',
      'react-best-practices',
      'frontend-ui-engineering',
      'superpowers:test-driven-development',
      'superpowers:systematic-debugging',
      'superpowers:verification-before-completion',
    ],
    helpers: [],
  },
  'database-engineer': {
    skills: ['nodejs-backend-patterns', 'engineering:testing-strategy'],
    helpers: [],
  },
  'ui-designer': {
    skills: [
      'design-audit',
      'web-design-guidelines',
      'typography',
      'frontend-ui-engineering',
      'design:accessibility-review',
      'webapp-testing',
      'ui-ux-pro-max',
    ],
    helpers: [],
    notes: [
      '`ui-ux-pro-max` — лише як довідник: не запускай його скрипти встановлення/видалення; правила скіла `ui-design` проєкту важливіші.',
    ],
  },
  'i18n-specialist': { skills: ['superpowers:test-driven-development', 'typography'], helpers: [] },
  'integrations-engineer': {
    skills: [
      'api-and-interface-design',
      'nodejs-backend-patterns',
      'fastify',
      'superpowers:test-driven-development',
      'engineering:debug',
    ],
    helpers: [],
  },
  'android-developer': {
    skills: [
      'mobile-android-design',
      'superpowers:test-driven-development',
      'engineering:debug',
      'superpowers:verification-before-completion',
    ],
    helpers: [],
  },
  'devops-engineer': {
    skills: ['engineering:deploy-checklist', 'nodejs-backend-patterns'],
    helpers: [],
  },
  'technical-writer': { skills: ['engineering:documentation'], helpers: [] },
  'code-reviewer': {
    skills: [
      'engineering:code-review',
      'superpowers:receiving-code-review',
      'superpowers:requesting-code-review',
      'react-best-practices',
      'fastify',
    ],
    helpers: [],
  },
  'test-engineer': {
    skills: [
      'playwright-best-practices',
      'webapp-testing',
      'superpowers:test-driven-development',
      'engineering:testing-strategy',
      'superpowers:systematic-debugging',
      'superpowers:verification-before-completion',
    ],
    helpers: [],
  },
  'security-auditor': {
    skills: ['security-review', 'engineering:code-review'],
    helpers: [
      [
        'code-modernization:security-auditor',
        'додатковий OWASP/CWE-прохід перед Milestone (maybe)',
      ],
    ],
  },
  'performance-engineer': {
    skills: ['web-perf', 'react-best-practices', 'engineering:debug'],
    helpers: [],
  },
  'accessibility-auditor': {
    skills: [
      'design:accessibility-review',
      'web-design-guidelines',
      'frontend-ui-engineering',
      'design-audit',
    ],
    helpers: [],
  },
  'product-owner': { skills: ['superpowers:verification-before-completion'], helpers: [] },
  'git-committer': { skills: [], helpers: [] },
};

const byInvoke = new Map(inv.filter((r) => r.invoke).map((r) => [r.invoke + '|' + r.source, r]));
function findYes(name) {
  return inv.find(
    (r) => r.invoke === name && r.use === 'yes' && r.source !== 'project' && !r.needsApproval,
  );
}
for (const [agent, cfg] of Object.entries(AGENTS)) {
  for (const s of cfg.skills)
    if (!findYes(s))
      throw new Error(`${agent}: skill "${s}" is not an enabled external yes in inventory.json`);
}
void byInvoke;

// ---------- agents ----------
const agentsDir = join(root, '.claude/agents');
const MARK = '## Додаткові скіли';
const changed = [];
for (const file of readdirSync(agentsDir).filter((f) => f.endsWith('.md'))) {
  const name = file.replace(/\.md$/, '');
  const cfg = AGENTS[name];
  if (!cfg) {
    console.warn(`no mapping for agent ${name}`);
    continue;
  }
  const p = join(agentsDir, file);
  let text = readFileSync(p, 'utf8');
  const i = text.indexOf(`\n${MARK}`);
  if (i >= 0) text = text.slice(0, i);
  text = text.replace(/\s+$/, '') + '\n';
  const skillsLine = cfg.skills.length
    ? `Перед роботою завантаж через Skill: ${cfg.skills.map((s) => `\`${s}\``).join(', ')}. Якщо інструмента Skill у тебе немає (його немає в \`tools\`), прочитай \`SKILL.md\` кожного через Read за шляхом із розділу «Шляхи до скілів» у \`docs/TOOLING.md\`.`
    : 'Зовнішніх скілів немає: git-скіли плагінів не вмикати (комітить лише цей агент за `git-workflow`).';
  const helpersLine = cfg.helpers.length
    ? `Помічники (за потреби): ${cfg.helpers.map(([a, why]) => `\`${a}\` — ${why}`).join('; ')}.`
    : 'Помічники (за потреби): немає.';
  const notesLine = cfg.notes?.length ? `${cfg.notes.join(' ')}\n` : '';
  text += `\n${MARK}\n${skillsLine}\n${helpersLine}\n${notesLine}Скіли проєкту (\`.claude/skills/*\`) і CLAUDE.md важливіші за зовнішні; реєстр: \`docs/TOOLING.md\`.\n`;
  if (withFrontmatter) {
    text = text.replace(
      /^(---\r?\n[\s\S]*?)(\r?\n)skills:[^\n]*(\n {2}- [^\n]*)*(?=\r?\n---)/,
      '$1',
    );
    if (cfg.skills.length)
      text = text.replace(
        /^(---\r?\n[\s\S]*?)(\r?\n---)/,
        `$1\nskills:\n${cfg.skills.map((s) => `  - ${s}`).join('\n')}$2`,
      );
  }
  writeFileSync(p, text);
  changed.push(name);
}

// ---------- TOOLING.md ----------
const yesExt = inv.filter((r) => r.use === 'yes' && r.source !== 'project' && !r.needsApproval);
const maybe = inv.filter((r) => r.use === 'maybe');
const skip = inv.filter((r) => r.use === 'skip');
const AREAS = [
  'architecture',
  'backend',
  'database',
  'frontend',
  'ui-design',
  'accessibility',
  'i18n',
  'integrations',
  'android',
  'testing',
  'debugging',
  'code-review',
  'security',
  'performance',
  'devops',
  'docs',
  'git',
  'planning',
];
const label = (r) =>
  r.type === 'agent' ? `агент \`${r.invoke || r.name}\`` : `\`${r.invoke || r.name}\``;

let md = `# Реєстр зовнішніх скілів і агентів

Файл генерується з \`docs/tooling/inventory.json\` скриптами \`scripts/tooling-inventory.mjs\`, \`tooling-classify.mjs\`, \`tooling-registry.mjs\` (команда \`/wire-skills\`, можна запускати повторно). Не редагуй таблиці вручну: правила відбору лежать у \`scripts/tooling-classify.mjs\`.

Скіли проєкту (\`.claude/skills/*\`) і CLAUDE.md важливіші за зовнішні. Зовнішні скіли дають техніку, але не змінюють стек, структуру, доменні правила, тексти тривоги, формат комітів і процес перевірок. Комітить лише \`git-committer\`.

## Агенти проєкту

| Агент | Зовнішні скіли (завантажити через Skill, найкорисніші першими) | Помічники |
|---|---|---|
`;
for (const [agent, cfg] of Object.entries(AGENTS)) {
  md += `| \`${agent}\` | ${cfg.skills.length ? cfg.skills.map((s) => `\`${s}\``).join(', ') : '—'} | ${cfg.helpers.length ? cfg.helpers.map(([a, w]) => `\`${a}\` (${w})`).join('; ') : '—'} |\n`;
}

md += `\n## Область → що використовувати\n\n| Область | Увімкнено (yes) | За потреби (maybe) |\n|---|---|---|\n`;
for (const area of AREAS) {
  const y = yesExt.filter((r) => r.area === area).map(label);
  const m = maybe.filter((r) => r.area === area && !r.needsApproval).map(label);
  const projectItems = inv
    .filter((r) => r.source === 'project' && r.area === area && r.type === 'skill')
    .map((r) => `\`${r.name}\` (проєкт)`);
  md += `| ${area} | ${[...projectItems, ...y].join(', ') || '—'} | ${m.join(', ') || '—'} |\n`;
}

const pending = inv.filter((r) => r.needsApproval);
const used = [...new Set(Object.values(AGENTS).flatMap((a) => a.skills))];
md += `\n## Шляхи до скілів\n\nУ більшості агентів проєкту немає інструмента Skill (поле \`tools\` не змінюємо). Тоді агент читає \`SKILL.md\` через Read за шляхом нижче (абсолютні шляхи цієї машини; після оновлення плагінів запусти \`/wire-skills\` ще раз). Скіли без шляху вбудовані в Claude Code: їх завантажує тімлід і додає зміст у промпт агента.\n\n| Скіл | Шлях до SKILL.md |\n|---|---|\n`;
for (const n of used) {
  const r = findYes(n);
  const path = r.path ? r.path.replace(/^~/, process.env.HOME) : '';
  md += `| \`${n}\` | ${path ? `\`${path}\`` : 'вбудований (через тімліда)'} |\n`;
}

md += pending.length
  ? `\n## Чекають підтвердження людини\n\nНе вмикати автоматично (скрипти, git-дії, мережа); список і причини — у \`docs/QUESTIONS.md\`: ${pending.map((r) => `\`${r.invoke || r.name}\``).join(', ')}.\n`
  : `\n## Рішення людини\n\nДозволено (2026-12-01): ${inv
      .filter((r) => r.approvedBy)
      .map((r) => `\`${r.invoke || r.name}\` — ${r.approvedBy.replace(/^людина, [\d-]+: /, '')}`)
      .join('; ')}. Заборонено: ${inv
      .filter((r) => r.reason.startsWith('Заборонено людиною'))
      .map((r) => `\`${r.invoke || r.name}\``)
      .join(', ')}.\n`;

md += `\n## Рішення при конфліктах\n\n- \`test-driven-development\`: беремо \`superpowers:test-driven-development\`; особисті \`test-driven-development\` і \`tdd\` — дублікати, skip.\n- Рев'ю коду: проєктний \`code-review\` важливіший за \`engineering:code-review\`; зовнішній дає лише чекліст безпеки/продуктивності.\n- Архітектура: проєктний \`architecture\` важливіший; \`architecture-designer\` вужчий за тематикою (ADR), тож \`engineering:architecture\` і \`engineering:system-design\` лишаються у maybe.\n- \`api-and-interface-design\` (межі модулів, контракти) і \`api-design-principles\` (REST): обидва в \`architect\`; у \`developer\` лише \`api-design-principles\` (ліміт 8 скілів).\n- \`engineering:debug\` і \`superpowers:systematic-debugging\`: де схвалено systematic-debugging (\`developer\`, \`test-engineer\`), беремо його; \`engineering:debug\` лишається в інших агентів.\n- \`frontend-design\` (особистий і плагінний дубль) — maybe лише для адмінки; вигляд табло визначає прототип.\n- Скіли, що радять \`git commit\`/гілки (\`writing-plans\`, \`using-git-worktrees\`, \`finishing-a-development-branch\`), не вмикаються: комітить лише \`git-committer\`.\n`;

md += `\n## maybe (розглянуто, не прописано агентам)\n\n`;
for (const area of AREAS) {
  const m = maybe.filter((r) => r.area === area).map((r) => r.invoke || r.name);
  if (m.length) md += `- ${area}: ${m.join(', ')}\n`;
}

md += `\n## skip (розглянуто, не потрібні)\n\n`;
const groups = {};
for (const r of skip) {
  const g = r.source.startsWith('plugin:') ? r.source : r.source === 'user' ? 'особисті' : r.source;
  (groups[g] ??= []).push(
    `${r.type === 'agent' ? 'агент ' : r.type === 'command' ? '/' : ''}${r.name}`,
  );
}
for (const [g, names] of Object.entries(groups).sort())
  md += `- ${g} (${names.length}): ${names.join(', ')}\n`;
writeFileSync(join(root, 'docs/TOOLING.md'), md);

// ---------- QUESTIONS.md ----------
const qPath = join(root, 'docs/QUESTIONS.md');
const START = '<!-- tooling-approvals:start -->';
const END = '<!-- tooling-approvals:end -->';
const why = (r) => {
  const bits = [];
  if (r.hasScripts) bits.push('має скрипти або хуки');
  if (r.riskFlags.includes('network')) bits.push('команди мережі/завантаження коду');
  if (r.riskFlags.includes('destructive')) bits.push('видалення/примусові дії');
  if (r.riskFlags.includes('gitWrite') || r.area === 'git' || /commit|гілк/i.test(r.reason))
    bits.push('коміти/гілки/злиття');
  return bits.join(', ') || 'потребує перевірки';
};
const approved = inv.filter((r) => r.approvedBy);
const denied = inv.filter((r) => r.reason.startsWith('Заборонено людиною'));
let q;
if (pending.length) {
  q = `${START}\n- [ ] **Зовнішні скіли й агенти, що чекають підтвердження** (\`/wire-skills\`, ${new Date().toISOString().slice(0, 10)}). Автоматично НЕ вмикались. Напишіть, які дозволити (хоча б перегляньте теку з \`SKILL.md\` перед згодою):\n`;
  for (const r of pending)
    q += `  - \`${r.invoke || r.name}\` (${r.source}, \`${r.path}\`): ${r.reason.replace(/\s*\(Немає.*$/, '')} Підтвердження потрібне: ${why(r)}.\n`;
} else {
  q = `${START}\n- [x] Зовнішні скіли й агенти: усі рішення людини застосовано (реєстр \`docs/TOOLING.md\`). Дозволено: ${approved.map((r) => `\`${r.invoke || r.name}\` (${r.approvedBy.replace(/^людина, [\d-]+: /, '')})`).join('; ') || '—'}. Заборонено: ${denied.map((r) => `\`${r.invoke || r.name}\``).join(', ') || '—'}.\n`;
}
q += `${END}\n`;
let qt = existsSync(qPath) ? readFileSync(qPath, 'utf8') : '# Питання до людини\n';
const a = qt.indexOf(START),
  b = qt.indexOf(END);
if (a >= 0 && b > a) qt = qt.slice(0, a) + q.trimEnd() + qt.slice(b + END.length);
else qt = qt.replace(/\s+$/, '') + '\n\n' + q;
writeFileSync(qPath, qt);

console.log(
  `agents updated: ${changed.length}; yes ext: ${yesExt.length}; maybe: ${maybe.length}; skip: ${skip.length}; pending approval: ${pending.length}`,
);
