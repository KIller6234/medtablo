# ADR 0025: Android OTA updates (APK releases)

Date: 2026-12-10. Status: accepted (task P1.14, requirement СА-6). Builds on ADR 0017 (platform MVP, roles), 0008 (Cloudflare).

## Decision

- The owner uploads a release in the superadmin ("Android" section). The server stores the file, computes SHA-256 and size,
  and keeps one row per release in the new platform-only table `ApkRelease` (additive migration `20261209140000_apk_release`;
  no tenant table is touched, no `organizationId`, so the tenant isolation rules do not apply to it).
- The Android player asks `GET /api/android/update?versionCode=N` (screen token, Bearer, like every screen route) and, if a newer
  release applies to it, downloads `GET /api/android/apk/:id` (supports `Range`), checks SHA-256 and size against the offer,
  and installs through `PackageInstaller`. There is NO silent install: without device-owner rights Android asks the person at the
  TV to confirm. The install permission is `REQUEST_INSTALL_PACKAGES`.
- Rollout: `rolloutPercent` 0-100. A screen is in the rollout when `sha256(screenId:versionCode) mod 100 < percent`, a stable
  bucket: raising the percent only adds screens. 0 stops offering the release without revoking it.
- Rollback = revoke. A revoked release is never offered or downloaded. Android does not downgrade, so a bad release is fixed by
  publishing a NEWER `versionCode` (a fixed build); revoke only stops the spread.
- `mandatory` only shortens the check interval on the device (30 min instead of 6 h) and lets the app retry sooner; it never
  skips the confirmation at the TV.
- Roles: owner and manager read the list; only the owner publishes, changes rollout/mandatory and revokes. Every change needs a
  reason and writes the journal (`apk.upload`, `apk.update`, `apk.revoke`) with version, sha256, size, rollout; never the file.

## Upload safety

- Raw binary body (`application/octet-stream`), metadata in the query (Zod `.strict()`): no multipart parser. The stream is
  written to a temporary file with a hard limit of 90 MiB (`APK_MAX_BYTES`, below the nginx limit of the upload location and the Cloudflare 100 MB); the declared `Content-Length` is checked first; the parser exists in an
  own child scope only.
- The file must be a ZIP whose `AndroidManifest.xml` is a binary manifest (`zip-inspect.ts`, `axml.ts`): the server reads the central directory and inflates only that one entry (output capped, entry names never used as paths), and takes `package` and `android:versionCode` from it. `package` must be `ua.medtablo.player` and `versionCode` must equal the number the owner typed, so a wrong file or a typo is refused before anything is stored. This is a sanity check, not a trust check: the trust is that only the owner uploads and that Android itself
  accepts an update only when it is signed with the same key as the installed app.
- The file name on disk is random (`<32 hex>.apk`), never the uploaded name; `fileKey` is constrained by a CHECK. Storage is
  `APK_STORAGE_DIR`, outside the web root; empty in production = the feature is off (503 on upload, no offers).
- Downloads: screen token only, rate limits per screen and per IP, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`.
  A CDN must not cache `/api/*` (already the rule for Cloudflare).

- Limits of the upload: one at a time (429 `apk_busy`), no byte for 30 s cuts it (408), at most 50 releases and 1 GiB in total
  including revoked ones (409 `apk_quota`), leftover `.upload-*.part` files older than an hour are swept at start and on every upload.
- The offer and the download use the same rules: not revoked, the screen is inside the rollout percent, the file is on disk with the
  recorded size. At most 4 downloads stream at once (503 `busy` with `Retry-After`), a stalled one is cut after 60 s, `no-store`.

## Supply chain (what is and is not protected)

- SHA-256 and size come from the same server as the file: they catch a broken download, NOT a compromised server. The real
  protection is Android itself: an update is installed only when signed with the key of the installed app. So the signing key (the
  customer's secret, never on the server or in the repository) is the root of trust.
- A stolen owner account can still publish an APK, but only one signed with the customer's key can install. The owner uses TOTP,
  every publish is journaled with a reason, and the person at the TV confirms every install.
- Android does not downgrade and a revoked release is not recalled from screens that already installed it.

## Device behaviour

- Before the install the app reads the page once more: if an air alert is on screen (or the page cannot be read) the update waits
  5 minutes. A version that failed to download, verify or install, or was refused at the TV, is not tried again for 1 h, 2 h, 4 h ...
  up to 24 h; a newer version is tried at once. `update.apk` is deleted after success, failure and at start. Plain http for the download
  works only in a debug build.

## Not done: minSupported

There is no "minimum supported version" field (forcing every screen above some `versionCode`). The SPEC does not ask for it, and a
wrong value would lock screens out. `mandatory` only shortens the check interval. Rollback is a NEW release with a larger
`versionCode` that contains the old code; revoking only stops the spread.

## Not done / open

- Signing: the signing key of the release APK is the customer's secret and is not in the repository (see `docs/ANDROID.md`).
- Per-screen APK version and the "Disable screen" action: P3.8 (the screen does not report its version yet).
- Silent install needs device-owner provisioning of every TV; out of scope.
