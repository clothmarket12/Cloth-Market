import 'package:flutter/material.dart';

import '../api.dart';
import '../l10n/app_localizations.dart';
import '../screens/notifications_screen.dart';
import 'freshness.dart';

/// Shared unread badge state so the per-tab bells stay in sync.
/// Global on purpose (mob-16): HomeShell mounts every tab screen once via
/// IndexedStack, and each screen's bell reads and refreshes this ONE counter
/// instead of every bell issuing its own fetch.
class UnreadBadgeController {
  final ValueNotifier<int> count = ValueNotifier<int>(0);

  Future<void>? _inFlight;
  DateTime? _lastLoadedAt;

  /// Best-effort unread badge count; keeps the previous value on failure.
  /// The in-flight guard collapses the five per-tab initState loads into one
  /// request (review fix: 5 duplicate GETs at startup).
  ///
  /// SYS-PERF-007: a successful load is reused for [tabRefreshWindow] — tab
  /// switches no longer fire an unread-count request on every tap. Pass
  /// `force: true` for explicit refreshes (app resume, inbox return).
  Future<void> load({bool force = false}) {
    if (!force &&
        _lastLoadedAt != null &&
        DateTime.now().difference(_lastLoadedAt!) < tabRefreshWindow) {
      return Future<void>.value();
    }
    return _inFlight ??= _doLoad().whenComplete(() {
      _inFlight = null;
    });
  }

  /// Test hook: clears the freshness window so the next [load] always hits
  /// the API (module state otherwise leaks across test cases).
  void reset() {
    _lastLoadedAt = null;
    _inFlight = null;
    count.value = 0;
  }

  Future<void> _doLoad() async {
    try {
      final body = await api.get('/notifications/unread-count');
      final next =
          body is Map && body['count'] is num ? (body['count'] as num).toInt() : 0;
      if (count.value != next) count.value = next;
      _lastLoadedAt = DateTime.now();
    } catch (_) {
      // Network loss: badge simply stays as-is.
    }
  }
}

final UnreadBadgeController unreadBadge = UnreadBadgeController();

/// The shared notification bell (mob-16): each tab screen mounts one in its
/// AppBar; tapping opens the inbox and refreshes the badge on return.
class NotifBell extends StatefulWidget {
  const NotifBell({super.key});

  @override
  State<NotifBell> createState() => _NotifBellState();
}

class _NotifBellState extends State<NotifBell> {
  @override
  void initState() {
    super.initState();
    unreadBadge.count.addListener(_onCount);
    unreadBadge.load();
  }

  @override
  void dispose() {
    unreadBadge.count.removeListener(_onCount);
    super.dispose();
  }

  void _onCount() {
    if (mounted) setState(() {});
  }

  Future<void> _openInbox() async {
    await Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => NotificationsScreen(
          onOpen: (template, payload) {
            final target = notificationTarget(template, payload);
            if (target != null) {
              Navigator.of(context).pop();
              pendingNavTarget.value = target;
            }
          },
        ),
      ),
    );
    unreadBadge.load(force: true);
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;
    final count = unreadBadge.count.value;
    return IconButton(
      tooltip: l10n.notifBellTooltip,
      onPressed: _openInbox,
      icon: Badge.count(
        count: count,
        isLabelVisible: count > 0,
        child: Semantics(
          label: count > 0 ? l10n.notifUnreadBadge('$count') : l10n.notifBellTooltip,
          child: const Icon(Icons.notifications_outlined),
        ),
      ),
    );
  }
}
