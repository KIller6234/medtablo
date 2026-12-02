# Реєстр зовнішніх скілів і агентів

Файл генерується з `docs/tooling/inventory.json` скриптами `scripts/tooling-inventory.mjs`, `tooling-classify.mjs`, `tooling-registry.mjs` (команда `/wire-skills`, можна запускати повторно). Не редагуй таблиці вручну: правила відбору лежать у `scripts/tooling-classify.mjs`.

Скіли проєкту (`.claude/skills/*`) і CLAUDE.md важливіші за зовнішні. Зовнішні скіли дають техніку, але не змінюють стек, структуру, доменні правила, тексти тривоги, формат комітів і процес перевірок. Комітить лише `git-committer`.

## Агенти проєкту

| Агент | Зовнішні скіли (завантажити через Skill, найкорисніші першими) | Помічники |
|---|---|---|
| `architect` | `architecture-designer`, `api-and-interface-design`, `api-design-principles` | `code-modernization:architecture-critic` (незалежне адверсарне рев'ю запропонованої архітектури (maybe)) |
| `developer` | `fastify`, `nodejs-backend-patterns`, `api-design-principles`, `react-best-practices`, `frontend-ui-engineering`, `superpowers:test-driven-development`, `superpowers:systematic-debugging`, `superpowers:verification-before-completion` | — |
| `database-engineer` | `nodejs-backend-patterns`, `engineering:testing-strategy` | — |
| `ui-designer` | `design-audit`, `web-design-guidelines`, `typography`, `frontend-ui-engineering`, `design:accessibility-review`, `webapp-testing`, `ui-ux-pro-max` | — |
| `i18n-specialist` | `superpowers:test-driven-development`, `typography` | — |
| `integrations-engineer` | `api-and-interface-design`, `nodejs-backend-patterns`, `fastify`, `superpowers:test-driven-development`, `engineering:debug` | — |
| `android-developer` | `mobile-android-design`, `superpowers:test-driven-development`, `engineering:debug`, `superpowers:verification-before-completion` | — |
| `devops-engineer` | `engineering:deploy-checklist`, `nodejs-backend-patterns` | — |
| `technical-writer` | `engineering:documentation` | — |
| `code-reviewer` | `engineering:code-review`, `superpowers:receiving-code-review`, `superpowers:requesting-code-review`, `react-best-practices`, `fastify` | — |
| `test-engineer` | `playwright-best-practices`, `webapp-testing`, `superpowers:test-driven-development`, `engineering:testing-strategy`, `superpowers:systematic-debugging`, `superpowers:verification-before-completion` | — |
| `security-auditor` | `security-review`, `engineering:code-review` | `code-modernization:security-auditor` (додатковий OWASP/CWE-прохід перед Milestone (maybe)) |
| `performance-engineer` | `web-perf`, `react-best-practices`, `engineering:debug` | — |
| `accessibility-auditor` | `design:accessibility-review`, `web-design-guidelines`, `frontend-ui-engineering`, `design-audit` | — |
| `product-owner` | `superpowers:verification-before-completion` | — |
| `git-committer` | — | — |

## Область → що використовувати

| Область | Увімкнено (yes) | За потреби (maybe) |
|---|---|---|
| architecture | `architecture` (проєкт), `architecture-designer` | агент `code-modernization:architecture-critic`, `engineering:architecture`, `engineering:system-design`, агент `code-architect`, агент `code-explorer` |
| backend | `feature-dev` (проєкт), `api-and-interface-design`, `api-design-principles`, `fastify`, `nodejs-backend-patterns` | — |
| database | `database` (проєкт) | — |
| frontend | `frontend-ui-engineering`, `react-best-practices` | `frontend-design`, `composition-patterns` |
| ui-design | `ui-design` (проєкт), `design-audit`, `typography`, `ui-ux-pro-max`, `web-design-guidelines` | `design:design-critique`, `design:design-system`, `design:ux-copy`, `bencium-controlled-ux-designer`, `image-to-code` |
| accessibility | `accessibility` (проєкт), `design:accessibility-review` | — |
| i18n | `i18n` (проєкт) | — |
| integrations | `integrations` (проєкт) | — |
| android | `android-tv` (проєкт), `mobile-android-design` | — |
| testing | `testing` (проєкт), `engineering:testing-strategy`, `superpowers:test-driven-development`, `playwright-best-practices`, `webapp-testing` | агент `pr-test-analyzer`, `playwright-cli` |
| debugging | `engineering:debug`, `superpowers:systematic-debugging` | — |
| code-review | `code-review` (проєкт), `engineering:code-review`, `superpowers:receiving-code-review`, `superpowers:requesting-code-review` | агент `code-simplifier`, агент `code-reviewer`, агент `code-reviewer`, агент `code-simplifier`, агент `comment-analyzer`, агент `silent-failure-hunter`, агент `type-design-analyzer`, `simplify` |
| security | `security` (проєкт), `security-review` | `attack-surface-analysis`, `threat-model`, агент `code-modernization:security-auditor` |
| performance | `performance` (проєкт), `web-perf` | — |
| devops | `devops` (проєкт), `engineering:deploy-checklist` | `engineering:incident-response` |
| docs | `documentation` (проєкт), `engineering:documentation` | `claude-md-improver`, `doc-coauthoring`, `writing-guidelines` |
| git | `git-workflow` (проєкт) | — |
| planning | `superpowers:dispatching-parallel-agents`, `superpowers:verification-before-completion` | `engineering:tech-debt`, `superpowers:executing-plans`, `superpowers:subagent-driven-development` |

## Шляхи до скілів

У більшості агентів проєкту немає інструмента Skill (поле `tools` не змінюємо). Тоді агент читає `SKILL.md` через Read за шляхом нижче (абсолютні шляхи цієї машини; після оновлення плагінів запусти `/wire-skills` ще раз). Скіли без шляху вбудовані в Claude Code: їх завантажує тімлід і додає зміст у промпт агента.

| Скіл | Шлях до SKILL.md |
|---|---|
| `architecture-designer` | `/home/yusig/.claude/skills/architecture-designer/SKILL.md` |
| `api-and-interface-design` | `/home/yusig/.claude/skills/api-and-interface-design/SKILL.md` |
| `api-design-principles` | `/home/yusig/.claude/skills/api-design-principles/SKILL.md` |
| `fastify` | `/home/yusig/.claude/skills/fastify/SKILL.md` |
| `nodejs-backend-patterns` | `/home/yusig/.claude/skills/nodejs-backend-patterns/SKILL.md` |
| `react-best-practices` | `/home/yusig/.claude/skills/react-best-practices/SKILL.md` |
| `frontend-ui-engineering` | `/home/yusig/.claude/skills/frontend-ui-engineering/SKILL.md` |
| `superpowers:test-driven-development` | `/home/yusig/.claude/plugins/synced/024682b7-51a4-4856-b8a3-6b8ea20b0cbd_2b6bb7b0-5d43-4c58-8ca9-8a632956aeec/6ba53849-2ee0-4cf0-957e-31c122ea1dd1/skills/test-driven-development/SKILL.md` |
| `superpowers:systematic-debugging` | `/home/yusig/.claude/plugins/synced/024682b7-51a4-4856-b8a3-6b8ea20b0cbd_2b6bb7b0-5d43-4c58-8ca9-8a632956aeec/6ba53849-2ee0-4cf0-957e-31c122ea1dd1/skills/systematic-debugging/SKILL.md` |
| `superpowers:verification-before-completion` | `/home/yusig/.claude/plugins/synced/024682b7-51a4-4856-b8a3-6b8ea20b0cbd_2b6bb7b0-5d43-4c58-8ca9-8a632956aeec/6ba53849-2ee0-4cf0-957e-31c122ea1dd1/skills/verification-before-completion/SKILL.md` |
| `engineering:testing-strategy` | `/home/yusig/.claude/plugins/synced/024682b7-51a4-4856-b8a3-6b8ea20b0cbd_2b6bb7b0-5d43-4c58-8ca9-8a632956aeec/2da0c8d9-1e96-4394-b0f4-3249613186f8/skills/testing-strategy/SKILL.md` |
| `design-audit` | `/home/yusig/.claude/skills/design-audit/SKILL.md` |
| `web-design-guidelines` | `/home/yusig/.claude/skills/web-design-guidelines/SKILL.md` |
| `typography` | `/home/yusig/.claude/skills/typography/SKILL.md` |
| `design:accessibility-review` | `/home/yusig/.claude/plugins/synced/024682b7-51a4-4856-b8a3-6b8ea20b0cbd_2b6bb7b0-5d43-4c58-8ca9-8a632956aeec/afe29730-8d0c-470c-801a-a52a510c0510/skills/accessibility-review/SKILL.md` |
| `webapp-testing` | `/home/yusig/.claude/skills/webapp-testing/SKILL.md` |
| `ui-ux-pro-max` | `/home/yusig/.claude/skills/ui-ux-pro-max/SKILL.md` |
| `engineering:debug` | `/home/yusig/.claude/plugins/synced/024682b7-51a4-4856-b8a3-6b8ea20b0cbd_2b6bb7b0-5d43-4c58-8ca9-8a632956aeec/2da0c8d9-1e96-4394-b0f4-3249613186f8/skills/debug/SKILL.md` |
| `mobile-android-design` | `/home/yusig/.claude/skills/mobile-android-design/SKILL.md` |
| `engineering:deploy-checklist` | `/home/yusig/.claude/plugins/synced/024682b7-51a4-4856-b8a3-6b8ea20b0cbd_2b6bb7b0-5d43-4c58-8ca9-8a632956aeec/2da0c8d9-1e96-4394-b0f4-3249613186f8/skills/deploy-checklist/SKILL.md` |
| `engineering:documentation` | `/home/yusig/.claude/plugins/synced/024682b7-51a4-4856-b8a3-6b8ea20b0cbd_2b6bb7b0-5d43-4c58-8ca9-8a632956aeec/2da0c8d9-1e96-4394-b0f4-3249613186f8/skills/documentation/SKILL.md` |
| `engineering:code-review` | `/home/yusig/.claude/plugins/synced/024682b7-51a4-4856-b8a3-6b8ea20b0cbd_2b6bb7b0-5d43-4c58-8ca9-8a632956aeec/2da0c8d9-1e96-4394-b0f4-3249613186f8/skills/code-review/SKILL.md` |
| `superpowers:receiving-code-review` | `/home/yusig/.claude/plugins/synced/024682b7-51a4-4856-b8a3-6b8ea20b0cbd_2b6bb7b0-5d43-4c58-8ca9-8a632956aeec/6ba53849-2ee0-4cf0-957e-31c122ea1dd1/skills/receiving-code-review/SKILL.md` |
| `superpowers:requesting-code-review` | `/home/yusig/.claude/plugins/synced/024682b7-51a4-4856-b8a3-6b8ea20b0cbd_2b6bb7b0-5d43-4c58-8ca9-8a632956aeec/6ba53849-2ee0-4cf0-957e-31c122ea1dd1/skills/requesting-code-review/SKILL.md` |
| `playwright-best-practices` | `/home/yusig/.claude/skills/playwright-best-practices/SKILL.md` |
| `security-review` | вбудований (через тімліда) |
| `web-perf` | `/home/yusig/.claude/skills/web-perf/SKILL.md` |

## Рішення людини

Дозволено (2026-12-01): `superpowers:systematic-debugging` — developer, test-engineer; `api-design-principles` — architect, developer; `ui-ux-pro-max` — тільки ui-designer, лише як довідник (без скриптів встановлення/видалення); `webapp-testing` — test-engineer, ui-designer. Заборонено: `superpowers:brainstorming`, `superpowers:finishing-a-development-branch`, `superpowers:using-git-worktrees`, `superpowers:writing-plans`.

## Рішення при конфліктах

- `test-driven-development`: беремо `superpowers:test-driven-development`; особисті `test-driven-development` і `tdd` — дублікати, skip.
- Рев'ю коду: проєктний `code-review` важливіший за `engineering:code-review`; зовнішній дає лише чекліст безпеки/продуктивності.
- Архітектура: проєктний `architecture` важливіший; `architecture-designer` вужчий за тематикою (ADR), тож `engineering:architecture` і `engineering:system-design` лишаються у maybe.
- `api-and-interface-design` (межі модулів, контракти) і `api-design-principles` (REST): обидва в `architect`; у `developer` лише `api-design-principles` (ліміт 8 скілів).
- `engineering:debug` і `superpowers:systematic-debugging`: де схвалено systematic-debugging (`developer`, `test-engineer`), беремо його; `engineering:debug` лишається в інших агентів.
- `frontend-design` (особистий і плагінний дубль) — maybe лише для адмінки; вигляд табло визначає прототип.
- Скіли, що радять `git commit`/гілки (`writing-plans`, `using-git-worktrees`, `finishing-a-development-branch`), не вмикаються: комітить лише `git-committer`.

## maybe (розглянуто, не прописано агентам)

- architecture: code-modernization:architecture-critic, engineering:architecture, engineering:system-design, code-architect, code-explorer
- frontend: frontend-design, composition-patterns
- ui-design: design:design-critique, design:design-system, design:ux-copy, bencium-controlled-ux-designer, image-to-code
- testing: pr-test-analyzer, playwright-cli
- code-review: code-simplifier, code-reviewer, code-reviewer, code-simplifier, comment-analyzer, silent-failure-hunter, type-design-analyzer, simplify
- security: attack-surface-analysis, threat-model, code-modernization:security-auditor
- devops: engineering:incident-response
- docs: claude-md-improver, doc-coauthoring, writing-guidelines
- planning: engineering:tech-debt, superpowers:executing-plans, superpowers:subagent-driven-development

## skip (розглянуто, не потрібні)

- plugin:agent-sdk-dev (3): агент agent-sdk-verifier-py, агент agent-sdk-verifier-ts, /new-sdk-app
- plugin:asana (1): /asana-setup
- plugin:brightdata-plugin (21): agent-onboarding, brand-listening, brd-browser-debug, bright-data-best-practices, bright-data-mcp, brightdata-cli, brightdata-proxy, brightdata-sdk, brightdata-sdk-js, competitive-intel, data-feeds, design-mirror, discover-api, live-research, price-comparison, rag-pipeline, scrape, scraper-builder, scraper-studio, search, seo-audit
- plugin:champion-kit (8): агент repo-scout, climb, faq, hackathon, maturity, office-hours, patterns, routines
- plugin:claude-code-setup (1): claude-automation-recommender
- plugin:claude-for-manufacturing (17): breakdown-diagnosis, breakdown-to-next-report, custom-connector, customer-inquiry-intake, daily-production-report, data-consolidate, design-space-explore, inspection-to-capa, morning-plant-pulse, ncr-writeup, onboarding, quote-build, rfq-to-quote, root-cause-capa, supplier-escape-to-alternate-source, supplier-quote-request, trade-study-report
- plugin:claude-md-management (1): /revise-claude-md
- plugin:claude-security (21): агент attack-surface-redactor, агент attack-surface-stage, агент attack-surface-verifier, агент claude-security, агент explore, агент finding-explainer, агент patch-generator, агент patch-verifier, агент scan-component-researcher, агент scan-context, агент scan-inventory, агент scan-loader, агент scan-path-checker, агент scan-redactor, агент scan-researcher, агент scan-sheet-researcher, агент scan-verifier, ci-review, claude-security, hosted, install-cli
- plugin:code-modernization (19): агент business-rules-extractor, агент legacy-analyst, агент scaffolder, агент test-engineer, агент uplift-migrator, агент version-delta-analyst, /modernize, /modernize-assess, /modernize-brief, /modernize-extract-rules, /modernize-harden, /modernize-map, /modernize-preflight, /modernize-reimagine, /modernize-review, /modernize-status, /modernize-transform, /modernize-uplift, /modernize-verify
- plugin:code-review (1): /code-review
- plugin:commit-commands (3): /clean_gone, /commit, /commit-push-pr
- plugin:cwc-makers (3): /maker-setup, cardputer-buddy, m5-onboard
- plugin:design (3): design-handoff, research-synthesis, user-research
- plugin:desktop-commander (6): ai-tools-setup, computer-health-check, desktop-commander-overview, knowledge-base, obsidian-vault, terminal
- plugin:discord (2): access, configure
- plugin:eddyter (2): manage-eddyter, setup-eddyter
- plugin:engineering (1): standup
- plugin:example-plugin (3): /example-command, example-command, example-skill
- plugin:feature-dev (1): /feature-dev
- plugin:figma (19): figma-3d-transforms, figma-code-connect, figma-code-workflows, figma-create-new-file, figma-design-to-code, figma-generate-design, figma-generate-diagram, figma-generate-library, figma-generative-plugins, figma-implement-motion, figma-shaders, figma-spec, figma-swiftui, figma-use, figma-use-figjam, figma-use-motion, figma-use-slides, generate-project-plan, video-interaction-mapper
- plugin:frontend-design (1): frontend-design
- plugin:hookify (6): агент conversation-analyzer, /configure, /help, /hookify, /list, writing-hookify-rules
- plugin:imessage (2): access, configure
- plugin:math-olympiad (1): math-olympiad
- plugin:math-proof (5): агент math-proof-judge, агент math-proof-worker, агент math-proof-worker-deep, siege, solo
- plugin:mcp-server-dev (3): build-mcp-app, build-mcp-server, build-mcpb
- plugin:mcp-tunnels (1): /create-docker-mcp-tunnel
- plugin:playground (1): playground
- plugin:plugin-dev (11): агент agent-creator, агент plugin-validator, агент skill-reviewer, /create-plugin, agent-development, command-development, hook-development, mcp-integration, plugin-settings, plugin-structure, skill-development
- plugin:pr-review-toolkit (1): /review-pr
- plugin:product-tracking-skills (8): агент tracking-watchdog, product-tracking-audit-current-tracking, product-tracking-business-case, product-tracking-design-tracking-plan, product-tracking-generate-implementation-guide, product-tracking-implement-tracking, product-tracking-instrument-new-feature, product-tracking-model-product
- plugin:project-artifact (1): project-artifact
- plugin:ralph-loop (3): /cancel-ralph, /help, /ralph-loop
- plugin:receipts (1): receipts
- plugin:searchfit-seo (17): /create-content, /create-topic, /generate-schema, /keyword-cluster, /seo-check, /translate-content, ai-visibility, broken-links, content-brief, content-strategy, content-translation, internal-linking, keyword-clustering, on-page-seo, schema-markup, seo-audit, technical-seo
- plugin:session-report (1): session-report
- plugin:skill-creator (4): агент analyzer, агент comparator, агент grader, skill-creator
- plugin:superpowers (7): brainstorming, diagnosing-superpowers, finishing-a-development-branch, using-git-worktrees, using-superpowers, writing-plans, writing-skills
- plugin:telegram (2): access, configure
- plugin:unity (33): 2d-pixel-perfect, asset-transformer-toolkit, audio-setup-mixers, build-gtk, build-live-game, craft-game-floors, create-2d-physics, create-tile-palette-or-rule-tiles, generate-editor-search-query, implement-in-app-purchases, initialize-ai-navigation, levelplay-unity-integration, localization, manage-sprite-atlas, migrate-birp-to-urp, new-unity-project, optimize-audio, optimize-text-mesh-pro, optimize-web, physics-3d-collision, setup-multiplayer-services, setup-vivox-voice-chat, shader-graph-create-custom-node, sprite-editor, sprite-segment-3x3grid, ui, ui-imgui, ui-ugui, ui-uitk, unity-cli, unity-package-management, urp-postprocessing, validate-urp-render-graph-renderer-feature
- plugin:zoom-plugin (57): build-zoom-bot, build-zoom-contact-center-app, build-zoom-meeting-app, build-zoom-meeting-sdk-app, build-zoom-phone-integration, build-zoom-rest-api-app, build-zoom-team-chat-app, build-zoom-video-sdk-app, build-zoom-virtual-agent, choose-zoom-approach, contact-center/android, contact-center/ios, contact-center/web, debug-zoom, debug-zoom-integration, design-mcp-workflow, meeting-sdk/linux, plan-zoom-integration, plan-zoom-product, probe-sdk, rivet-sdk, scribe, setup-zoom-mcp, setup-zoom-oauth, setup-zoom-webhooks, setup-zoom-websockets, start, ui-toolkit/web, video-sdk/linux, video-sdk/web, video-sdk/windows, virtual-agent/android, virtual-agent/ios, virtual-agent/web, zoom-apps-sdk, zoom-cobrowse-sdk, zoom-general, zoom-mcp, zoom-mcp/whiteboard, zoom-meeting-sdk-android, zoom-meeting-sdk-electron, zoom-meeting-sdk-ios, zoom-meeting-sdk-macos, zoom-meeting-sdk-react-native, zoom-meeting-sdk-unreal, zoom-meeting-sdk-web, zoom-meeting-sdk-web-client-view, zoom-meeting-sdk-web-component-view, zoom-meeting-sdk-windows, zoom-oauth, zoom-rtms, zoom-video-sdk-android, zoom-video-sdk-flutter, zoom-video-sdk-ios, zoom-video-sdk-macos, zoom-video-sdk-react-native, zoom-video-sdk-unity
- session (26): агент claude, агент claude-code-guide, агент Explore, агент general-purpose, агент Plan, агент searchfit-seo:competitor-analyzer, агент searchfit-seo:content-strategist, агент searchfit-seo:seo-auditor, агент statusline-setup, artifact-capabilities, artifact-design, artifact-diagramming, claude-approvals, dataviz, fewer-permission-prompts, init, keybindings-help, loop, plugin-authoring, relationship-design, run, schedule, ship-local, steward, update-config, zoom-plugin:ui-toolkit
- особисті (106): агент analyzer, агент comparator, агент fork-verifier-agent, агент grader, агент vision-probe-agent, academy-guide, adaptive-communication, Agentic UX Design - Relationship-Centric Interfaces, agentmemory-rest-api, airunway-aks-setup, algorithmic-art, azure-cloud-migrate, azure-compliance, azure-enterprise-infra-planner, azure-kubernetes, azure-kubernetes-app-deploy, azure-kubernetes-automatic-readiness, azure-quotas, azure-upgrade, banner-design, bencium-aeo, bencium-code-conventions, bencium-impact-designer, bencium-innovative-ux-designer, better-auth-best-practices, brand, brand-guidelines, built-in-browser, canvas-design, chrome-browser, claude-api, clerk-backend-api, clerk-orgs, clerk-setup, cloudflare-one, cloudflare-one-migrations, computer-use, convex, convex-create-component, convex-quickstart, deep-research, deploy-to-vercel, design, design-system, discernment-nudge, docs, docx, durable-objects, eu-ai-act-reviewer, expo-dev-client, expo-module, firebase-auth-basics, firebase-security-rules-auditor, flutter-apply-architecture-best-practices, flutter-build-responsive-layout, flutter-implement-json-serialization, flutter-setup-declarative-routing, flutter-setup-localization, golang-concurrency, golang-design-patterns, golang-error-handling, golang-security, golang-testing, google-workspace, gsap-performance, gsap-scrolltrigger, gsap-timeline, human-architect-mindset, hungarian-humanizer, implement, import-memory, insurgent-campaign, internal-comms, lark-apps, mcp-builder, migrate-to-shoehorn, mobile-ios-design, momentic-result-classification, momentic-test, morning, negentropy-lens, nx-workspace, opentui, pdf, ponytail, pptx, prototype, renaissance-architecture, shadcn, skill-creator, slack-gif-creator, slides, tdd, test-driven-development, theme-factory, turborepo, turnstile-spin, ui-styling, vanity-engineering-review, vercel-cli-with-tokens, vercel-optimize, vercel-react-native-skills, vercel-react-view-transitions, web-artifacts-builder, xcode-project-setup, xlsx
