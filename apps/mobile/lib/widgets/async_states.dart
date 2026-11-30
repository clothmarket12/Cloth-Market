import 'package:flutter/material.dart';

import '../l10n/app_localizations.dart';

/// SYS-UX-006: shared error / empty states for screen-level async fetches.
///
/// Both return a scrollable [ListView] with [AlwaysScrollableScrollPhysics] so
/// the enclosing [RefreshIndicator] can actually fire while an error/empty
/// state is on screen (a bare `Center` child cannot be pulled to refresh).
/// The error state carries the localized "couldn't load" explanation, the
/// technical detail underneath, and a Retry button.
Widget errorRetryView(
  BuildContext context, {
  required Object error,
  required VoidCallback onRetry,
  IconData icon = Icons.error_outline,
}) {
  final l10n = AppLocalizations.of(context)!;
  return ListView(
    physics: const AlwaysScrollableScrollPhysics(),
    children: [
      SizedBox(
        height: 320,
        child: Center(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(icon, size: 40),
                const SizedBox(height: 8),
                Text(l10n.couldNotLoad, textAlign: TextAlign.center),
                const SizedBox(height: 4),
                Text(
                  error.toString(),
                  textAlign: TextAlign.center,
                  style: Theme.of(context).textTheme.bodySmall,
                ),
                const SizedBox(height: 12),
                FilledButton(
                  onPressed: onRetry,
                  child: Text(l10n.retry),
                ),
              ],
            ),
          ),
        ),
      ),
    ],
  );
}

/// Scrollable empty state (icon + localized message). Used for lists whose
/// empty case must still support pull-to-refresh.
Widget emptyStateView(
  BuildContext context, {
  required String message,
  IconData icon = Icons.inbox_outlined,
}) {
  return ListView(
    physics: const AlwaysScrollableScrollPhysics(),
    children: [
      SizedBox(
        height: 320,
        child: Center(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(icon, size: 40),
              const SizedBox(height: 8),
              Text(message, textAlign: TextAlign.center),
            ],
          ),
        ),
      ),
    ],
  );
}
