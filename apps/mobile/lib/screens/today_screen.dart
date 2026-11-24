import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

import '../api.dart';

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
    if (widget.refreshSignal?.value == widget.tabIndex) {
      setState(() {
        _future = _load();
      });
    }
  }

  static Future<Map<String, dynamic>> _load() async {
    return (await api.get('/dashboard/kpis')) as Map<String, dynamic>;
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Today')),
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
              return Center(child: Text(snapshot.error.toString()));
            }
            if (!snapshot.hasData) {
              return const Center(child: CircularProgressIndicator());
            }
            final k = snapshot.data!;
            final mix = (k['payment_mix'] as Map<String, dynamic>? ?? const {});
            final cards = <(String, String, bool)>[
              ('Sales today', formatPaisa((k['sales_paisa'] as num).toInt()), false),
              ('Orders', k['orders'].toString(), false),
              ('Avg order', formatPaisa((k['avg_order_paisa'] as num).toInt()), false),
              ('Low stock', k['low_stock_count'].toString(), (k['low_stock_count'] as num) > 0),
              ('Refunds', formatPaisa((k['refunds_paisa'] as num).toInt()), false),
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
                        final isLowStock = c.$1 == 'Low stock';
                        final isRefunds = c.$1 == 'Refunds';
                        return Card(
                          child: InkWell(
                            borderRadius: BorderRadius.circular(12),
                            onTap: isLowStock
                                ? () => widget.onNavigateTab?.call(1)
                                : isRefunds
                                    ? () => widget.onNavigateTab?.call(3)
                                    : null,
                            child: Padding(
                              padding: const EdgeInsets.all(12),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                mainAxisAlignment: MainAxisAlignment.center,
                                children: [
                                  Text(c.$1, style: Theme.of(context).textTheme.bodySmall),
                                  FittedBox(
                                    fit: BoxFit.scaleDown,
                                    alignment: Alignment.centerLeft,
                                    child: Text(c.$2,
                                        style: Theme.of(context)
                                            .textTheme
                                            .titleLarge
                                            ?.copyWith(
                                                color: c.$3
                                                    ? const Color(0xFFC47F17)
                                                    : null)),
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
                Text('Payment mix', style: Theme.of(context).textTheme.titleMedium),
                if (mix.isEmpty) const Text('No payments yet'),
                ...mix.entries.map((e) => ListTile(
                      dense: true,
                      title: Text(e.key),
                      trailing: Text(formatPaisa((e.value as num).toInt())),
                    )),
                if ((k['low_stock_items'] as List<dynamic>? ?? const []).isNotEmpty) ...[
                  const SizedBox(height: 16),
                  Text('Low-stock alerts', style: Theme.of(context).textTheme.titleMedium),
                  ...(k['low_stock_items'] as List<dynamic>).map((item) {
                    final m = item as Map<String, dynamic>;
                    return ListTile(
                      dense: true,
                      title: Text('${m['product_name'] ?? ''} · ${m['sku'] ?? ''}'),
                      trailing: Text('${m['stock']} left (min ${m['threshold']})'),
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
