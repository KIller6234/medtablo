# MedTablo Android TV player

Minimal Kotlin wrapper: one full-screen `WebView` that opens the player page. No Capacitor, no frameworks, no third-party libraries (tests use JUnit only).

## Environment

- JDK 17, Android SDK with `platforms;android-34` and `build-tools;34.0.0`.
- `export ANDROID_HOME=$HOME/Android ANDROID_SDK_ROOT=$HOME/Android` (or create `local.properties` with `sdk.dir=...`; it is git-ignored).

## Build

```
cd apps/android
./gradlew assembleDebug -PplayerUrl=https://your-domain.example/   # app/build/outputs/apk/debug/app-debug.apk
./gradlew test lint
```

`playerUrl` defaults to the placeholder `https://medtablo.example.com/`. Release builds refuse a non-https URL.
Debug builds also allow cleartext http to `10.0.2.2` and `localhost` only (local dev with the emulator, e.g. `-PplayerUrl=http://10.0.2.2:5173/`).

## Behaviour

- Immersive sticky full screen, screen kept on, Back button ignored (kiosk).
- JS, DOM storage (localStorage + IndexedDB) and Service Worker enabled; media autoplay without a gesture (siren).
- User agent gets the marker `MedTabloTV/1` (`UserAgent.withMarker`, idempotent, set once when each WebView is created). The player's `shell/Fullscreen` uses it (or `?client=android`) to hide the fullscreen button and the sound hint in the app.
- File/content access off, mixed content blocked, Safe Browsing on, cache mode default.
- Navigation is limited to the player origin (`NavigationPolicy`); everything else is blocked.
- WebView is recreated when the renderer process dies.
- `minSdk 28` (Android 9) per the project android-tv skill; `targetSdk 34`.

## Setting up a TV: the URL is baked in

The player URL is fixed at build time. In release builds the settings screen shows it read-only, so someone with the remote cannot repoint the board; only "reset pairing" is available. To change the address, rebuild with the new `-PplayerUrl`/`./build-release.sh <url>` and reinstall. For installers who must edit the URL on the TV, build with `ALLOW_URL_EDIT=1 ./build-release.sh <url>` (`-PallowUrlEdit=true`); debug builds always allow editing.

## Offline, settings, autostart

- Offline screen: "Немає зв'язку" with a countdown is shown **only when the main frame fails to load** (network error or HTTP 5xx). If the player page is already loaded (or served by its Service Worker) and the network drops, the player's own cache and "Офлайн" badge take over and no overlay is shown. Retry delays are 10, 20, 40, then 60 s (`RetryBackoff`); a connectivity callback retries immediately when the network returns.
- Settings: hold OK/Select (D-pad centre or Enter) for 5 s. The screen shows the player URL, editable only in debug or `allowUrlEdit` builds (https only; stored in SharedPreferences, build-time URL is the default) and can reset the screen pairing (on return to the player it clears HTTP cache, localStorage/IndexedDB/cookies and reloads, so the connection code appears again; Service Worker/Cache Storage clearing is best-effort via `WebStorage.deleteAllData`). Back there returns to the player. Back on the player does nothing.
- Autostart: `BootReceiver` handles `BOOT_COMPLETED`. Since Android 10 the system blocks starting an activity from the background unless the app may "display over other apps". Grant it once per box:
  `adb shell appops set ua.medtablo.player SYSTEM_ALERT_WINDOW allow`
  This is the only reliable path on Android 10+. The receiver also accepts `QUICKBOOT_POWERON`, logs and swallows a blocked start, and is not exported (system broadcasts still reach it). Many TV boxes may still ignore or delay boot broadcasts, and raising `targetSdk` to 35 (Android 15 tightens background-activity-start rules) needs a re-test of autostart on real hardware first; the fallback is to pick MedTablo as the home app (the `HomeAlias` entry offers it as a launcher, so it also starts whenever Home is pressed). This was not verified on real hardware.

## Verification status

Unit tests (`./gradlew test`): navigation policy, URL validation, retry backoff, long-press timing. Not yet verified at runtime on an emulator or box (no KVM access in the dev environment): kiosk mode, boot autostart, siren without a click, offline screen.

## Signed release APK

```
./build-release.sh https://your-domain.example/   # runs tests, builds, verifies, writes ../../dist/medtablo-player.apk
```

The script prints the `apksigner` result, the signing certificate SHA-256 and the APK SHA-256. `dist/` is git-ignored. The `dist/medtablo-player.apk` kept for smoke tests is built with the placeholder domain `medtablo.example.com`: it must be rebuilt with the real domain before installing on a customer's TVs.

Signing config comes from `apps/android/keystore.properties` (git-ignored) with `storeFile`, `storePassword`, `keyAlias`, `keyPassword`, or from the env vars `MEDTABLO_KEYSTORE`, `MEDTABLO_KEYSTORE_PASSWORD`, `MEDTABLO_KEY_ALIAS`, `MEDTABLO_KEY_PASSWORD`. Without it `assembleRelease` fails with an explicit message. A non-https `playerUrl` also fails a release build.

Create a key once (RSA 4096, 30 years), outside the repo:

```
keytool -genkeypair -keystore ~/.medtablo-keys/medtablo-release.jks -storetype PKCS12 \
  -alias medtablo -keyalg RSA -keysize 4096 -validity 10950
chmod 600 ~/.medtablo-keys/medtablo-release.jks
```

**Back up the keystore and its password in a safe place (offline copy plus a password manager). If the key is lost, installed TVs can never be updated in place: every box would need the app uninstalled and the new build installed.** Never commit the keystore or `keystore.properties`.

Release build details: R8 minification is on (default Android rules, no reflection in the app). `versionCode` is `yyMMddHH` of the build (override with `-PversionCode=N`). Because `minSdk` is 28, AGP signs with the v3 scheme only (it skips v1/v2 as unnecessary on Android 9+); `apksigner verify` shows v3 verified.
