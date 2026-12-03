import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:clothmarket_mobile/l10n/app_localizations.dart';
import 'package:clothmarket_mobile/locale.dart';
import 'package:clothmarket_mobile/main.dart';
import 'package:clothmarket_mobile/widgets/ltr_text.dart';

// E16: localization behavior — default English, Urdu RTL rendering, and the
// "numbers and prices stay LTR" rule from docs/Wireframes.md.
void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() {
    SharedPreferences.setMockInitialValues({});
  });

  test('locale resolution order: stored choice → ur device → en', () {
    expect(resolveLocale('ur').languageCode, 'ur');
    expect(resolveLocale('en').languageCode, 'en');
    // Test devices default to en, so an absent choice resolves to English.
    expect(resolveLocale(null).languageCode, 'en');
  });

  testWidgets('app defaults to English (LTR) with English strings', (WidgetTester tester) async {
    await tester.pumpWidget(const ClothMarketApp(locale: Locale('en')));
    await tester.pumpAndSettle();

    final l10n = AppLocalizations.of(tester.element(find.byType(Scaffold).first))!;
    expect(l10n.localeName, 'en');
    expect(find.text(l10n.appTitle), findsOneWidget);
    // FR-AUTH-LOGIN: the simplified login page (identifier + password).
    expect(find.text(l10n.identifierLabel), findsOneWidget);
    expect(find.text(l10n.passwordLabel), findsOneWidget);
    expect(find.text(l10n.loginButton), findsOneWidget);
    expect(
      Directionality.of(tester.element(find.byType(Scaffold).first)),
      TextDirection.ltr
    );
  });

  testWidgets('Urdu locale renders Urdu strings and RTL directionality', (WidgetTester tester) async {
    await tester.pumpWidget(const ClothMarketApp(locale: Locale('ur')));
    await tester.pumpAndSettle();

    final ctx = tester.element(find.byType(Scaffold).first);
    final l10n = AppLocalizations.of(ctx)!;
    expect(l10n.localeName, 'ur');
    expect(find.text(l10n.appTitle), findsOneWidget);
    expect(find.text(l10n.loginButton), findsOneWidget);
    // The login button is Urdu script, proving the ur ARB is active; the
    // product brand stays Latin in both languages.
    expect(l10n.appTitle, 'ClothHub POS');
    expect(Directionality.of(ctx), TextDirection.rtl);
  });

  test('mob-18/21: the new Phase-5 keys resolve in both languages', () async {
    SharedPreferences.setMockInitialValues({});
    final en = await AppLocalizations.delegate.load(const Locale('en'));
    final ur = await AppLocalizations.delegate.load(const Locale('ur'));
    expect(en.minutesAgo(12), '12 min ago');
    expect(ur.minutesAgo(12), '12 منٹ پہلے');
    expect(en.hoursAgo(2), '2 hr ago');
    expect(ur.daysAgo(3), '3 دن پہلے');
    expect(en.offlineCacheBanner('2 min ago'), 'Offline — showing saved catalog from 2 min ago');
    expect(ur.offlineCacheBanner('2 منٹ پہلے'), 'آف لائن — 2 منٹ پہلے کا محفوظ کیٹلاگ دکھایا جا رہا ہے');
    expect(en.sourcePos, 'POS');
    expect(en.sourceStorefront, 'Online store');
    expect(ur.sourceMarketplace, 'مارکیٹ پلیس');
    expect(en.resolutionRefund, 'Refund');
    expect(ur.resolutionReplace, 'متبادل');
    expect(en.conflictStockInsufficient, 'Stock insufficient');
    expect(ur.conflictPinRequired, 'مینیجر پن درکار ہے');
    expect(ur.conflictProductUnavailable, 'پروڈکٹ دستیاب نہیں');
    expect(en.conflictServerError, 'Server error');
    expect(ur.conflictUnknown, 'نامعلوم تنازع');
  });

  testWidgets('prices stay LTR inside an RTL (Urdu) UI', (WidgetTester tester) async {
    await tester.pumpWidget(
      MaterialApp(
        locale: const Locale('ur'),
        supportedLocales: const [Locale('en'), Locale('ur')],
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        home: const Scaffold(
          body: Center(child: LtrText('Rs 4,000.00')),
        ),
      ),
    );
    await tester.pumpAndSettle();

    // The screen as a whole is RTL…
    expect(
      Directionality.of(tester.element(find.byType(Scaffold))),
      TextDirection.rtl
    );
    // …but the price text subtree is forced back to LTR.
    expect(find.text('Rs 4,000.00'), findsOneWidget);
    expect(
      Directionality.of(tester.element(find.text('Rs 4,000.00'))),
      TextDirection.ltr
    );
  });
}
