#!/usr/bin/env node
// Adds `area`, `use` (yes|maybe|skip), `reason` and `needsApproval` to docs/tooling/inventory.json.
// Rules live here (not hand-edited in the JSON) so a re-run after new installs is reproducible.
// Items that ship scripts/hooks, run network downloads, or commit/push/branch/delete/disable checks
// are never auto-enabled: intended `yes` is downgraded to `maybe` + needsApproval (see docs/QUESTIONS.md).
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const file = resolve(root, 'docs/tooling/inventory.json');
const inv = JSON.parse(readFileSync(file, 'utf8'));
// Names as the Skill / Agent tools see them in the current session (see docs/tooling/session-list.json).
const session = JSON.parse(readFileSync(resolve(root, 'docs/tooling/session-list.json'), 'utf8'));

function invokeName(r) {
  const plugin = r.source.startsWith('plugin:') ? r.source.slice(7) : null;
  const cands = new Set([r.name, plugin && `${plugin}:${r.name}`].filter(Boolean));
  // A plugin item must resolve to its prefixed name first, else it would hit a same-named user skill.
  if (plugin && session.some((s) => s.name === `${plugin}:${r.name}`)) return `${plugin}:${r.name}`;
  for (const s of session) {
    if (s.type !== (r.type === 'command' ? 'skill' : r.type)) continue;
    if (cands.has(s.name)) return s.name;
    if (s.alias && (cands.has(s.alias) || (plugin && cands.has(`${plugin}:${s.alias}`))))
      return s.name;
  }
  return null;
}

