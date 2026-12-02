import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:sentry_flutter/sentry_flutter.dart';

import 'api.dart';
import 'deep_links.dart';
import 'l10n/app_localizations.dart';
import 'locale.dart';
import 'observability/redaction.dart';
import 'offline_queue.dart';
import 'screens/dev_login.dart';
import 'screens/home_shell.dart';

// DEV-014 (6.25): crash reporting. Inert by default — the DSN is compiled in
// at release time via --dart-define=SENTRY_DSN=...; dev/profile builds and
// builds without the define skip Sentry entirely (zero behavior change).
const _sentryDsn = String.fromEnvironment('SENTRY_DSN');

void main() async {
  WidgetsFlutterBinding.ensureInitialized();
  // AUD-C1-034: capture the cold-start deep link at ROOT level — before any
  // await — so a signed-out boot to DevLoginScreen does not drop the target.
  startDeepLinkCapture();
  await loadSavedConnection(); // restore the dev API URL/identity from prefs
  final locale = await loadResolvedLocale(); // E16: restore UI language
  appLocale.value = locale;
  // mob-15: resume the saved session on cold start instead of forcing a
  // re-login. A stale access token is fine — the first 401 refreshes it,
  // and a dead session is bounced back to the login screen via
  // ApiClient.onSessionExpired.
  final hasSavedSession = (api.accessToken?.isNotEmpty ?? false) ||
      (api.refreshToken?.isNotEmpty ?? false);

  if (_sentryDsn.isNotEmpty && kReleaseMode) {
    // SentryFlutter.init wraps the app runner in runZonedGuarded and wires
    // FlutterError.onError; uncaught zones and framework errors ship to the
    // DSN while the app keeps its normal start-up path.
    await SentryFlutter.init(
      (options) {
        options.dsn = _sentryDsn;
        options.tracesSampleRate = 0.1;
        // SYS2-SEC-001: carry the API's observability redaction standard to
        // the client — emails and 10+ digit runs are masked in message,
        // exception, stack, extra, tags and breadcrumbs before send, so PII
        // interpolated into an error cannot leave the device raw.
        options.beforeSend = (event, hint) => redactSentryEvent(event);
      },
      appRunner: () => runApp(ClothMarketApp(locale: locale, signedIn: hasSavedSession))
    );
  } else {
    runApp(ClothMarketApp(locale: locale, signedIn: hasSavedSession));
  }
}

// ClothMarket design tokens (see mockups/assets/design-tokens.css)
const _primary = Color(0xFF0E6F66);
const _bg = Color(0xFFF6F4EF);
const _ink = Color(0xFF161F2B);

class ClothMarketApp extends StatefulWidget {
  const ClothMarketApp({super.key, this.locale, this.signedIn = false});

  /// Optional locale override (main() passes the persisted choice; tests can
  /// force a locale). When null the app listens to the shared [appLocale]
  /// notifier and otherwise falls back to the device locale.
  final Locale? locale;

  /// mob-15: true when main() restored a saved session from storage, so the
  /// app resumes straight to [HomeShell] instead of the login screen.
  final bool signedIn;

  @override
  State<ClothMarketApp> createState() => _ClothMarketAppState();
}

class _ClothMarketAppState extends State<ClothMarketApp> {
  Locale? _locale;
  final GlobalKey<NavigatorState> _navigatorKey = GlobalKey<NavigatorState>();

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
    // mob-15: when a hard 401 kills the session mid-flight, drop back to the
    // login screen (the failed refresh has already cleared the stored tokens).
    api.onSessionExpired = _handleSessionExpired;
  }

  void _handleSessionExpired() {
    // SYS3-MOB-005: a hard-401 bounce must apply the same pending-sales guard
    // as the explicit sign-out flow. If offline-queued sales (cash collected)
    // are unsynced, surface the count on the login screen so the operator
    // re-enters the SAME shop instead of silently stranding tenant-scoped
    // sales in another shop's queue.
    final unsynced = pendingSales.items
        .where((s) => s.status == 'pending' || s.status == 'failed')
        .length;
    _navigatorKey.currentState?.pushAndRemoveUntil(
      MaterialPageRoute<void>(
        builder: (_) => DevLoginScreen(
          sessionExpired: true,
          pendingSalesCount: unsynced,
        ),
      ),
      (route) => false,
    );
  }

  void _onAppLocaleChanged() {
    if (!mounted || appLocale.value == null) return;
    setState(() => _locale = appLocale.value);
  }

  @override
  void dispose() {
    if (identical(api.onSessionExpired, _handleSessionExpired)) {
      api.onSessionExpired = null;
    }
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
      navigatorKey: _navigatorKey,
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
      home: widget.signedIn ? const HomeShell() : const DevLoginScreen(),
    );
  }
}
