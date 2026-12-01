# Журнал прогресу

Claude додає сюди 1–3 рядки після кожного завдання: дата, номер завдання, що зроблено, як перевірено.


- 2026-12-01 1.1: monorepo (npm workspaces), TS strict, ESLint/Prettier/Vitest, Playwright smoke, db.mjs (embedded-postgres 16.16.0-beta.19, port 54329), docker-compose, .env.example, vitest globalSetup (DB only when Prisma schema exists). Verified: npm install, db:start/status/stop, npm run check, build, test:e2e, dev (all green). Note: on WSL /mnt/<drive> the PG data dir falls back to ~/.local/share/medtablo/pg (chmod 0700 impossible on drvfs); override with MEDTABLO_PG_DIR. Playwright in this sandbox needs libnspr4/libnss3/libasound2 (no root: extracted debs to ~/pwlibs, LD_LIBRARY_PATH).
- Sandbox note (Playwright): this WSL sandbox lacks libnspr4/libnss3/libasound2 and has no root; their debs are extracted to `~/pwlibs/root`. Run e2e with `LD_LIBRARY_PATH=$HOME/pwlibs/root/usr/lib/x86_64-linux-gnu npm run test:e2e`. Not needed on normal machines/CI.