// key: "name" or "name@source" (source prefix match, e.g. "@plugin:engineering").
// value: [area, use, reason]
const R = {
  // --- backend
  'fastify-best-practices': [
    'backend',
    'yes',
    'Прямо про Fastify, Zod-схеми, хуки, WebSocket, pino — основа apps/server.',
  ],
  'nodejs-backend-patterns': [
    'backend',
    'yes',
    'Шаблони Node.js-бекенду: помилки, конфіг, graceful shutdown.',
  ],
  'api-and-interface-design': [
    'backend',
    'yes',
    'Дизайн REST-контрактів і меж модулів між адмінкою, сервером і плеєром.',
  ],
  'api-design-principles': [
    'backend',
    'yes',
    'Принципи REST (коди статусів, пагінація, помилки) для API адмінки.',
  ],
  // --- frontend
  'vercel-react-best-practices': [
    'frontend',
    'yes',
    'Продуктивність і шаблони React 18 для адмінки й плеєра.',
  ],
  'frontend-ui-engineering': [
    'frontend',
    'yes',
    'Доступні адаптивні React-компоненти без «AI-вигляду»; стан, макети.',
  ],
  'vercel-composition-patterns': [
    'frontend',
    'maybe',
    'Композиція React-компонентів; корисно, але частина порад про Next.js.',
  ],
  'frontend-design': [
    'frontend',
    'maybe',
    'Дизайн-напрям інтерфейсу; але вигляд табло фіксує прототип, тож лише для адмінки.',
  ],
  'frontend-design@plugin:frontend-design': [
    'frontend',
    'skip',
    'Дублікат user-скіла frontend-design.',
  ],
  // --- ui-design
  'design-audit': [
    'ui-design',
    'yes',
    'Систематичний візуальний аудит (ієрархія, відступи, типографіка) для ревʼю табло й адмінки.',
  ],
  'web-design-guidelines': [
    'ui-design',
    'yes',
    'Чекліст відповідності інтерфейсу веб-гайдлайнам, включно з a11y.',
  ],
  'ui-typography': ['ui-design', 'yes', 'Типографіка: розмір і читабельність з 5 м на 43" екрані.'],
  'ui-ux-pro-max': [
    'ui-design',
    'yes',
    'Бази палітр, шрифтів і UX-правил для адмінки й тем табло.',
  ],
  'bencium-controlled-ux-designer': [
    'ui-design',
    'maybe',
    'Доступний UX з уточненням рішень у людини; корисно для адмінки.',
  ],
  'design-critique@plugin:design': [
    'ui-design',
    'maybe',
    'Структурований дизайн-критик для скріншотів.',
  ],
  'design-system@plugin:design': [
    'ui-design',
    'maybe',
    'Токени й консистентність CSS-змінних між трьома темами.',
  ],
  'ux-copy@plugin:design': [
    'ui-design',
    'maybe',
    'Тексти інтерфейсу адмінки (мікрокопія українською).',
  ],
  'image-to-code': [
    'ui-design',
    'maybe',
    'Відтворення макета за зображенням; можна для звірки з прототипом.',
  ],
  // --- accessibility
  'accessibility-review@plugin:design': [
    'accessibility',
    'yes',
    "WCAG 2.1 AA рев'ю дизайну й коду.",
  ],
  // --- android
  'mobile-android-design': [
    'android',
    'yes',
    'Android-інтерфейси й Material-практики для apps/android.',
  ],
  // --- testing
  'playwright-best-practices': ['testing', 'yes', 'Стабільні Playwright e2e для адмінки й табло.'],
  'playwright-cli': ['testing', 'maybe', 'Керування браузером з CLI для ручної перевірки UI.'],
  'webapp-testing': [
    'testing',
    'maybe',
    'Playwright-тулкіт зі скриптами для перевірки локального вебдодатку.',
  ],
  'test-driven-development@plugin:superpowers': [
    'testing',
    'yes',
    'Дисципліна red-green-refactor, що збігається з правилом «спочатку тест».',
  ],
  'testing-strategy@plugin:engineering': [
    'testing',
    'yes',
    'Стратегія тестів: пірамида, що саме покривати.',
  ],
  'pr-test-analyzer@plugin:pr-review-toolkit': [
    'testing',
    'maybe',
    'Агент: оцінює якість покриття тестами в діфі.',
  ],
  'test-driven-development@user': [
    'testing',
    'skip',
    'Дублікат superpowers:test-driven-development.',
  ],
  'tdd@user': ['testing', 'skip', 'Дублікат superpowers:test-driven-development.'],
  // --- debugging
  'systematic-debugging@plugin:superpowers': [
    'debugging',
    'yes',
    'Метод пошуку першопричини перед виправленням.',
  ],
  'debug@plugin:engineering': ['debugging', 'yes', 'Структурована діагностика багів.'],
  // --- code-review
  'requesting-code-review@plugin:superpowers': [
    'code-review',
    'yes',
    "Як просити рев'ю після завдання; узгоджується з циклом завдання.",
  ],
  'receiving-code-review@plugin:superpowers': [
    'code-review',
    'yes',
    "Як приймати й перевіряти знахідки рев'ю, не виконуючи сліпо.",
  ],
  'code-review@plugin:engineering': [
    'code-review',
    'yes',
    "Рев'ю безпеки, продуктивності й коректності.",
  ],
  'silent-failure-hunter@plugin:pr-review-toolkit': [
    'code-review',
    'yes',
    'Агент: шукає проковтнуті помилки — критично для WS/офлайн/alerts.',
  ],
  'type-design-analyzer@plugin:pr-review-toolkit': [
    'code-review',
    'maybe',
    "Агент: рев'ю TypeScript-типів.",
  ],
  'comment-analyzer@plugin:pr-review-toolkit': [
    'code-review',
    'maybe',
    'Агент: перевіряє коментарі на застарілість.',
  ],
  'code-reviewer@plugin:pr-review-toolkit': [
    'code-review',
    'maybe',
    "Агент: загальне рев'ю; дублює code-reviewer проєкту.",
  ],
  'code-reviewer@plugin:feature-dev': [
    'code-review',
    'maybe',
    "Агент: рев'ю; дублює code-reviewer проєкту.",
  ],
  'code-simplifier@plugin:pr-review-toolkit': [
    'code-review',
    'maybe',
    'Агент: спрощення коду після завдання.',
  ],
  'code-simplifier@plugin:code-simplifier': [
    'code-review',
    'maybe',
    'Агент: спрощення коду після завдання.',
  ],
  'simplify@session': [
    'code-review',
    'maybe',
    'Вбудований скіл: правки коду, тільки на прохання тімліда.',
  ],
  'security-review@session': [
    'security',
    'yes',
    "Вбудований рев'ю безпеки змін гілки (тільки читання).",
  ],
  // --- security
  'threat-model@plugin:claude-security': [
    'security',
    'yes',
    'Модель загроз для auth, alerts-API, черги.',
  ],
  'attack-surface-analysis@plugin:claude-security': [
    'security',
    'maybe',
    'Аналіз поверхні атаки перед Milestone безпеки.',
  ],
  'security-auditor@plugin:code-modernization': [
    'security',
    'maybe',
    'Агент: OWASP/CWE-аудит; дублює security-auditor проєкту.',
  ],
  // --- architecture
  'architecture-designer': ['architecture', 'yes', 'ADR, діаграми й компроміси для нових модулів.'],
  'architecture@plugin:engineering': [
    'architecture',
    'maybe',
    'ADR-шаблон; дублює architecture-designer.',
  ],
  'system-design@plugin:engineering': [
    'architecture',
    'maybe',
    'Проєктування системи (WS, офлайн, черга).',
  ],
  'architecture-critic@plugin:code-modernization': [
    'architecture',
    'maybe',
    "Агент: адверсарне рев'ю архітектури на надмірне ускладнення.",
  ],
  'code-architect@plugin:feature-dev': [
    'architecture',
    'maybe',
    'Агент: проєктує архітектуру фічі.',
  ],
  'code-explorer@plugin:feature-dev': [
    'architecture',
    'maybe',
    'Агент: розбір існуючого коду перед змінами.',
  ],
  // --- performance
  'web-perf': [
    'performance',
    'yes',
    'Аудит веб-продуктивності (Core Web Vitals, бандл) для плеєра на приставці.',
  ],
  // --- devops
  'deploy-checklist@plugin:engineering': ['devops', 'yes', 'Чекліст перед деплоєм на VPS.'],
  'incident-response@plugin:engineering': [
    'devops',
    'maybe',
    'Шаблон реагування на інциденти для прод-табло.',
  ],
  // --- docs
  'documentation@plugin:engineering': ['docs', 'yes', 'Написання README, інструкцій і ранбуків.'],
  'doc-coauthoring': ['docs', 'maybe', 'Сумісне написання документів (інструкції реєстратури).'],
  'writing-guidelines': ['docs', 'maybe', 'Стиль технічного тексту.'],
  'claude-md-improver@plugin:claude-md-management': [
    'docs',
    'maybe',
    'Аудит CLAUDE.md; змінює файл, тільки за прохання.',
  ],
  'revise-claude-md@plugin:claude-md-management': [
    'docs',
    'skip',
    'Переписує CLAUDE.md — це роблять лише за рішенням людини.',
  ],
  // --- git
  'finishing-a-development-branch@plugin:superpowers': [
    'git',
    'maybe',
    'Злиття/PR гілки; конфліктує з git-committer.',
  ],
  'using-git-worktrees@plugin:superpowers': [
    'git',
    'maybe',
    'Створює worktree і гілки; не поєднується з процесом гілок днів.',
  ],
  'commit@plugin:commit-commands': ['git', 'skip', 'Комітить — це лише git-committer.'],
  'commit-push-pr@plugin:commit-commands': [
    'git',
    'skip',
    'Комітить і пушить — це лише git-committer.',
  ],
  'clean_gone@plugin:commit-commands': [
    'git',
    'skip',
    'Видаляє гілки; тільки через git-committer.',
  ],
  // --- planning
  'writing-plans@plugin:superpowers': [
    'planning',
    'yes',
    'Як розбивати завдання на кроки; допоміжний для docs/PLAN.md.',
  ],
  'verification-before-completion@plugin:superpowers': [
    'planning',
    'yes',
    'Не заявляти «готово» без запуску перевірок — правило 7 з CLAUDE.md.',
  ],
  'dispatching-parallel-agents@plugin:superpowers': [
    'planning',
    'yes',
    'Паралельні незалежні завдання між агентами.',
  ],
  'brainstorming@plugin:superpowers': [
    'planning',
    'maybe',
    'Брейншторм перед новим модулем; має скрипти.',
  ],
  'executing-plans@plugin:superpowers': [
    'planning',
    'maybe',
    'Виконання плану; конкурує з циклом PLAN.md.',
  ],
  'subagent-driven-development@plugin:superpowers': [
    'planning',
    'maybe',
    'Субагентна розробка; дублює процес тімліда.',
  ],
  'using-superpowers@plugin:superpowers': [
    'planning',
    'skip',
    "Вступний скіл, вже ін'єктується системою.",
  ],
  'diagnosing-superpowers@plugin:superpowers': ['planning', 'skip', 'Діагностика самого плагіна.'],
  'tech-debt@plugin:engineering': ['planning', 'maybe', 'Облік техборгу для Milestone.'],
  // --- integrations / api
  'claude-api': ['integrations', 'skip', 'Про Claude API; МедТабло не викликає LLM.'],
  // --- user-level playwright agent-ish
  'webapp-testing@user': [
    'testing',
    'maybe',
    'Playwright-тулкіт зі скриптами для перевірки локального вебдодатку.',
  ],
};

