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
