# ADR 0037: off-site backup and host checks in the application

Date: 2026-12-15. Status: accepted (R1.11, R1.8a; in `deploy/offsite-backup.sh`, `apps/server/src/monitoring/host-checks.ts`). Amends ADR 0024
("not in the snapshot yet: disk, age of the last backup": now in), builds on ADR 0008.

## Decisions

- **Off-site copy** (`deploy/offsite-backup.sh`, timer after `backup.sh`): the newest daily dump (and the APK archive) is encrypted with `age`
  (default) or `gpg` to a PUBLIC recipient (the private key is not on the server), sent over SSH/rsync to a Hetzner Storage Box (port 23), the
  checksum is verified on the remote side, old copies rotate (`OFFSITE_KEEP`, default 30), a marker `.offsite-last-success` is written.
  Settings only from `/etc/medtablo/offsite.env` (mode 600, owner = the user; never executed; no secret in arguments or output). A dump
  older than `OFFSITE_MAX_AGE_HOURS` (36) or without a valid `.sha256` is refused: fail closed. `--dry-run` connects nowhere.
- **Local 14 day rotation** of `pg_dump` (CLAUDE.md) stays; off-site is the protection against losing the VPS.
- **Host checks in the app**: free space of the data, APK and backup directories, and the age of the last successful backup (mtime of the file
  `backup.sh` writes). Result enters the monitoring snapshot (`GET /api/platform/monitoring`) as states and numbers only; a low disk is a problem (`disk_low`) for the
  notifier (ADR 0024). The app only READS these files; it does not run or schedule backups. An empty backup directory is a problem only after
  one full threshold from process start; an unset directory is `unknown`, not an error.
- Not covered: the age of the OFF-SITE marker in the snapshot (the script fails loudly through systemd); a restore drill is a manual step
  in `UPGRADE_PLATFORM.md` 1.2.