// Project-owned items: always yes (highest priority).
const projectArea = {
  'accessibility-auditor': 'accessibility',
  'android-developer': 'android',
  architect: 'architecture',
  'code-reviewer': 'code-review',
  'database-engineer': 'database',
  developer: 'backend',
  'devops-engineer': 'devops',
  'git-committer': 'git',
  'i18n-specialist': 'i18n',
  'integrations-engineer': 'integrations',
  'performance-engineer': 'performance',
  'product-owner': 'planning',
  'security-auditor': 'security',
  'technical-writer': 'docs',
  'test-engineer': 'testing',
  'ui-designer': 'ui-design',
  accessibility: 'accessibility',
  'android-tv': 'android',
  architecture: 'architecture',
  'code-review': 'code-review',
  database: 'database',
  devops: 'devops',
  documentation: 'docs',
  'feature-dev': 'backend',
  'git-workflow': 'git',
  i18n: 'i18n',
  integrations: 'integrations',
  performance: 'performance',
  security: 'security',
  testing: 'testing',
  'ui-design': 'ui-design',
};

// Whole-plugin / name-pattern skips with a reason.
const SKIP_RULES = [
  [(r) => /^plugin:(unity)$/.test(r.source), 'Ігрові рушії (Unity) не стосуються проєкту.'],
  [
    (r) => /^plugin:zoom-plugin$/.test(r.source) || /^zoom-plugin:/.test(r.name),
    "Відеозв'язок Zoom не стосується проєкту.",
  ],
  [
    (r) =>
      /^plugin:(searchfit-seo)$/.test(r.source) ||
      /^searchfit-seo:/.test(r.name) ||
      /^(bencium-aeo)$/.test(r.name),
    'SEO/маркетинг: табло не є публічним сайтом.',
  ],
  [
    (r) => /^plugin:(brightdata-plugin)$/.test(r.source) || /^brightdata-plugin:/.test(r.name),
    'Скрейпінг і дані з вебу не стосуються проєкту.',
  ],
  [
    (r) =>
      /^plugin:(claude-for-manufacturing|math-olympiad|math-proof|cwc-makers|champion-kit|receipts|session-report|ralph-loop|example-plugin)$/.test(
        r.source,
      ),
    'Тематика поза проєктом (виробництво, математика, хардвер, службове).',
  ],
  [
    (r) => /^plugin:(discord|imessage|telegram|asana)$/.test(r.source),
    'Месенджери/трекери поза проєктом.',
  ],
  [
    (r) =>
      /^plugin:(product-tracking-skills)$/.test(r.source) ||
      /^product-tracking-skills:/.test(r.name),
    'Продуктова аналітика заборонена: жодних даних про відвідувачів.',
  ],
  [
    (r) => /^plugin:(figma)$/.test(r.source) || /^figma:/.test(r.name),
    'Немає Figma-макетів; джерело дизайну — прототип.',
  ],
  [
    (r) =>
      /^plugin:(design)$/.test(r.source) &&
      /design-handoff|research-synthesis|user-research/.test(r.name),
    'UX-дослідження й хендофф не потрібні (немає дизайнерів/респондентів).',
  ],
  [
    (r) => /^plugin:(engineering)$/.test(r.source) && /standup/.test(r.name),
    'Стендапи не потрібні для автономної роботи.',
  ],
  [
    (r) => /^plugin:(desktop-commander)$/.test(r.source) || /^desktop-commander:/.test(r.name),
    'Керування ПК/Obsidian не стосується коду.',
  ],
  [
    (r) =>
      /^plugin:(eddyter|mcp-server-dev|mcp-tunnels|agent-sdk-dev|cloud?flare)/.test(r.source) ||
      /^eddyter:/.test(r.name),
    'MCP/редактор Eddyter/Agent SDK поза стеком проєкту.',
  ],
  [
    (r) => /^plugin:(code-modernization)$/.test(r.source) || /^code-modernization:/.test(r.name),
    'Міграція легасі; МедТабло — новий проєкт.',
  ],
  [
    (r) =>
      /^plugin:(plugin-dev|hookify|skill-creator|claude-code-setup|playground|project-artifact|claude-security)$/.test(
        r.source,
      ),
    'Інструменти розробки плагінів/хуків/безпекових сканів — не для коду продукту.',
  ],
  [(r) => /^plugin:(frontend-design)$/.test(r.source), 'Дублікат user-скіла frontend-design.'],
  [
    (r) =>
      /^(azure|cloudflare|convex|firebase|flutter|expo|clerk|better-auth|vercel-cli|deploy-to-vercel|vercel-optimize|vercel-react-native|vercel-react-view|golang|unity|xcode|mobile-ios|nx-|turborepo|airunway|eu-ai-act|durable-objects|lark|momentic|turnstile|migrate-to-shoehorn|opentui)/.test(
        r.name,
      ),
    'Інша платформа/стек, не Fastify/React/Prisma/Kotlin.',
  ],
  [
    (r) =>
      /^(algorithmic-art|banner-design|brand|brand-guidelines|canvas-design|slack-gif-creator|theme-factory|internal-comms|insurgent-campaign|hungarian-humanizer|relationship-design|negentropy-lens|renaissance-architecture|human-architect-mindset|vanity-engineering-review|discernment-nudge|adaptive-communication|Agentic UX Design)/.test(
        r.name,
      ),
    'Маркетинг/мистецтво/філософські скіли поза задачами проєкту.',
  ],
  [
    (r) =>
      /^(pdf|docx|pptx|xlsx|slides|google-workspace|morning|import-memory|deep-research|built-in-browser|chrome-browser|computer-use|docs|academy-guide|agentmemory-rest-api|mcp-builder|prototype|ponytail|implement|shadcn|gsap-|bencium-impact|bencium-innovative|bencium-code|ui-styling|web-artifacts-builder|dataviz|artifact-|design$)/.test(
        r.name,
      ),
    'Офісні/браузерні/загальні утиліти або стилі, що не потрібні для цього стеку.',
  ],
  [
    (r) => r.source === 'session' || /^plugin:skill-creator$/.test(r.source),
    'Вбудований/службовий скіл Claude Code без стосунку до коду продукту.',
  ],
  [
    (r) => r.type === 'command' && /^plugin:/.test(r.source),
    'Команда плагіна (не скіл) — тімлід викликає лише команди проєкту.',
  ],
  [
    (r) =>
      r.type === 'agent' &&
      /^(analyzer|comparator|grader|fork-verifier-agent|vision-probe-agent|claude|Explore|Plan|general-purpose|claude-code-guide|statusline-setup|repo-scout|conversation-analyzer|agent-creator|plugin-validator|skill-reviewer|math-.*|agent-sdk-verifier-.*|attack-surface-.*|scan-.*|patch-.*|finding-explainer|claude-security|explore|business-rules-extractor|legacy-analyst|scaffolder|uplift-migrator|version-delta-analyst|test-engineer|competitor-analyzer|content-strategist|seo-auditor|tracking-watchdog)$/.test(
        r.name,
      ) &&
      !/^project$/.test(r.source),
    'Службовий або предметно сторонній агент.',
  ],
];

