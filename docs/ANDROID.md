# Android TV player: releases and OTA updates

The app (`apps/android`) is one WebView over the player page. Updates are delivered by the platform (ADR 0025).

## Publish a release (owner)

1. Build and sign the release APK with the SAME signing key as the installed app. Android refuses an update signed with another
   key. The key is not in the repository.
2. Raise `versionCode` in `apps/android/app/build.gradle.kts` (it must be larger than every published one) and raise `versionName` with every release: the cabinet and the superadmin show it for each screen.
3. Superadmin, section "Android": choose the file, enter the version name, the `versionCode` (the same number as in the build),
   the rollout percent and the reason. Start with 5-10 %, check the screens, then raise the percent ("Змінити").
3a. The server compares the file with the form: the `package` must be `ua.medtablo.player` and the `versionCode` must be the number you typed. A very large `versionCode` (more than 1 000 000 above the last one) asks for a confirmation, because a mistake like 2 000 000 000 blocks every later update for good.
4. A bad release: "Відкликати" (stops offering it). A downgrade is impossible: rollback = a NEW release with a larger `versionCode` that holds the old code. There is no "minimum supported version" field (ADR 0025).

## On the TV

- A check one minute after start, then every 6 hours (30 minutes while a mandatory update waits, 5 minutes while an air alert is
  shown, so an update never interrupts an alert).
- The APK is checked against the SHA-256 and the size from the server before installing. The first install of the update needs
  "Install unknown apps" allowed for the app; Android then shows a confirmation dialog to the person at the TV every time.
- Nothing is installed silently. Right before the install the app checks the screen again: if an air alert is shown, the update waits.
- A version that failed or was refused at the TV is not offered again for 1 h, then 2 h, 4 h ... up to 24 h.

## Server settings

`APK_STORAGE_DIR` (see `.env.example`): a directory outside the web root, writable only by the server user; keep it in the backups
(`deploy/backup.sh` archives it next to the dump). Empty in production = the feature is off.

## Limits

- Upload up to 90 MB (the server also needs enough room: 50 releases and 1 GiB in total); the checks above are sanity checks, not a malware scan.
- The app reports its `versionName` in the user agent (`MedTabloApp/x`); the screen lists show it (ADR 0042). Builds older than 0.2.0 send nothing.
