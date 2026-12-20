# ADR 0023: the first superadmin is created by a command on the server

Date: 2026-12-09. Status: accepted (owner's decision of 2026-12-09). Builds on ADR 0017 (platform MVP) and ADR 0022 (`PlatformSetupToken`).

## Decision

- `npm run create-superadmin -- --email <email> [--force]` (production: `node dist/create-superadmin.js ...`) creates a `PlatformUser`
  with role `owner` that awaits the setup and prints ONE link of the form `https://host/setup#token=…` (a fragment: it is never sent to a server, proxy log or Referer), valid 30 minutes, to the console. Nothing else shows it: no log
  file, no journal, no API. There is no HTTP route and no UI button that creates a superadmin.
- Refusal without `--force` (exit code 3): an active owner exists, or an unfinished setup exists. Bad arguments exit 2, other
  failures 1. `--force` adds a further superadmin or issues a new link to an unfinished one (older links get `usedAt`). It never
  touches a finished or disabled account of the same email (`email_taken`; use `platform:reset-user`). A SERIALIZABLE transaction
  with a conflict retry makes two parallel runs create one superadmin (no raw SQL).
- The link address comes from `PLATFORM_SETUP_URL` or the first `PLATFORM_ORIGINS` entry plus `/setup`; it must be https
  (http for localhost) and on a platform origin. Never from the arguments. The token is 32 random bytes (base64url); only its
  SHA-256 is stored.
- "Awaiting setup" needs no schema change: the row is `disabledAt != null` with the marker `!setup-pending` in `passwordHash` and
  `totpSecretEnc` (not a valid hash, does not open in the vault), so it cannot sign in.

## Accepting the link (public, the only platform routes without a session besides sign-in)

- `GET /api/platform/auth/setup` (token in header `X-Setup-Token`, not in a URL): returns `{email}` only.
- `POST /api/platform/auth/setup/start {token,password}`: password policy of the platform (12-256 characters, not the email); makes
  the TOTP secret and returns it with the otpauth URI and a `state` (password hash and secret sealed with the TOTP vault key,
  bound to the user). Nothing is written yet.
- `POST /api/platform/auth/setup/complete {token,state,code}`: a right code spends the link by a conditional `updateMany`
  (`usedAt = null`) and in the same transaction stores the hash and the encrypted secret, sets `lastTotpStep`, enables the user and
  writes `platform_user.setup_completed`. Of parallel uses exactly one wins. Five wrong codes burn the link.
- Every unusable link (unknown, malformed, expired, spent, replaced, of a finished account) gets the same 400
  `invalid_setup_link`, never before a common minimum time; the password is hashed for a bad link too. Limits: the sign-in rate
  limit per IP, platform Origin check (CSRF), `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, body limit 4 KB.
- The page `/setup` reads `location.hash` and removes the token from the address bar with `history.replaceState` at once, keeps it in memory, has
  `<meta name="referrer" content="no-referrer">`, and shows the QR (client-side, `qrcode-generator`, no external service).

## Journal

`platform_user.setup_issued` (actor `server-cli`, no token or hash) and `platform_user.setup_completed` (actor the new owner, IP).

## Contracts of the marker and operations

- `reset-user` refuses an account that awaits the setup (issue a link with `create-superadmin --force`). `disable-user` burns its open links (`usedAt`), so a link cannot re-enable a disabled account. Expired setup links are deleted by the hourly `purgeExpired`.
- The command needs the same environment as the server (`node --env-file=/etc/medtablo/medtablo.env dist/create-superadmin.js` or systemd `EnvironmentFile`). When the only owner is disabled there is no active owner, so a new one is created without `--force`; that is accepted.

## Open

- A link lost within 30 minutes needs the command again with `--force`.

## Уточнення 2026-12-20 (СА-11): посилання з інтерфейсу

- Той самий механізм (32 байти, у БД лише SHA-256, 30 хв, одноразове, фрагмент URL, маркери «очікує налаштування») використовує розділ «Команда»: власник зі свіжим step-up додає `owner` або `manager` чи скидає вхід. Отже, обмеження «посилання видає лише команда сервера» діє тільки для першого суперадміна: API й кнопки тепер видають посилання для команди.
- Посилання налаштування завершує вхід і менеджера; його право на кабінети налаштуванням не змінюється.
- Якщо лист надіслано, власник посилання не отримує; воно показується йому лише коли SMTP не налаштовано або відправка не вдалася.
- Зміна ролі людини, яка очікує налаштування, гасить чинне посилання й видає нове.
- `create-superadmin` не перевидає посилання не-власнику; `reset-user` для такого облікового запису відмовляє, нове посилання дає розділ «Команда».