function lookup(r) {
  const keys = [
    `${r.name}@${r.source}`,
    ...(r.source.startsWith('plugin:') ? [`${r.name}@plugin:${r.source.slice(7)}`] : []),
    `${r.name}@${r.source === 'user' ? 'user' : ''}`,
    r.name,
  ];
  for (const k of keys) if (R[k]) return R[k];
  // prefix form "name@plugin:xxx" is stored with full source
  return null;
}

// Skills whose own workflow tells the agent to commit/branch (checked by reading the text).
const FORCE_APPROVAL = new Set([
  'writing-plans@plugin:superpowers',
  'using-git-worktrees@plugin:superpowers',
]);

// Human decisions (docs/QUESTIONS.md, answers of 2026-12-01). They override the safety downgrade below.
const HUMAN_APPROVED = {
  'systematic-debugging@plugin:superpowers': 'developer, test-engineer',
  'webapp-testing@user': 'test-engineer, ui-designer',
  'api-design-principles@user': 'architect, developer',
  'ui-ux-pro-max@user':
    'тільки ui-designer, лише як довідник (без скриптів встановлення/видалення)',
};
const HUMAN_DENIED = {
  'brainstorming@plugin:superpowers': 'План уже є (docs/PLAN.md).',
  'writing-plans@plugin:superpowers': 'План уже є (docs/PLAN.md).',
  'finishing-a-development-branch@plugin:superpowers': 'Конфлікт з git-committer і гілками днів.',
  'using-git-worktrees@plugin:superpowers': 'Конфлікт з git-committer і гілками днів.',
};

