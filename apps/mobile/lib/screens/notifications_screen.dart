import 'package:flutter/material.dart';

import '../api.dart';
import '../l10n/app_localizations.dart';
import '../widgets/ltr_text.dart';

/// mob-24: where a tapped notification should navigate (tab + search seed).
class NotificationTarget {
  const NotificationTarget({required this.tab, required this.search});

  final int tab;
  final String search;
}

/// HomeShell listens to this and switches to the target tab, pre-filling the
/// search field. Global on purpose — the inbox may be pushed from any tab's
/// bell, and the shell is the only widget that owns tab switching.
final ValueNotifier<NotificationTarget?> pendingNavTarget =
    ValueNotifier<NotificationTarget?>(null);

/// Maps a notification template + payload to a navigation target, or null
/// when the payload has nothing to deep-link to (unknown template, missing
/// order/sku). 'sale_completed' carries {order, total} but intentionally
/// maps to null: jumping to a completed POS sale's order row adds noise.
NotificationTarget? notificationTarget(String template, Map<String, dynamic> payload) {
  final order = payload['order']?.toString();
  final sku = payload['sku']?.toString();
  switch (template) {
    case 'low_stock':
      return (sku != null && sku.isNotEmpty) ? NotificationTarget(tab: 1, search: sku) : null;
    case 'order_placed':
    case 'order_shipped':
    case 'order_delivered':
    case 'order_cancelled':
    case 'pickup_code_issued':
    case 'return_approved':
    case 'return_rejected':
      return (order != null && order.isNotEmpty) ? NotificationTarget(tab: 2, search: order) : null;
    default:
      return null;
  }
}

/// In-app notification inbox (E12).
///
/// Fetches `GET /notifications?limit=50` and renders each row client-side
/// from its `template` + `payload` using the localized `notif.*` catalogue.
/// Unread rows get a colored leading dot and a bolder title; tapping a row
/// optimistically marks it read via `POST /notifications/:id/read` and fires
/// [onOpen] for deep-linking consumers (mob-24).
class NotificationsScreen extends StatefulWidget {
  const NotificationsScreen({super.key, this.onOpen});

  final void Function(String template, Map<String, dynamic> payload)? onOpen;

  @override
  State<NotificationsScreen> createState() => _NotificationsScreenState();
}

class _Notification {
  _Notification({
    required this.id,
    required this.template,
    required this.payload,
    required this.createdAt,
    this.readAt,
  });

  final String id;
  final String template;
  final Map<String, dynamic> payload;
  final String createdAt;
  String? readAt;

  bool get unread => readAt == null || readAt!.isEmpty;
}

/// Payload keys whose values must keep left-to-right order inside RTL text
/// (order numbers, totals, SKUs, tracking/pickup codes, dates, plan names).
/// Free-text keys like `reason` and `shop` stay direction-sensitive so Urdu
/// words keep their natural order.
const Set<String> _ltrKeys = {
  'order',
  'total',
  'tracking',
  'sku',
  'stock',
  'code',
  'until',
  'plan',
  'resolution',
  'm',
  'h',
  'd',
};

class _NotificationsScreenState extends State<NotificationsScreen> {
  /// Null while the first load is in flight.
  List<_Notification>? _items;
  bool _initialError = false;

  @override
  void initState() {
    super.initState();
    _load(initial: true);
  }

  List<_Notification> _parse(dynamic body) {
    final raw = body is Map && body['data'] is List
        ? body['data'] as List<dynamic>
        : body as List<dynamic>;
    return raw.map((e) {
      final m = Map<String, dynamic>.from(e as Map);
      return _Notification(
        id: (m['id'] ?? '').toString(),
        template: (m['template'] ?? '').toString(),
        payload: m['payload'] is Map
            ? Map<String, dynamic>.from(m['payload'] as Map)
            : const <String, dynamic>{},
        createdAt: (m['createdAt'] ?? '').toString(),
        readAt: m['readAt']?.toString(),
      );
    }).toList();
  }

