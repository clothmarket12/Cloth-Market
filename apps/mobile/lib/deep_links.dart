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
