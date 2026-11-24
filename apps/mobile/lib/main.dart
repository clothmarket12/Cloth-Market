import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

import 'api.dart';
import 'l10n/app_localizations.dart';
import 'locale.dart';
import 'screens/dev_login.dart';

void main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await loadSavedConnection(); // restore the dev API URL/identity from prefs
  final locale = await loadResolvedLocale(); // E16: restore UI language
  appLocale.value = locale;
  runApp(ClothMarketApp(locale: locale));
}

// ClothMarket design tokens (see mockups/assets/design-tokens.css)
const _primary = Color(0xFF0E6F66);
const _bg = Color(0xFFF6F4EF);
const _ink = Color(0xFF161F2B);

class ClothMarketApp extends StatefulWidget {
  const ClothMarketApp({super.key, this.locale});

  /// Optional locale override (main() passes the persisted choice; tests can
  /// force a locale). When null the app listens to the shared [appLocale]
  /// notifier and otherwise falls back to the device locale.
  final Locale? locale;

  @override
  State<ClothMarketApp> createState() => _ClothMarketAppState();
}

class _ClothMarketAppState extends State<ClothMarketApp> {
  Locale? _locale;

  @override
  void initState() {
    super.initState();
    appLocale.addListener(_onAppLocaleChanged);
    _locale = widget.locale ?? appLocale.value;
    if (_locale == null) {
      // Not pre-resolved by main(); restore the persisted choice (test-safe).
      loadResolvedLocale().then((resolved) {
        if (!mounted) return;
        setState(() => _locale = resolved);
      });
    }
  }

  void _onAppLocaleChanged() {
    if (!mounted || appLocale.value == null) return;
    setState(() => _locale = appLocale.value);
  }

  @override
  void dispose() {
    appLocale.removeListener(_onAppLocaleChanged);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final locale = _locale ?? resolveLocale(null);
    final isUrdu = locale.languageCode == 'ur';
    final scheme = ColorScheme.fromSeed(seedColor: _primary).copyWith(
      primary: _primary,
      onPrimary: Colors.white,
      surface: _bg,
      onSurface: _ink
    );
    final base = ThemeData(colorScheme: scheme, useMaterial3: true);
    // E16: Urdu uses a Naskh-style Arabic script font; English keeps the
    // original Manrope/Outfit stack.
    final textTheme = isUrdu
        ? GoogleFonts.notoNaskhArabicTextTheme(base.textTheme)
        : GoogleFonts.manropeTextTheme(base.textTheme).copyWith(
            displayLarge: GoogleFonts.outfit(fontWeight: FontWeight.w800),
            displayMedium: GoogleFonts.outfit(fontWeight: FontWeight.w800),
            headlineLarge: GoogleFonts.outfit(fontWeight: FontWeight.w700),
            headlineMedium: GoogleFonts.outfit(fontWeight: FontWeight.w700),
            headlineSmall: GoogleFonts.outfit(fontWeight: FontWeight.w700),
            titleLarge: GoogleFonts.outfit(fontWeight: FontWeight.w700),
            titleMedium: GoogleFonts.manrope(fontWeight: FontWeight.w700),
            titleSmall: GoogleFonts.manrope(fontWeight: FontWeight.w700)
          );
    return MaterialApp(
      onGenerateTitle: (context) => AppLocalizations.of(context)!.appTitle,
      locale: locale,
      supportedLocales: const [Locale('en'), Locale('ur')],
      localizationsDelegates: AppLocalizations.localizationsDelegates,
      debugShowCheckedModeBanner: false,
      theme: base.copyWith(
        scaffoldBackgroundColor: _bg,
        appBarTheme: base.appBarTheme.copyWith(
          backgroundColor: _bg,
          foregroundColor: _ink,
          elevation: 0
        ),
        textTheme: textTheme,
        filledButtonTheme: FilledButtonThemeData(
          style: FilledButton.styleFrom(
            backgroundColor: _primary,
            foregroundColor: Colors.white,
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10))
          )
        ),
        cardTheme: base.cardTheme.copyWith(
          color: const Color(0xFFFFFDF9),
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18))
        )
      ),
      home: const DevLoginScreen()
    );
  }
}