const unmatched = [];
for (const r of inv.items) {
  let c;
  if (r.source === 'project') {
    const area = projectArea[r.name] || 'planning';
    c = [area, 'yes', 'Власний елемент проєкту — вищий пріоритет за зовнішні.'];
  } else if ((c = lookup(r))) {
    // explicit rule
  } else {
    const skip = SKIP_RULES.find(([fn]) => fn(r));
    if (skip) c = ['n/a', 'skip', skip[1]];
    else {
      c = ['n/a', 'skip', 'Не стосується стеку чи задач МедТабло.'];
      unmatched.push(`${r.type}:${r.name}@${r.source}`);
    }
  }
  [r.area, r.use, r.reason] = c;
  r.invoke = r.source === 'project' ? r.name : invokeName(r);
  if (r.source !== 'project' && r.use === 'yes' && !r.invoke) {
    r.use = 'maybe';
    r.reason += ' (Немає у списку скілів цієї сесії: спершу перезапустити Claude Code.)';
  }
  // Safety: do not auto-enable anything that ships scripts/hooks, downloads and runs code,
  // or commits/pushes/branches/deletes/disables checks.
  const sensitive =
    r.hasScripts || r.riskFlags.includes('network') || r.riskFlags.includes('destructive');
  const gitly =
    (r.riskFlags.includes('gitWrite') && r.type !== 'skill') ||
    FORCE_APPROVAL.has(`${r.name}@${r.source}`);
  if (r.source !== 'project' && r.use === 'yes' && (sensitive || gitly)) {
    r.use = 'maybe';
    r.needsApproval = true;
  } else if (r.source !== 'project' && r.use === 'maybe' && (sensitive || gitly)) {
    r.needsApproval = true;
  } else if (r.source !== 'project' && r.area === 'git' && r.use !== 'skip') {
    r.needsApproval = true;
  } else delete r.needsApproval;

  const key = `${r.name}@${r.source}`;
  if (HUMAN_APPROVED[key]) {
    r.use = 'yes';
    r.approvedBy = `людина, 2026-12-01: ${HUMAN_APPROVED[key]}`;
    delete r.needsApproval;
  } else if (HUMAN_DENIED[key]) {
    r.use = 'skip';
    r.reason = `Заборонено людиною (2026-12-01): ${HUMAN_DENIED[key]}`;
    delete r.needsApproval;
  }
}

writeFileSync(file, JSON.stringify(inv, null, 2) + '\n');
const tally = {};
for (const r of inv.items) tally[r.use] = (tally[r.use] || 0) + 1;
console.log('classified', inv.items.length, tally);
console.log(
  'needsApproval:',
  inv.items
    .filter((r) => r.needsApproval)
    .map((r) => `${r.name}@${r.source}`)
    .join(', '),
);
console.log('default-skip (no rule matched):', unmatched.length);
if (process.argv.includes('--show-unmatched')) console.log(unmatched.join(' '));
