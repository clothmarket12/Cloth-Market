import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

import '../api.dart';
import '../l10n/app_localizations.dart';
import '../models.dart';
import '../widgets/async_states.dart';
import '../widgets/freshness.dart';
import '../widgets/manager_pin_dialog.dart';
import '../widgets/notif_bell.dart';

// F-12 / F-50: Direct status transitions exclude 'delivered' because delivery
// must go through /orders/:id/cod-delivered to record COD reconciliation and
// platform commission.
// F-12 / F-50 / ARCH-012: Direct status transitions mirror
// DIRECT_ORDER_TRANSITIONS in packages/shared/src/contracts.ts (source of
// truth). Parity is enforced by test/order_transitions_parity_test.dart
// against packages/shared/golden-vectors.json. 'delivered' is excluded
// because delivery must go through /orders/:id/cod-delivered to record COD
// reconciliation and platform commission.
const Map<String, List<String>> directOrderTransitions = {
  'pending': ['confirmed', 'cancelled'],
  'confirmed': ['processing', 'cancelled'],
  'processing': ['cancelled'],
  'shipped': ['cancelled'],
  'delivered': <String>[],
  'cancelled': <String>[],
  'returned': <String>[],
};

class OrdersScreen extends StatefulWidget {
  const OrdersScreen({
    super.key,
    this.refreshSignal,
    this.tabIndex = 1,
    this.searchSeed,
  });

  final ValueListenable<int>? refreshSignal;
  final int tabIndex;

  /// mob-24: a deep-linked order number pre-fills the search field.
  final ValueListenable<String?>? searchSeed;

  @override
  State<OrdersScreen> createState() => _OrdersScreenState();
}

class _OrdersScreenState extends State<OrdersScreen> {
  final TextEditingController _query = TextEditingController();
  String _statusFilter = '';
  int _page = 1;
  int _total = 0;
  late Future<List<Order>> _future = _load();

  /// SYS-PERF-007: tab switches within this window reuse the loaded page.
  DateTime? _lastLoadedAt;
  bool get _isFresh =>
      _lastLoadedAt != null &&
      DateTime.now().difference(_lastLoadedAt!) < tabRefreshWindow;

  @override
  void initState() {
    super.initState();
    widget.refreshSignal?.addListener(_onTabChanged);
    widget.searchSeed?.addListener(_onSearchSeed);
  }

  @override
  void dispose() {
    _query.dispose();
    widget.refreshSignal?.removeListener(_onTabChanged);
    widget.searchSeed?.removeListener(_onSearchSeed);
    super.dispose();
  }

  void _onTabChanged() {
    if (widget.refreshSignal?.value != widget.tabIndex) return;
    if (_isFresh) return;
    setState(() {
      _future = _load();
    });
  }

  /// mob-24 review fix: the deep link must ALSO clear a stale status filter —
  /// searching 'order X' under status=delivered would land on zero results.
  void _onSearchSeed() {
    final v = widget.searchSeed?.value;
    if (v == null || v.isEmpty) return;
    _query.text = v;
    _statusFilter = '';
    _page = 1;
    setState(() {
        _future = _load();
      });
  }

  Future<List<Order>> _load() async {
    final params = <String>[
      'page=$_page',
      'page_size=20',
      if (_statusFilter.isNotEmpty) 'status=${Uri.encodeComponent(_statusFilter)}',
      if (_query.text.trim().isNotEmpty) 'q=${Uri.encodeComponent(_query.text.trim())}',
    ];
    final data = await api.get('/orders?${params.join('&')}');
    final meta = data['meta'] as Map<String, dynamic>?;
    final total = (meta?['total'] as num?)?.toInt() ?? 0;
    // cs-08 pattern: the pager footer is a Column sibling of the
    // FutureBuilder, so the total must be published through a parent
    // rebuild — mob-17 regression fix.
    if (mounted && total != _total) setState(() => _total = total);
    final orders = (data['data'] as List<dynamic>)
        .map((o) => Order.fromJson(o as Map<String, dynamic>))
        .toList();
    _lastLoadedAt = DateTime.now();
    return orders;
  }

