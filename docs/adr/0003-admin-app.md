# ADR 0003: Admin app (`apps/admin`) structure

Status: accepted (task 2.1)

## Context

`apps/admin` is a React 18 + Vite + TS SPA for staff (roles `admin | editor | viewer`). Today it is a stub (`src/main.tsx`). The server already has cookie session auth (`medtablo_session`, `HttpOnly`, `SameSite=Lax` at the time; since ADR 0027 `__Secure-medtablo_cabinet`, `Path=/api`, `SameSite=Strict`), CSRF by exact `Origin` check (`CORS_ORIGINS` / `PUBLIC_URL`) on every unsafe request, `POST /api/auth/login|logout`, `GET /api/auth/me`, `GET /api/audit` (admin only), and a uniform error body `{ error: { code, message, details? } }` (Ukrainian messages). Constraints: one developer, 14 days, no heavy UI libraries, WCAG AA, Ukrainian only. The look follows `reference/prototype` (sidebar with tabs, cards, tables, CSS variables `--bg --card --ink --mute --line --acc --ok --warn --bad`, 3px focus outline).

## Decisions

### 1. Routing: own hash router, no react-router
- The tabs are flat (9 top-level sections, no nesting yet). A ~40-line `src/app/router.ts` (`useRoute()`, `navigate(tab)`, `hashchange` listener) over `location.hash` (`#/schedule`, `#/floors`, ...) is enough.
- Hash chosen over History API: no Nginx `try_files` fallback, deep links and reload work from any static host, and the dev server needs no rewrite. Unknown/forbidden hash -> first allowed tab.
- Tab ids (stable, used in URLs and tests): `schedule`, `floors`, `screens`, `languages`, `alerts`, `queue`, `appearance`, `users`, `audit`.
- Revisit react-router only if nested routes appear (e.g. `#/schedule/import`); a sub-path inside the tab component is enough until then.

### 2. API client (`src/api`)
- One `request<T>(method, path, { body, schema, signal })` over `fetch`: `credentials: 'include'`, relative URLs (`/api/...`, same origin), `Content-Type: application/json` only when there is a body, `Accept: application/json`, `cache: 'no-store'` for GET. The browser adds `Origin` itself; never set it by hand, never send tokens in JS.
- Errors: a single `ApiError { status, code, message, details }`. Server body is parsed with the shared `apiErrorSchema`; network failure -> `ApiError(0, 'network', 'Немає зв'язку з сервером')`; non-JSON body -> `code: 'unknown'`. 204 returns `undefined`.
- 401 on any call except `auth/login` -> the client emits `onUnauthorized` (subscribed once by `AuthProvider`): user state becomes `null`, login screen with the notice "Сеанс завершився — увійдіть знову". No retry loops. 423 (`account_locked`) and 429 are shown as is (server message). 403 -> inline "Недостатньо прав" (UI hides actions, but the server decides).
- Types are shared through `packages/shared`: add `zod` (same major as server, `^4`) as a dependency of `packages/shared` and put request/response schemas there (`schemas/auth.ts`: `roleSchema`, `publicUserSchema`, `loginRequestSchema`, `meResponseSchema`, `apiErrorSchema`; later one file per resource). Types come from `z.infer`. The admin validates responses with `schema.parse` in `request` (fail loudly on contract drift); the server reuses the same schemas for request bodies over time (migrating the existing local Zod in `auth/routes.ts` is optional, not part of 2.1). One file per resource, no side effects at import so the player (size-sensitive) tree-shakes unused schemas. Shared stays free of Node/DOM deps.
- Resource modules: `src/api/auth.ts` (`login`, `logout`, `me`), later `schedule.ts`, `floors.ts` etc. Components never call `fetch` directly.

