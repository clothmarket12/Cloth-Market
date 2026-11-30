import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

import '../api.dart';
import '../l10n/app_localizations.dart';
import '../widgets/async_states.dart';
import '../widgets/freshness.dart';
import '../widgets/ltr_text.dart';
import '../widgets/notif_bell.dart';

class TodayScreen extends StatefulWidget {
  const TodayScreen({
    super.key,
    this.refreshSignal,
    this.tabIndex = 4,
    this.onNavigateTab,
  });

  /// When set, the screen re-fetches each time this notifier changes to
  /// [tabIndex] (i.e. the user taps the Today tab).
  final ValueListenable<int>? refreshSignal;
  final int tabIndex;
  final ValueChanged<int>? onNavigateTab;

  @override
  State<TodayScreen> createState() => _TodayScreenState();
}

class _TodayScreenState extends State<TodayScreen> {
  late Future<Map<String, dynamic>> _future = _load();

  /// SYS-PERF-007: timestamp of the last successful load (tab switches within
  /// [tabRefreshWindow] reuse it instead of re-requesting the KPIs).
  DateTime? _lastLoadedAt;
  bool get _isFresh =>
      _lastLoadedAt != null &&
      DateTime.now().difference(_lastLoadedAt!) < tabRefreshWindow;

  @override
  void initState() {
    super.initState();
    widget.refreshSignal?.addListener(_onTabChanged);
  }

  @override
  void dispose() {
    widget.refreshSignal?.removeListener(_onTabChanged);
    super.dispose();
  }

  void _onTabChanged() {
    if (widget.refreshSignal?.value != widget.tabIndex) return;
    if (_isFresh) return;
    setState(() {
      _future = _load();
    });
  }

  Future<Map<String, dynamic>> _load() async {
    final data = (await api.get('/dashboard/kpis')) as Map<String, dynamic>;
    _lastLoadedAt = DateTime.now();
    return data;
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;
    return Scaffold(
      appBar: AppBar(
        title: Text(l10n.tabToday),
        actions: const [NotifBell()],
      ),
      body: RefreshIndicator(
        onRefresh: () async {
          setState(() {
            _future = _load();
          });
        },
        child: FutureBuilder<Map<String, dynamic>>(
          future: _future,
          builder: (context, snapshot) {
            if (snapshot.hasError) {
              // SYS-UX-006: scrollable + Retry so the RefreshIndicator works
              // and a transient first-load failure is recoverable in place.
              return errorRetryView(
                context,
                error: snapshot.error!,
                onRetry: () => setState(() {
                  _future = _load();
                }),
              );
            }
            if (!snapshot.hasData) {
              return const Center(child: CircularProgressIndicator());
            }
            final k = snapshot.data!;
            final mix = (k['paymentMix'] as Map<String, dynamic>? ?? const {});
            final cards = <({String label, String value, int? navTab, bool highlight})>[
              (
                label: l10n.salesToday,
                value: formatPaisa((k['salesPaisa'] as num).toInt()),
                navTab: null,
                highlight: false,
              ),
              (
                label: l10n.tabOrders,
                value: k['orders'].toString(),
                navTab: null,
                highlight: false,
              ),
              (
                label: l10n.avgOrder,
                value: formatPaisa((k['avgOrderPaisa'] as num).toInt()),
                navTab: null,
                highlight: false,
              ),
              (
                label: l10n.lowStock,
                value: k['lowStockCount'].toString(),
                navTab: 1,
                highlight: (k['lowStockCount'] as num) > 0,
              ),
              (
                label: l10n.refunds,
                value: formatPaisa((k['refundsPaisa'] as num).toInt()),
                navTab: 3,
                highlight: false,
              ),
            ];
            return ListView(
              padding: const EdgeInsets.all(16),
              children: [
                GridView.count(
                  crossAxisCount: 2,
                  shrinkWrap: true,
                  physics: const NeverScrollableScrollPhysics(),
                  mainAxisSpacing: 12,
                  crossAxisSpacing: 12,
                  childAspectRatio: 1.6,
                  children: cards
                      .map((c) {
                        return Card(
                          child: InkWell(
                            borderRadius: BorderRadius.circular(12),
                            onTap: c.navTab == null
                                ? null
                                : () => widget.onNavigateTab?.call(c.navTab!),
                            child: Padding(
                              padding: const EdgeInsets.all(12),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                mainAxisAlignment: MainAxisAlignment.center,
                                children: [
                                  Text(c.label,
                                      style: Theme.of(context).textTheme.bodySmall),
                                  FittedBox(
                                    fit: BoxFit.scaleDown,
                                    alignment: AlignmentDirectional.centerStart,
                                    child: LtrText(
                                      c.value,
                                      style: Theme.of(context)
                                          .textTheme
                                          .titleLarge
                                          ?.copyWith(
                                              color: c.highlight
                                                  ? const Color(0xFFC47F17)
                                                  : null),
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          ),
                        );
                      })
                      .toList(),
                ),
                const SizedBox(height: 16),
                Text(l10n.paymentMix, style: Theme.of(context).textTheme.titleMedium),
                if (mix.isEmpty) Text(l10n.noPayments),
                ...mix.entries.map((e) => ListTile(
                      dense: true,
                      title: Text(e.key),
                      trailing: LtrText(formatPaisa((e.value as num).toInt())),
                    )),
                if ((k['lowStockItems'] as List<dynamic>? ?? const []).isNotEmpty) ...[
                  const SizedBox(height: 16),
                  Text(l10n.lowStockAlerts, style: Theme.of(context).textTheme.titleMedium),
                  ...(k['lowStockItems'] as List<dynamic>).map((item) {
                    final m = item as Map<String, dynamic>;
                    return ListTile(
                      dense: true,
                      title: Text(l10n.cartLineTitle(
                          '${m['productName'] ?? ''}', '${m['sku'] ?? ''}')),
                      trailing: LtrText(l10n.stockLeftMin(
                          (m['stock'] as num?)?.toInt() ?? 0,
                          (m['threshold'] as num?)?.toInt() ?? 0)),
                      onTap: () => widget.onNavigateTab?.call(1),
                    );
                  }),
                ],
              ],
            );
          },
        ),
      ),
    );
  }
}