  Future<void> _act(Order order, String to) async {
    String? elevationToken;
    try {
      for (int attempt = 0; attempt < 2; attempt++) {
        try {
          await api.post(
            '/orders/${order.id}/status',
            {'to': to},
            extra: elevationToken != null && elevationToken.isNotEmpty
                ? {'X-Elevation-Token': elevationToken}
                : const {},
          );
          break;
        } on ApiException catch (e) {
          // SYS3-MOB-002: cancelling a PAID order is a money-path mutation
          // gated server-side (owner/manager/admin or PIN elevation). Prompt
          // only on PIN_REQUIRED — the paid/unpaid decision stays server-side.
          if (e.code == 'PIN_REQUIRED' && to == 'cancelled' && attempt == 0) {
            if (!mounted) return;
            final l10n = AppLocalizations.of(context)!;
            final token = await promptManagerPinElevation(
              context,
              title: l10n.managerAuthorization,
              reason: l10n.paidCancelElevationReason,
            );
            if (token == null) return;
            elevationToken = token;
            continue;
          }
          rethrow;
        }
      }
      setState(() {
        _future = _load();
      });
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(e.toString())));
      }
    }
  }

  /// Maps backend order status tokens to localized labels. The English
  /// values are identical to the raw tokens, so nothing changes in English.
  String _statusLabel(String status) {
    final l10n = AppLocalizations.of(context)!;
    switch (status) {
      case 'pending':
        return l10n.statusPending;
      case 'confirmed':
        return l10n.statusConfirmed;
      case 'processing':
        return l10n.statusProcessing;
      case 'shipped':
        return l10n.statusShipped;
      case 'delivered':
        return l10n.statusDelivered;
      case 'returned':
        return l10n.statusReturned;
      case 'refunded':
        return l10n.statusRefunded;
      case 'cancelled':
        return l10n.statusCancelled;
      default:
        return status;
    }
  }

  /// mob-21: localize the order source token; unknown future sources keep
  /// their raw value instead of crashing.
  String _sourceLabel(String source) {
    final l10n = AppLocalizations.of(context)!;
    switch (source) {
      case 'pos':
        return l10n.sourcePos;
      case 'storefront':
        return l10n.sourceStorefront;
      case 'marketplace':
        return l10n.sourceMarketplace;
      default:
        return source;
    }
  }

  Future<void> _fulfill(Order order) async {
    final courierCtrl = TextEditingController(text: 'TCS');
    final trackingCtrl = TextEditingController(text: 'TRK-${order.number}');
    final l10n = AppLocalizations.of(context)!;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(l10n.fulfillTitle(order.number)),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            TextField(
              controller: courierCtrl,
              decoration: InputDecoration(labelText: l10n.courierLabel),
            ),
            const SizedBox(height: 8),
            TextField(
              controller: trackingCtrl,
              textDirection: TextDirection.ltr,
              decoration: InputDecoration(labelText: l10n.trackingNumber),
            ),
          ],
        ),
        actions: [
          TextButton(
              onPressed: () => Navigator.of(ctx).pop(false), child: Text(l10n.cancel)),
          FilledButton(
              onPressed: () => Navigator.of(ctx).pop(true), child: Text(l10n.dispatch)),
        ],
      ),
    );
    final courier = courierCtrl.text.trim();
    final trackingNo = trackingCtrl.text.trim();
    courierCtrl.dispose();
    trackingCtrl.dispose();
    if (confirmed != true || courier.isEmpty || trackingNo.isEmpty) return;
    try {
      await api.post('/orders/${order.id}/fulfill', {
        'courier': courier,
        'tracking_no': trackingNo,
      });
      setState(() {
        _future = _load();
      });
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(e.toString())));
      }
    }
  }

  Future<void> _codDelivered(Order order) async {
    int collectedPaisa = 0;
    if (order.codFlag) {
      final l10n = AppLocalizations.of(context)!;
      // SYS-UX-013: prefill with the exact total to two decimals — whole-rupee
      // rounding silently over/under-recorded up to 50 paisa per delivery.
      final amountCtrl = TextEditingController(
        text: (order.totalPaisa / 100).toStringAsFixed(2),
      );
      final confirmed = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text(l10n.codDeliveryTitle(order.number)),
          content: TextField(
            controller: amountCtrl,
            keyboardType: const TextInputType.numberWithOptions(decimal: true),
            textDirection: TextDirection.ltr,
            decoration: InputDecoration(
              labelText: l10n.cashCollectedLabel(
                  (order.totalPaisa / 100).toStringAsFixed(2)),
            ),
          ),
          actions: [
            TextButton(
                onPressed: () => Navigator.of(ctx).pop(false),
                child: Text(l10n.cancel)),
            FilledButton(
                onPressed: () => Navigator.of(ctx).pop(true),
                child: Text(l10n.confirm)),
          ],
        ),
      );
      // SYS-UX-013: exact decimal-string parse (no binary-double rounding).
      final parsed = parsePaisaFromDecimalString(amountCtrl.text);
      amountCtrl.dispose();
      if (confirmed != true || parsed == null) return;
      collectedPaisa = parsed;
    }
    String? elevationToken;
    try {
      for (int attempt = 0; attempt < 2; attempt++) {
        try {
          await api.post(
            '/orders/${order.id}/cod-delivered',
            {'cod_amount_paisa': collectedPaisa},
            extra: elevationToken != null && elevationToken.isNotEmpty
                ? {'X-Elevation-Token': elevationToken}
                : const {},
          );
          break;
        } on ApiException catch (e) {
          // SYS3-MOB-001: the COD cash-collection path is gated server-side
          // (owner/manager/admin role OR a single-use PIN elevation token).
          // Staff/cashier roles get 403 PIN_REQUIRED and must elevate to
          // record the collected cash (parity with returns/void/stock).
          if (e.code == 'PIN_REQUIRED' && attempt == 0) {
            if (!mounted) return;
            final l10n = AppLocalizations.of(context)!;
            final token = await promptManagerPinElevation(
              context,
              title: l10n.managerAuthorization,
              reason: l10n.codDeliveredElevationReason,
            );
            if (token == null) return;
            elevationToken = token;
            continue;
          }
          rethrow;
        }
      }
      setState(() {
        _future = _load();
      });
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(e.toString())));
      }
    }
  }

  Future<void> _issuePickupCode(Order order) async {
    try {
      final res = await api.post('/orders/${order.id}/pickup-code', {});
      final code = res['code']?.toString() ?? '';
      if (!mounted) return;
      final l10n = AppLocalizations.of(context)!;
      await showDialog<void>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text(l10n.pickupOtpTitle(order.number)),
          content: Text(l10n.pickupCodeMessage(code)),
          actions: [
            TextButton(
                onPressed: () => Navigator.of(ctx).pop(), child: Text(l10n.close)),
          ],
        ),
      );
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(e.toString())));
      }
    }
  }

  Future<void> _verifyPickupCode(Order order) async {
    final codeCtrl = TextEditingController();
    final l10n = AppLocalizations.of(context)!;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(l10n.verifyPickupTitle(order.number)),
        content: TextField(
          controller: codeCtrl,
          keyboardType: TextInputType.number,
          textDirection: TextDirection.ltr,
          decoration: InputDecoration(
            labelText: l10n.enterPickupOtp,
          ),
        ),
        actions: [
          TextButton(
              onPressed: () => Navigator.of(ctx).pop(false), child: Text(l10n.cancel)),
          FilledButton(
              onPressed: () => Navigator.of(ctx).pop(true), child: Text(l10n.verify)),
        ],
      ),
    );
    final code = codeCtrl.text.trim();
    codeCtrl.dispose();
    if (confirmed != true || code.isEmpty) return;
    try {
      await api.post('/orders/${order.id}/pickup-code', {'code': code});
      setState(() {
        _future = _load();
      });
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(e.toString())));
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;
    return Scaffold(
      appBar: AppBar(
        title: Text(l10n.tabOrders),
        actions: const [NotifBell()],
      ),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 8),
            child: Row(
              children: [
                Expanded(
                  child: TextField(
                    controller: _query,
                    decoration: InputDecoration(
                      labelText: l10n.ordersSearchHint,
                      isDense: true,
                      border: const OutlineInputBorder(),
                    ),
                    onSubmitted: (_) => setState(() {
                      _page = 1;
                      _future = _load();
                    }),
                  ),
                ),
                const SizedBox(width: 8),
                DropdownButton<String>(
                  value: _statusFilter,
                  items: [
                    DropdownMenuItem(value: '', child: Text(l10n.filterAll)),
                    DropdownMenuItem(
                        value: 'pending', child: Text(l10n.statusPending)),
                    DropdownMenuItem(
                        value: 'confirmed', child: Text(l10n.statusConfirmed)),
                    DropdownMenuItem(
                        value: 'processing', child: Text(l10n.statusProcessing)),
                    DropdownMenuItem(
                        value: 'shipped', child: Text(l10n.statusShipped)),
                    DropdownMenuItem(
                        value: 'delivered', child: Text(l10n.statusDelivered)),
                    DropdownMenuItem(
                        value: 'returned', child: Text(l10n.statusReturned)),
                    DropdownMenuItem(
                        value: 'cancelled', child: Text(l10n.statusCancelled)),
                  ],
                  onChanged: (v) => setState(() {
                    _statusFilter = v ?? '';
                    _page = 1;
                    _future = _load();
                  }),
                ),
              ],
            ),
          ),
          Expanded(
            child: RefreshIndicator(
              onRefresh: () async => setState(() {
        _future = _load();
      }),
              child: FutureBuilder<List<Order>>(
                future: _future,
                builder: (context, snapshot) {
                  if (snapshot.hasError) {
                    // SYS-UX-006: scrollable + Retry (pull-to-refresh works).
                    return errorRetryView(
                      context,
                      error: snapshot.error!,
                      onRetry: () => setState(() {
                        _page = 1;
                        _future = _load();
                      }),
                    );
                  }
                  if (!snapshot.hasData) {
                    return const Center(child: CircularProgressIndicator());
                  }
                  final orders = snapshot.data!;
                  if (orders.isEmpty) {
                    // SYS-UX-006: scrollable empty state so a new order can be
                    // pulled into view.
                    return emptyStateView(
                      context,
                      message: l10n.noOrders,
                      icon: Icons.receipt_long_outlined,
                    );
                  }
                  return ListView.separated(
                    itemCount: orders.length,
                    separatorBuilder: (_, _) => const Divider(height: 1),
                    itemBuilder: (context, i) {
                      final o = orders[i];
                      return ListTile(
                        title: Text(l10n.orderNumberStatus(o.number, _statusLabel(o.status))),
                        subtitle: Text(
                            l10n.orderSourcePrice(_sourceLabel(o.source), formatPaisa(o.totalPaisa))),
                        trailing: Wrap(
                          spacing: 4,
                          children: [
                            if (o.status == 'confirmed' || o.status == 'processing')
                              OutlinedButton(
                                onPressed: () => _issuePickupCode(o),
                                child: Text(l10n.pickupOtp),
                              ),
                            if (o.status == 'confirmed' || o.status == 'processing')
                              OutlinedButton(
                                onPressed: () => _verifyPickupCode(o),
                                child: Text(l10n.verifyPickup),
                              ),
                            if (o.status == 'processing')
                              FilledButton.tonal(
                                onPressed: () => _fulfill(o),
                                child: Text(l10n.ship),
                              ),
                            if (o.status == 'shipped')
                              FilledButton.tonal(
                                onPressed: () => _codDelivered(o),
                                child: Text(l10n.markDelivered),
                              ),
                            // Defense-in-depth: the ?? [] fallback is only
                            // reachable for unknown statuses; the known keys
                            // are pinned by the golden-vector parity test.
                            ...(directOrderTransitions[o.status] ?? const <String>[]).map(
                              (to) => FilledButton.tonal(
                                onPressed: () => _act(o, to),
                                child: Text(_statusLabel(to)),
                              ),
                            ),
                          ],
                        ),
                      );
                    },
                  );
                },
              ),
            ),
          ),
          if (_total > 20)
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
              child: Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  TextButton(
                    onPressed: _page > 1
                        ? () => setState(() {
                              _page -= 1;
                              _future = _load();
                            })
                        : null,
                    child: Text(l10n.previous),
                  ),
                  Text(l10n.pageInfo(_page, _total)),
                  TextButton(
                    onPressed: _page * 20 < _total
                        ? () => setState(() {
                              _page += 1;
                              _future = _load();
                            })
                        : null,
                    child: Text(l10n.next),
                  ),
                ],
              ),
            ),
        ],
      ),
    );
  }
}
