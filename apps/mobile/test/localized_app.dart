import 'package:flutter/material.dart';

import 'package:clothmarket_mobile/l10n/app_localizations.dart';

/// Wraps a widget in a [MaterialApp] configured with the generated
/// localization delegates (English) so widget tests can resolve
/// `AppLocalizations.of(context)` lookups without network access.
Widget localizedApp(Widget home) => MaterialApp(
      localizationsDelegates: AppLocalizations.localizationsDelegates,
      supportedLocales: AppLocalizations.supportedLocales,
      locale: const Locale('en'),
      home: home,
    );