  /// [initial] failures (first load / retry) render the inline error view;
  /// pull-to-refresh failures surface as a SnackBar and keep the current list.
  Future<void> _load({bool initial = false}) async {
    try {
      final body = await api.get('/notifications?limit=50');
      final items = _parse(body);
      if (!mounted) return;
      setState(() {
        _items = items;
        _initialError = false;
      });
    } catch (e) {
      if (!mounted) return;
      if (initial) {
        setState(() => _initialError = true);
      } else {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(e.toString())));
      }
    }
  }

  Future<void> _markRead(_Notification n) async {
    if (!n.unread) return;
    final previous = n.readAt;
    setState(() {
      n.readAt = DateTime.now().toUtc().toIso8601String();
    });
    try {
      await api.post('/notifications/${n.id}/read', const {});
    } catch (e) {
      if (!mounted) return;
      setState(() => n.readAt = previous);
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(e.toString())));
    }
  }

  Future<void> _markAllRead() async {
    final items = _items;
    if (items == null || !items.any((n) => n.unread)) return;
    final previous = {for (final n in items) n.id: n.readAt};
    setState(() {
      for (final n in items) {
        if (n.unread) {
          n.readAt = DateTime.now().toUtc().toIso8601String();
        }
      }
    });
    try {
      await api.post('/notifications/read-all', const {});
    } catch (e) {
      if (!mounted) return;
      setState(() {
        for (final n in items) {
          n.readAt = previous[n.id];
        }
      });
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(e.toString())));
    }
  }

  /// Returns the localized message pattern with its `{var}` placeholders
  /// intact, or null for unknown templates. Placeholder names match the
  /// backend payload keys exactly.
  String? _templateText(AppLocalizations l10n, String template) {
    switch (template) {
      case 'sale_completed':
        return l10n.notifSaleCompleted('{order}', '{total}');
      case 'order_placed':
        return l10n.notifOrderPlaced('{order}', '{total}');
      case 'order_shipped':
        return l10n.notifOrderShipped('{order}', '{tracking}');
      case 'order_delivered':
        return l10n.notifOrderDelivered('{order}', '{shop}');
      case 'order_cancelled':
        return l10n.notifOrderCancelled('{order}');
      case 'return_approved':
        return l10n.notifReturnApproved('{order}', '{resolution}');
      case 'return_rejected':
        return l10n.notifReturnRejected('{order}', '{reason}');
      case 'subscription_activated':
        return l10n.notifSubscriptionActivated('{plan}', '{until}');
      case 'subscription_cancelled':
        return l10n.notifSubscriptionCancelled('{plan}');
      case 'low_stock':
        return l10n.notifLowStock('{sku}', '{stock}');
      case 'pickup_code_issued':
        return l10n.notifPickupCodeIssued('{order}', '{shop}', '{code}');
      default:
        return null;
    }
  }

  /// Payload values as strings; the backend sends `total` as raw paisa
  /// (e.g. 275000), so it is formatted as rupees before rendering.
  static Map<String, String> _payloadValues(Map<String, dynamic> payload) =>
      payload.map((k, v) {
        final s = v?.toString() ?? '';
        if (k == 'total' && RegExp(r'^\d+$').hasMatch(s)) {
          return MapEntry(k, formatPaisa(int.parse(s)));
        }
        return MapEntry(k, s);
      });

  /// Renders [pattern], replacing `{key}` placeholders with payload values.
  /// LTR-keys (numbers/codes) render through [LtrText] so they keep their
  /// natural order inside RTL Urdu messages.
  Text _richMessage(String pattern, Map<String, String> values, TextStyle? style,
      {Key? key}) {
    final spans = <InlineSpan>[];
    var cursor = 0;
    for (final m in RegExp(r'\{(\w+)\}').allMatches(pattern)) {
      if (m.start > cursor) {
        spans.add(TextSpan(text: pattern.substring(cursor, m.start)));
      }
      final keyName = m.group(1)!;
      final value = values[keyName] ?? '';
      if (_ltrKeys.contains(keyName)) {
        spans.add(WidgetSpan(
          alignment: PlaceholderAlignment.baseline,
          baseline: TextBaseline.alphabetic,
          child: LtrText(value, style: style),
        ));
      } else {
        spans.add(TextSpan(text: value));
      }
      cursor = m.end;
    }
    if (cursor < pattern.length) {
      spans.add(TextSpan(text: pattern.substring(cursor)));
    }
    return Text.rich(
      TextSpan(style: style, children: spans),
      key: key,
      maxLines: 2,
      overflow: TextOverflow.ellipsis,
    );
  }

  Widget _message(_Notification n, AppLocalizations l10n, TextStyle? style) {
    final templateText = _templateText(l10n, n.template);
    if (templateText == null) {
      // Unknown template: degrade gracefully to the payload key/value pairs.
      final values = _payloadValues(n.payload);
      final fallback = values.isEmpty
          ? n.template
          : values.entries.map((e) => '${e.key}: ${e.value}').join(' · ');
      return Text(
        fallback,
        key: ValueKey('msg-${n.id}'),
        style: style,
        maxLines: 2,
        overflow: TextOverflow.ellipsis,
      );
    }
    return _richMessage(
      templateText,
      _payloadValues(n.payload),
      style,
      key: ValueKey('msg-${n.id}'),
    );
  }

  /// Relative timestamp: "just now / xm / xh / xd" via l10n, with the
  /// numeric part rendered LTR.
  Widget _timeWidget(_Notification n, AppLocalizations l10n) {
    final at = DateTime.tryParse(n.createdAt)?.toUtc();
    if (at == null) return const SizedBox.shrink();
    final diff = DateTime.now().toUtc().difference(at);
    if (diff.inSeconds < 60) return Text(l10n.notifTimeNow);
    if (diff.inMinutes < 60) {
      return _richMessage(l10n.notifTimeMin('{m}'), {'m': '${diff.inMinutes}'}, null);
    }
    if (diff.inHours < 24) {
      return _richMessage(l10n.notifTimeHour('{h}'), {'h': '${diff.inHours}'}, null);
    }
    return _richMessage(l10n.notifTimeDay('{d}'), {'d': '${diff.inDays}'}, null);
  }

  Widget _tile(_Notification n, AppLocalizations l10n, ThemeData theme) {
    final style = theme.textTheme.bodyMedium?.copyWith(
      fontWeight: n.unread ? FontWeight.w700 : FontWeight.w400,
    );
    return ListTile(
      leading: Container(
        key: ValueKey('dot-${n.id}'),
        width: 12,
        height: 12,
        decoration: BoxDecoration(
          shape: BoxShape.circle,
          color: n.unread ? theme.colorScheme.primary : Colors.transparent,
        ),
      ),
      title: _message(n, l10n, style),
      subtitle: _timeWidget(n, l10n),
      onTap: () {
        _markRead(n);
        widget.onOpen?.call(n.template, n.payload);
      },
    );
  }

  Widget _body(AppLocalizations l10n, List<_Notification>? items) {
    if (_initialError && items == null) {
      return ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        children: [
          SizedBox(
            height: 320,
            child: Center(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  const Icon(Icons.cloud_off_outlined, size: 40),
                  const SizedBox(height: 8),
                  Text(l10n.notifLoadError),
                  const SizedBox(height: 12),
                  FilledButton(
                    onPressed: () {
                      setState(() => _initialError = false);
                      _load(initial: true);
                    },
                    child: Text(l10n.retry),
                  ),
                ],
              ),
            ),
          ),
        ],
      );
    }
    if (items == null) {
      return const Center(child: CircularProgressIndicator());
    }
    if (items.isEmpty) {
      return ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        children: [
          SizedBox(
            height: 320,
            child: Center(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  const Icon(Icons.notifications_none_outlined, size: 40),
                  const SizedBox(height: 8),
                  Text(l10n.notifEmpty),
                ],
              ),
            ),
          ),
        ],
      );
    }
    return ListView.builder(
      physics: const AlwaysScrollableScrollPhysics(),
      itemCount: items.length,
      itemBuilder: (context, i) => _tile(items[i], l10n, Theme.of(context)),
    );
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;
    final items = _items;
    return Scaffold(
      appBar: AppBar(
        title: Text(l10n.notifTitle),
        actions: [
          IconButton(
            icon: const Icon(Icons.done_all),
            tooltip: l10n.notifMarkAllRead,
            onPressed: items != null && items.any((n) => n.unread)
                ? _markAllRead
                : null,
          ),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: () => _load(),
        child: _body(l10n, items),
      ),
    );
  }
}
