# ClothMarket · Mobile POS (mobile)

Offline-first Flutter mobile POS and shop-management app (EN/UR with RTL):
barcode scanning (mobile_scanner), cart + PIN elevation, sales with a local
offline queue and dead-letter conflict resolution, return requests, stock
adjustments, and the 5-tab home shell. See docs/SRS-ClothMarket.md (mob-*
requirements).

## Run

    D:\flutter-sdk\flutter\bin\flutter pub get
    D:\flutter-sdk\flutter\bin\flutter run          # emulator/device

(Use the Flutter SDK path that matches your machine.)

## Localization (EN/UR)

- ARB sources: `lib/l10n/app_en.arb` (template) and `lib/l10n/app_ur.arb`.
- Generated files `lib/l10n/app_localizations*.dart` are committed — after
  editing the ARBs run `flutter gen-l10n` and commit the regenerated files.
- Urdu renders right-to-left; all money values format via the shared rules.

## Verify

    D:\flutter-sdk\flutter\bin\flutter analyze     # must be clean
    D:\flutter-sdk\flutter\bin\flutter test        # widget + unit tests

Both run in CI (`.github/workflows/ci.yml` mobile job, Flutter 3.47.5).

## Release signing (SYS-MOB-003)

Release builds are signed with a dedicated upload keystore — never the debug
key, and never an unsigned fallback. Without a keystore the release build
FAILS by design (the task-graph guard in `android/app/build.gradle.kts`).

- Keystore: `android/app/clothmarket-release.jks` (PKCS12, alias `clothmarket`).
  **Gitignored — never commit it.** Back it up in the operator's password
  manager / secrets store; losing it prevents updating installed apps.
- Credentials: `android/key.properties` (gitignored) holds:

      storeFile=clothmarket-release.jks
      storePassword=<password>
      keyAlias=clothmarket
      keyPassword=<password>

  `storeFile` is resolved relative to `android/app/`.
- Regenerate the keystore (prompts for the passwords; keep them out of git):

      keytool -genkeypair -v -keystore android/app/clothmarket-release.jks \
        -alias clothmarket -keyalg RSA -keysize 2048 -validity 10000
- Local release build (after key.properties exists):

      D:\flutter-sdk\flutter\bin\flutter build apk --release
      D:\flutter-sdk\flutter\bin\flutter build appbundle --release   # Play

  R8 minification + resource shrinking are enabled for release
  (`android/app/proguard-rules.pro` keeps the Flutter engine/plugin classes).
- CI: `.github/workflows/ci.yml` (mobile job) runs a `flutter build apk
  --release` gate on master pushes when the repository secrets
  `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`
  and `ANDROID_KEY_PASSWORD` are configured; without them the gate SKIPS with a
  warning (documented in the workflow), so CI stays green on forks.
- Play App Signing: upload this keystore to Play Console (or let Play generate
  one) and keep the same alias/passwords in the CI secrets.

## Android cleartext / LAN networking (SYS-MOB-002)

The self-hosted API is typically plain HTTP on the shop LAN. The main manifest
now points at `android/app/src/main/res/xml/network_security_config.xml`:
cleartext stays blocked by default, and is permitted only for `localhost`,
`127.0.0.1` and the emulator host aliases (`10.0.2.2`, `10.0.3.2`). Android's
config format has no CIDR/subnet syntax, so a specific shop-server LAN IP must
be added to that file (or reached over https) before a release build. The Dart
client additionally refuses cleartext to any non-private host.
