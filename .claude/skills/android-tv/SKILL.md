---
name: android-tv
description: Застосунок МедТабло для Android TV (Kotlin WebView-кіоск, автозапуск, звук без натискання, APK) — використовуй для всього в apps/android.
---

# Android TV плеєр

## Мета

Мінімальна обгортка: приставка вмикається → застосунок сам стартує → на весь екран показує `https://<домен>/player` → сирена грає без натискань → після збою сам відновлюється.

## Структура

```
apps/android/
  app/src/main/java/ua/medtablo/player/
    MainActivity.kt        WebView, immersive, keep screen on
    BootReceiver.kt        BOOT_COMPLETED → старт MainActivity
    Prefs.kt               URL сервера, токен екрана
  app/src/main/AndroidManifest.xml
  app/build.gradle.kts     minSdk 28 (Android 9), targetSdk актуальний
```

## Обов'язково

- `WebSettings`: `javaScriptEnabled`, `domStorageEnabled`, `mediaPlaybackRequiresUserGesture = false`, `cacheMode = LOAD_DEFAULT`, Service Worker дозволено.
- `window.addFlags(FLAG_KEEP_SCREEN_ON)`; immersive sticky; без ActionBar.
- Leanback: `<category android:name="android.intent.category.LEANBACK_LAUNCHER"/>` + банер 320×180.
- `RECEIVE_BOOT_COMPLETED`; деякі приставки ігнорують — додай інструкцію «встановити як лаунчер» або автостарт у налаштуваннях.
- `onRenderProcessGone` → перестворити WebView; `onReceivedError` для головного фрейму → екран «Немає зв'язку, повтор через 10 с».
- Пульт: кнопка «Назад» не закриває застосунок; довге натискання OK 5 с → екран налаштувань (URL сервера, скинути прив'язку).
- Тільки HTTPS (network security config), без `usesCleartextTraffic`.

## Збірка

`./gradlew assembleRelease`, підпис ключем з `keystore.properties` (не в git). Версія = дата `yyMMddHH`. Артефакт копіюється в `dist/medtablo-player.apk`.

## Перевірка

Емулятор Android TV (API 28 і 34): старт, перезавантаження емулятора → автостарт, тривога зі звуком без натискань, вимкнення мережі → офлайн-табло. Інструкція встановлення на Xiaomi Mi Box S — `docs/ANDROID.md`.
