import 'package:flutter/widgets.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// SharedPreferences key for the user's chosen UI language ('en' | 'ur').
const String languagePrefKey = 'cm-lang';

/// Shared notifier for the active app locale.
///
/// [ClothMarketApp] listens to it so the language toggle on the login screen
/// can rebuild the whole MaterialApp (including Directionality) immediately.
final ValueNotifier<Locale?> appLocale = ValueNotifier<Locale?>(null);

/// Locale resolution order:
///   1. stored user choice (`cm-lang` in SharedPreferences),
///   2. the device locale, but only if it is Urdu,
///   3. English.
Locale resolveLocale(String? stored) {
  if (stored == 'ur') return const Locale('ur');
  if (stored == 'en') return const Locale('en');
  final device = WidgetsBinding.instance.platformDispatcher.locale;
  if (device.languageCode == 'ur') return const Locale('ur');
  return const Locale('en');
}

/// Persists the chosen language immediately (pattern matches [saveConnection]).
Future<void> saveLanguage(String languageCode) async {
  final prefs = await SharedPreferences.getInstance();
  await prefs.setString(languagePrefKey, languageCode);
}

/// Reads the persisted choice and resolves the effective locale.
/// Never throws — falls back to the device locale / English.
Future<Locale> loadResolvedLocale() async {
  try {
    final prefs = await SharedPreferences.getInstance();
    return resolveLocale(prefs.getString(languagePrefKey));
  } catch (_) {
    return resolveLocale(null);
  }
}
