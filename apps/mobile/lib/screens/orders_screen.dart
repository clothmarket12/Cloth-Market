import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

import '../api.dart';
import '../models.dart';

// F-12 / F-50: Direct status transitions exclude 'delivered' because delivery
// must go through /orders/:id/cod-delivered to record COD reconciliation and
// platform commission.
const Map<String, List<String>> _next = {
  'pending': ['confirmed', 'cancelled'],
  'confirmed': ['processing', 'cancelled'],
  'processing': ['cancelled'],
  'shipped': ['cancelled'],
};

class OrdersScreen extends StatefulWidget {
  const OrdersScreen({super.key, this.refreshSignal, this.tabIndex = 1});

  final ValueListenable<int>? refreshSignal;
  final int tabIndex;

  @override
  State<OrdersScreen> createState() => _OrdersScreenState();
}

class _OrdersScreenState extends State<OrdersScreen> {
  final TextEditingController _query = TextEditingController();
  String _statusFilter = '';
  int _page = 1;
  int _total = 0;
  late Future<List<Order>> _future = _load();

  @override
  void initState() {
    super.initState();
    widget.refreshSignal?.addListener(_onTabChanged);
  }

  @override
  void dispose() {
    _query.dispose();
    widget.refreshSignal?.removeListener(_onTabChanged);
    super.dispose();
  }

  void _onTabChanged() {
    if (widget.refreshSignal?.value == widget.tabIndex) {
      setState(() => _future = _load());
    }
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
    _total = (meta?['total'] as num?)?.toInt() ?? 0;
    return (data['data'] as List<dynamic>)
        .map((o) => Order.fromJson(o as Map<String, dynamic>))
        .toList();
  }

  Future<void> _act(Order order, String to) async {
    try {
      await api.post('/orders/${order.id}/status', {'to': to});
      setState(() => _future = _load());
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(e.toString())));
      }
    }
  }

  Future<void> _fulfill(Order order) async {
    final courierCtrl = TextEditingController(text: 'TCS');
    final trackingCtrl = TextEditingController(text: 'TRK-${order.number}');
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text('Fulfill ${order.number}'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            TextField(
              controller: courierCtrl,
              decoration: const InputDecoration(labelText: 'Courier (e.g. TCS, Leopards, Self)'),
            ),
            const SizedBox(height: 8),
            TextField(
              controller: trackingCtrl,
              decoration: const InputDecoration(labelText: 'Tracking number'),
            ),
          ],
        ),
        actions: [
          TextButton(onPressed: () => Navigator.of(ctx).pop(false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.of(ctx).pop(true), child: const Text('Dispatch')),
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
      setState(() => _future = _load());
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
      final amountCtrl = TextEditingController(
        text: (order.totalPaisa / 100).toStringAsFixed(0),
      );
      final confirmed = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text('COD Delivery · ${order.number}'),
          content: TextField(
            controller: amountCtrl,
            keyboardType: const TextInputType.numberWithOptions(decimal: true),
            decoration: InputDecoration(
              labelText: 'Cash collected (Rs, max ${(order.totalPaisa / 100).toStringAsFixed(0)})',
            ),
          ),
          actions: [
            TextButton(onPressed: () => Navigator.of(ctx).pop(false), child: const Text('Cancel')),
            FilledButton(onPressed: () => Navigator.of(ctx).pop(true), child: const Text('Confirm')),
          ],
        ),
      );
      final parsed = double.tryParse(amountCtrl.text.trim());
      amountCtrl.dispose();
      if (confirmed != true || parsed == null) return;
      collectedPaisa = (parsed * 100).round();
    }
    try {
      await api.post('/orders/${order.id}/cod-delivered', {
        'cod_amount_paisa': collectedPaisa,
      });
      setState(() => _future = _load());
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
      await showDialog<void>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text('Pickup OTP · ${order.number}'),
          content: Text('Customer / Courier Pickup Code: $code'),
          actions: [
            TextButton(onPressed: () => Navigator.of(ctx).pop(), child: const Text('Close')),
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
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text('Verify Pickup · ${order.number}'),
        content: TextField(
          controller: codeCtrl,
          keyboardType: TextInputType.number,
          decoration: const InputDecoration(
            labelText: 'Enter 4-digit Pickup OTP',
          ),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.of(ctx).pop(false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.of(ctx).pop(true), child: const Text('Verify')),
        ],
      ),
    );
    final code = codeCtrl.text.trim();
    codeCtrl.dispose();
    if (confirmed != true || code.isEmpty) return;
    try {
      await api.post('/orders/${order.id}/pickup-code', {'code': code});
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
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 8),
            child: Row(
              children: [
                Expanded(
                  child: TextField(
                    controller: _query,
                    decoration: const InputDecoration(
                      labelText: 'Search order # or phone',
                      isDense: true,
                      border: OutlineInputBorder(),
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
                  items: const [
                    DropdownMenuItem(value: '', child: Text('All')),
                    DropdownMenuItem(value: 'pending', child: Text('Pending')),
                    DropdownMenuItem(value: 'confirmed', child: Text('Confirmed')),
                    DropdownMenuItem(value: 'processing', child: Text('Processing')),
                    DropdownMenuItem(value: 'shipped', child: Text('Shipped')),
                    DropdownMenuItem(value: 'delivered', child: Text('Delivered')),
                    DropdownMenuItem(value: 'returned', child: Text('Returned')),
                    DropdownMenuItem(value: 'cancelled', child: Text('Cancelled')),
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
                        title: Text('${o.number} · ${o.status}'),
                        subtitle: Text('${o.source} · ${formatPaisa(o.totalPaisa)}'),
                        trailing: Wrap(
                          spacing: 4,
                          children: [
                            if (o.status == 'confirmed' || o.status == 'processing')
                              OutlinedButton(
                                onPressed: () => _issuePickupCode(o),
                                child: const Text('Pickup OTP'),
                              ),
                            if (o.status == 'confirmed' || o.status == 'processing')
                              OutlinedButton(
                                onPressed: () => _verifyPickupCode(o),
                                child: const Text('Verify Pickup'),
                              ),
                            if (o.status == 'processing')
                              FilledButton.tonal(
                                onPressed: () => _fulfill(o),
                                child: const Text('Ship'),
                              ),
                            if (o.status == 'shipped')
                              FilledButton.tonal(
                                onPressed: () => _codDelivered(o),
                                child: const Text('Mark Delivered'),
                              ),
                            ...(_next[o.status] ?? const <String>[]).map(
                              (to) => FilledButton.tonal(
                                onPressed: () => _act(o, to),
                                child: Text(to),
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
                    child: const Text('Previous'),
                  ),
                  Text('Page $_page ($_total orders)'),
                  TextButton(
                    onPressed: _page * 20 < _total
                        ? () => setState(() {
                              _page += 1;
                              _future = _load();
                            })
                        : null,
                    child: const Text('Next'),
                  ),
                ],
              ),
            ),
        ],
      ),
    );
  }
}
