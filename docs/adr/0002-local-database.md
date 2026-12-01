# ADR 0002: Local database for development and tests

Status: accepted (task 1.1)

## Context

Production is PostgreSQL 16 (Docker or system package on the VPS). The dev environment (WSL2) has neither Docker nor PostgreSQL, and no root/sudo. The solution must work without root and on Linux/macOS (Windows is not verified), and be usable by tests.

## Decision

- `docker-compose.yml` (postgres:16) stays in the repo as the official path for prod and for machines with Docker.
- For dev/tests without Docker use the npm package `embedded-postgres`, pinned to the 16.x line (verified: `16.16.0-beta.19`, PostgreSQL 16.16). Do NOT use `latest` (it is PostgreSQL 19 beta). Add as root devDependency with an exact version.
- A small script `scripts/db.mjs` (written by developer) wraps it: `npm run db:start` / `db:stop` / `db:status`; data dir `.data/pg` (gitignored; on WSL drvfs paths `/mnt/<drive>/...` it falls back to `~/.local/share/medtablo/pg` because Postgres needs chmod 0700 on its data dir, which drvfs does not support; override with `MEDTABLO_PG_DIR`; `pg.pid` and `pg.log` always live in `.data/`), port 54329, user/db `medtablo`. It must be a detached background process with a pid file, so it survives between commands. `DATABASE_URL` in `.env.example` points to that port; the compose DB uses the same URL, so code does not care which one runs.
- Tests: Vitest `globalSetup` starts an in-process `embedded-postgres` with `persistent: false` on a random free port in a temp dir, runs `prisma migrate deploy`, exports `DATABASE_URL` to the workers, and stops it at the end. Tests that need isolation use a schema or TRUNCATE per test file. If `DATABASE_URL_TEST` is set (CI with a postgres service), globalSetup uses it and skips embedding.

## Alternatives

- Manually downloaded PG archive in `$HOME`: works, but per-OS download logic and version drift; essentially reimplements embedded-postgres. Rejected.
- Docker only: not available here. Kept for prod.
- SQLite / pg-mem / PGlite: different dialect or incomplete features vs production; risk of false-green tests. Rejected.

## Consequences

- Verified in the WSL2 sandbox: init + start + connect via `pg` + create database + stop in about 1.5 s, no root, no leftover data with `persistent: false`.
- First `npm install` downloads platform binary (about 30-40 MB) via optional dependency `@embedded-postgres/<platform>`; needs registry access. Lockfile must not be generated on one OS and used with `--omit=optional`.
- The package is a beta-labelled build of official binaries (Linux binaries built on Ubuntu 18.04, glibc 2.27+); not for production. Postgres refuses to run as root: run as a normal user.
- Prisma needs its own engine download (separate from this).