### 3. State
- No Redux/Zustand/React Query for 2.1. `AuthProvider` (React context: `user`, `status: 'loading' | 'anonymous' | 'authenticated'`, `login`, `logout`) is the only global state. Tab data is local `useState`/`useReducer` plus a small `useAsync(fn, deps)` hook (loading / error / data / reload, aborts on unmount) in `src/app/hooks`. Introduce a data library only if 2.x shows real duplication; record it in a new ADR.
- Startup: `GET /api/auth/me` (401 = anonymous, not an error). No user data in localStorage/sessionStorage (the prototype's `medtablo-me` token storage is NOT reproduced: the session lives only in the HttpOnly cookie).

### 4. Folder structure
```
apps/admin/src/
  main.tsx                 mount, import styles
  app/                     App.tsx, router.ts, AuthProvider.tsx, Shell.tsx (sidebar+header), tabs.ts (tab registry), hooks/
  features/<tab>/          one folder per tab: <Tab>Tab.tsx (+ module.css); stubs = <Tab>Tab.tsx with EmptyState
    login/                 LoginPage.tsx
  api/                     client.ts, errors.ts, auth.ts, ...
  ui/                      small reusable components: Button, Field, Table, Notice, EmptyState, VisuallyHidden, ...
  i18n/                    uk.ts (single dictionary), t()
  styles/                  tokens.css (variables, themes), base.css (reset, focus, typography)
```
Rules: `features/*` may import `app/hooks`, `api`, `ui`, `i18n`, `@medtablo/shared`; they must not import each other. `ui` imports nothing from `features`/`api`. `api` imports only shared. `app` wires everything. Checked by `npx madge --circular`. Tab registry `tabs.ts`: `{ id, labelKey, roles, component (React.lazy) }`; each tab is lazy-loaded so the heavy ones (Excel/SheetJS in the schedule tab) do not weigh on login.

### 5. Styles and accessibility
- CSS Modules for components, global CSS only for `styles/tokens.css` and `base.css`. Variables from the prototype (`--bg --card --ink --mute --line --acc --acc2 --ok --warn --bad`) plus spacing/radius/font-size tokens. Admin has one light theme in 2.1; "3 themes" in the spec belong to the board (player), not the admin. Tokens are variables, so a dark theme later is a variables swap.
- Contrast WCAG AA: text >= 4.5:1, large text/UI borders >= 3:1. Verify `--mute` (`#5a6b7d` on `#f3f6f9`/`#fff` passes) and status colours as text; never convey status by colour alone (icon/text next to the dot).
- Keyboard: real `<button>`, `<a>`, `<input>` + `<label>`; sidebar is `<nav aria-label="Розділи">` with `aria-current="page"` on the active link (anchors with `href="#/..."`, not click-handlers on divs); visible `:focus-visible` outline 3px; skip link "Перейти до вмісту"; `<main id="main" tabindex="-1">` receives focus on tab change; page `<h1>` per tab; form errors in `role="alert"` linked by `aria-describedby`; touch targets >= 44 px; `lang="uk"` on `<html>`. No `outline: none` without replacement.

### 6. i18n of the admin
- Ukrainian only. All UI strings come from one typed dictionary `src/i18n/uk.ts` (`export const uk = { tabs: {...}, login: {...}, common: {...} } as const`) and a tiny `t('login.submit')` accessor with key typing. No i18n library. No string literals in JSX except punctuation. Server error messages are already Ukrainian and shown as received. Board languages (spec 4.x) are a different system and live in the DB.

### 7. Dev setup: Vite proxy, not CORS
- Keep the existing proxy `/api` and `/ws` -> `localhost:3000` in `vite.config.ts`. The browser calls the Vite origin, so the cookie is first-party and no CORS preflight is needed, same as prod (same origin behind Nginx).
- The proxy forwards the browser `Origin: http://localhost:5173` unchanged, so the CSRF check requires `CORS_ORIGINS=http://localhost:5173` in the dev `.env` (document in `.env.example`; `--strictPort` already pins 5173). Do NOT use `changeOrigin` tricks to forge `Origin`, and do NOT add a wildcard or a dev bypass to the server CSRF check. Prod: `PUBLIC_URL` is the admin origin (already required).
- `Secure` cookie is off outside production, so plain http works on localhost.

### 8. Build and serving
- `vite build` -> `apps/admin/dist` (hashed assets). Nginx serves the static files and proxies `/api` and `/ws` to Node; one domain, admin at `/admin/`, player at `/` (or the reverse; final layout in task 9.3). To keep this open, set Vite `base` from `ADMIN_BASE` env (default `/`) and keep all asset and API URLs relative to the origin root (`/api/...`), never `base`-relative. Hash routing needs no Nginx rewrite.
- Cache: `index.html` `no-cache`; `assets/*` `immutable, max-age=1y`. Security headers (CSP `default-src 'self'`, no inline scripts, `frame-ancestors 'none'`) are set in Nginx (9.3); so the admin must not rely on inline scripts or `eval` (Vite build is compatible).

### 9. Roles in the UI
- `can(role, tab)` from the tab registry only hides tabs and buttons; the server enforces everything (`requireRole`). Matrix for tabs (from the prototype, plus the journal):

| Tab | admin | editor | viewer |
|---|---|---|---|
| schedule, floors | edit | edit | - (hidden) |
| screens, alerts | edit | edit (screens, test alerts) | read-only |
| languages, appearance, queue, users, audit | edit | - | - |

- Exact edit rights per resource are finalised with each backend task; the registry holds only tab visibility (`roles: Role[]`), actions are decided per feature via a `useCan('screens:write')`-style helper added when the first write tab arrives (not in 2.1). A 403 from the server is always handled.
- First allowed tab after login: `schedule` for admin/editor, `screens` for viewer.

### 10. Testing
- Vitest + `@testing-library/react` + `@testing-library/user-event` + `jsdom` as devDependencies of `apps/admin` (environment `jsdom` set per file or via a Vitest project for `apps/admin`; the server keeps its node environment and DB globalSetup). `fetch` is mocked at the `api/client` boundary (`vi.stubGlobal('fetch', ...)`), not component internals.
- 2.1 tests: `api/client` (401 -> unauthorized event, network error, 204, error body parse, `credentials: 'include'`), router (unknown/forbidden hash), `AuthProvider` + `LoginPage` (success, 401 text, 423 text, submit disabled while pending), `Shell` (tabs per role, `aria-current`, logout). Playwright e2e for login and tabs arrives with the e2e setup (task 2.x/Day 3 Milestone), against the real server and embedded DB.

## Server needs for 2.1
- Nothing new. `POST /api/auth/login` (`{ login, password }` -> `{ user: { id, login, name, role } }`), `POST /api/auth/logout` (204), `GET /api/auth/me` (`{ user }`, 401 when anonymous) are sufficient. `me` has no organization name: the header shows the user name and role, the organization name appears with the organization/settings endpoint in a later task (do not widen `me` now). The role-based tab list stays in the UI. `.env.example`: add a comment that dev needs `CORS_ORIGINS=http://localhost:5173`.
- Note for later tabs: `GET /api/audit` exists (tab `audit`, stub in 2.1).

## Alternatives considered
- react-router: unnecessary weight for flat tabs; rejected for now (see 1).
- History API routing: requires an Nginx fallback and dev rewrite for no gain; rejected.
- CORS + cross-origin dev API: third-party-looking cookie handling, preflights, widening the Origin allow-list; rejected in favour of the proxy.
- Redux / React Query / SWR: rejected for 2.1; revisit with an ADR if data fetching duplicates.
- UI kits (MUI, Ant): rejected by the stack rule (weight, theming vs prototype look).

## Risks
- Zod in shared grows the player bundle if imported carelessly: keep schemas per-file, the player imports only what it needs (check bundle size in 12.x).
- Hash routing hides the page from server logs/analytics: acceptable (no analytics).
- Response `schema.parse` in the admin turns server drift into UI errors: wanted, covered by tests.

## Implementation checklist (developer / ui-designer, task 2.1)
- [ ] `packages/shared`: add `zod ^4` dependency; `schemas/auth.ts` (`roleSchema`, `publicUserSchema`, `loginRequestSchema`, `meResponseSchema`, `apiErrorSchema`) exported from `index.ts`; unit tests.
- [ ] `apps/admin`: add devDependencies (`vitest` config for jsdom, `@testing-library/react`, `@testing-library/user-event`, `jsdom`, `@vitejs/plugin-react` if missing); `npm run check` includes admin tests and typecheck.
- [ ] `src/api/client.ts`, `errors.ts`, `auth.ts` per section 2 (+ tests).
- [ ] `src/app/router.ts`, `tabs.ts` (9 tabs, roles, lazy), `AuthProvider.tsx`, `Shell.tsx`, `App.tsx`; `/me` on startup; logout; 401 handling with the notice.
- [ ] `features/login/LoginPage.tsx` (login + password, show server error text in `role="alert"`, pending state, autofocus, `autocomplete="username"/"current-password"`).
- [ ] 9 tab stubs with `h1` and EmptyState "Розділ у розробці" (schedule, floors, screens, languages, alerts, queue, appearance, users, audit), reachable by role as in section 9.
- [ ] `styles/tokens.css`, `base.css` from prototype variables; CSS Modules; `:focus-visible`; skip link; `<html lang="uk">`; remove stray `formatMinutes` demo from `main.tsx`.
- [ ] `i18n/uk.ts` + `t()`; no hard-coded UI text in components.
- [ ] Dev: Vite proxy kept; `.env.example` comment for `CORS_ORIGINS=http://localhost:5173`; verify login works in the browser via `npm run dev` (Playwright manual check, screenshot).
- [ ] Accessibility pass: keyboard-only walk through login and all tabs, contrast check of tokens, `aria-current`, focus moves to `main` on tab change.
- [ ] `npx madge --circular apps/admin/src` clean; features do not import each other.
- [ ] Do not store anything about the session in localStorage/sessionStorage.
