import 'package:app_links/app_links.dart';

import 'screens/notifications_screen.dart';

/// mob-24: minimal external deep-link scheme — `clothmarket://open/orders/<id>`
/// and `clothmarket://open/stock/<sku>`. Universal links are deliberately out
/// of scope (no owned domain / push infra yet); in-app notification taps use
/// [NotificationTarget] directly without this parser.
NotificationTarget? parseDeepLink(Uri uri) {
  if (uri.scheme != 'clothmarket' || uri.host != 'open') return null;
  final seg = uri.pathSegments;
  if (seg.length == 2 && seg[0] == 'orders') {
    return NotificationTarget(tab: 2, search: seg[1]);
  }
  if (seg.length == 2 && seg[0] == 'stock') {
    return NotificationTarget(tab: 1, search: seg[1]);
  }
  return null;
}

bool _captureStarted = false;

/// AUD-C1-034: capture external deep links at APP-ROOT level, not inside
/// HomeShell. On a cold start with no saved session the app boots to
/// DevLoginScreen and nothing subscribed to the link stream — the target was
/// silently dropped. This runs from main() before runApp so the initial link
/// AND running-app links land in the module-level [pendingNavTarget] buffer,
/// which HomeShell drains when it mounts (after sign-in).
void startDeepLinkCapture() {
  if (_captureStarted) return;
  _captureStarted = true;
  final links = AppLinks();
  links.getInitialLink().then((u) {
    if (u != null) pendingNavTarget.value = parseDeepLink(u);
  }).catchError((_) {
    // Deep links are a convenience; never let link capture crash the boot.
  });
  links.uriLinkStream.listen((u) {
    pendingNavTarget.value = parseDeepLink(u);
  });
}
