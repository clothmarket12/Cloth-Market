import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

import '../api.dart';
import '../models.dart';

// Keep in sync with ORDER_TRANSITIONS in packages/shared/src/contracts.ts
// (BR-11). The API enforces the same table server-side.
const Map<String, List<String>> _next = {
  'pending': ['confirmed', 'cancelled'],
  'confirmed': ['processing', 'cancelled'],
  'processing': ['shipped', 'cancelled'],
  'shipped': ['delivered', 'cancelled'],
};

class OrdersScreen extends StatefulWidget {
  const OrdersScreen({super.key, this.refreshSignal, this.tabIndex = 1});

  /// When set, the screen re-fetches each time this notifier changes to
  /// [tabIndex] (i.e. the user taps the Orders tab).
  final ValueListenable<int>? refreshSignal;
  final int tabIndex;

  @override
  State<OrdersScreen> createState() => _OrdersScreenState();
}

class _OrdersScreenState extends State<OrdersScreen> {
  late Future<List<Order>> _future = _load();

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
      setState(() => _future = _load());
    }
  }

  static Future<List<Order>> _load() async {
    final data = await api.get('/orders');
    return (data['data'] as List<dynamic>)
        .map((o) => Order.fromJson(o as Map<String, dynamic>))
        .toList();
  }

  Future<void> _act(Order order, String to) async {
    try {
      await api.post('/orders/' + order.id + '/status', {'to': to});
      setState(() => _future = _load());
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(e.toString())));
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Orders')),
      body: RefreshIndicator(
        onRefresh: () async => setState(() => _future = _load()),
        child: FutureBuilder<List<Order>>(
          future: _future,
          builder: (context, snapshot) {
            if (snapshot.hasError) {
              return Center(child: Text(snapshot.error.toString()));
            }
            if (!snapshot.hasData) {
              return const Center(child: CircularProgressIndicator());
            }
            final orders = snapshot.data!;
            if (orders.isEmpty) {
              return const Center(child: Text('No orders yet'));
            }
            return ListView.separated(
              itemCount: orders.length,
              separatorBuilder: (_, _) => const Divider(height: 1),
              itemBuilder: (context, i) {
                final o = orders[i];
                return ListTile(
                  title: Text(o.number + ' · ' + o.status),
                  subtitle: Text(o.source + ' · ' + formatPaisa(o.totalPaisa)),
                  trailing: Wrap(
                    spacing: 4,
                    children: (_next[o.status] ?? const <String>[])
                        .map((to) => FilledButton.tonal(
                              onPressed: () => _act(o, to),
                              child: Text(to),
                            ))
                        .toList(),
                  ),
                );
              },
            );
          },
        ),
      ),
    );
  }
}
