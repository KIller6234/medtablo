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
- Settings open in two ways (`SettingsGesture`, pure and unit-tested; the Activity only feeds it key events from `dispatchKeyEvent`, which runs before the WebView and never consumes the key, so normal navigation is untouched):
  1. **Hold OK for 5 s.** Counts for DPAD_CENTER, ENTER, NUMPAD_ENTER, BUTTON_A, BUTTON_SELECT. Tolerant to every key-repeat style: DOWN with `repeatCount > 0`, a lone DOWN with no repeats (a 250 ms ticker checks the time; `GestureDriver` keeps at most one tick pending so repeats cannot postpone it), and hosts that emulate repeat as UP+DOWN pairs (a gap under 100 ms counts as still held).
  2. **Press OK 7 times quickly** (all within 4 s; a press counts only if it starts at least 100 ms after the previous release, so a held key cannot fake it). Meant for the emulator and for remotes that swallow key repeat. Rare enough not to happen by accident; Back, Menu and the D-pad do nothing special.
  However settings were opened, `ReleaseGuard` swallows confirm keys until a new press follows 1 s of silence, so a still-held key or extra taps cannot click a button there. Initial focus is on Cancel, and resetting the pairing asks for confirmation (default: cancel). Logcat tag `MedTabloKey` says which way opened it.
  The screen shows the player URL, editable only in debug or `allowUrlEdit` builds (https only; stored in SharedPreferences, build-time URL is the default) and can reset the screen pairing (on return to the player it clears HTTP cache, localStorage/IndexedDB/cookies and reloads, so the connection code appears again; Service Worker/Cache Storage clearing is best-effort via `WebStorage.deleteAllData`). It also shows whether the "display over other apps" permission (needed for autostart) is granted, with where to enable it and a button that opens the system screen (`ACTION_MANAGE_OVERLAY_PERMISSION`; not on every TV build, then the hint says to use adb). Back there returns to the player. Back on the player does nothing.
- Autostart: `BootReceiver` handles `BOOT_COMPLETED` (and `QUICKBOOT_POWERON`). Why it silently fails: since Android 10 a background activity start from a broadcast receiver is dropped unless the app may "display over other apps". A foreground service does NOT lift that rule for activities. `USE_FULL_SCREEN_INTENT` is not a reliable replacement on TV (notification UI is mostly absent; on Android 14 the grant is policy-controlled), so it is not used. Also: the app must have been launched at least once after install (a never-started or force-stopped app gets no boot broadcast); `LOCKED_BOOT_COMPLETED` is deliberately not used (WebView storage is unavailable before unlock; TVs normally have no lock screen). Steps:
  1. Install the APK and open the app once.
  2. Grant the permission (once per box): `adb shell appops set ua.medtablo.player SYSTEM_ALERT_WINDOW allow`, or Settings -> Apps -> Special app access -> Display over other apps -> МедТабло. Check: `adb shell appops get ua.medtablo.player SYSTEM_ALERT_WINDOW` prints `allow`; the settings screen also says so.
  3. Test with a real reboot: `adb reboot`, wait for the box to boot, then read the log (step 4). `BOOT_COMPLETED` is a protected broadcast and the receiver is not exported, so it cannot be sent by hand with `am broadcast`.
  4. Diagnostics: `adb logcat -s MedTabloBoot`. Expected: `received android.intent.action.BOOT_COMPLETED, ..., overlayGranted=true, decision=START` then `startActivity(MainActivity) called`. `overlayGranted=false` with a warning means step 2 is missing. No `received` line at all means the broadcast never arrived (app never opened or force-stopped, or the box/emulator image ignores boot broadcasts; emulator delivers it only after full boot, wait about a minute).
  Fallback when the box ignores boot broadcasts: pick MedTablo as the home app (the `HomeAlias` entry offers it as a launcher, so it also starts whenever Home is pressed). Raising `targetSdk` to 35 needs a re-test of autostart first. None of this was verified on an emulator or real hardware by the author (no KVM in the dev environment): the decision logic is unit-tested, the system behaviour is reasoned from the Android documentation.

## Verification status

Unit tests (`./gradlew test`): navigation policy, URL validation, retry backoff, settings gesture (hold with all key-repeat styles, 7 quick presses, fake clock), release guard, boot decision. Runtime checks were done by the customer by hand (2026-12-07, a real TV and an Android TV emulator): install, pairing, settings, autostart, recovery after the link returns. Still unverified: the «no connection» screen after clearing app data.

## Signed release APK

```
./build-release.sh https://your-domain.example/   # runs tests, builds, verifies, writes ../../dist/medtablo-player.apk
```

The script prints the `apksigner` result, the signing certificate SHA-256 and the APK SHA-256. `dist/` is git-ignored. The current `dist/medtablo-player.apk` is built for `https://display.itbells.app/`; rebuild it for any other domain.

Signing config comes from `apps/android/keystore.properties` (git-ignored) with `storeFile`, `storePassword`, `keyAlias`, `keyPassword`, or from the env vars `MEDTABLO_KEYSTORE`, `MEDTABLO_KEYSTORE_PASSWORD`, `MEDTABLO_KEY_ALIAS`, `MEDTABLO_KEY_PASSWORD`. Without it `assembleRelease` fails with an explicit message. A non-https `playerUrl` also fails a release build.

Create a key once (RSA 4096, 30 years), outside the repo:

```
keytool -genkeypair -keystore ~/.medtablo-keys/medtablo-release.jks -storetype PKCS12 \
  -alias medtablo -keyalg RSA -keysize 4096 -validity 10950
chmod 600 ~/.medtablo-keys/medtablo-release.jks
```

**Back up the keystore and its password in a safe place (offline copy plus a password manager). If the key is lost, installed TVs can never be updated in place: every box would need the app uninstalled and the new build installed.** Never commit the keystore or `keystore.properties`.

Release build details: R8 minification is on (default Android rules, no reflection in the app). `versionCode` is `yyMMddHH` of the build (override with `-PversionCode=N`). Because `minSdk` is 28, AGP signs with the v3 scheme only (it skips v1/v2 as unnecessary on Android 9+); `apksigner verify` shows v3 verified.
