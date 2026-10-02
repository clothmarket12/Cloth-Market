import 'dart:math';

import 'package:flutter/material.dart';
import 'package:mobile_scanner/mobile_scanner.dart';

import '../api.dart';
import '../models.dart';
import '../offline_queue.dart';

/// W1/W2 from docs/Wireframes.md: scan-first POS with cart and cash payment.
class PosScreen extends StatefulWidget {
  const PosScreen({super.key});

  @override
  State<PosScreen> createState() => _PosScreenState();
}

class _PinEntry {
  const _PinEntry(this.phone, this.code);
  final String phone;
  final String code;
}

class _PosScreenState extends State<PosScreen> {
  final TextEditingController _search = TextEditingController();
  final TextEditingController _customer = TextEditingController();
  final TextEditingController _received = TextEditingController();

  List<Product> _results = [];
  final List<CartLine> _cart = [];
  final Map<String, String> _selected = {};
  String _discountType = 'percent';
  int _discountValue = 0;
  bool _busy = false;
  String? _error;

  int get _subtotal => _cart.fold(0, (sum, l) => sum + l.totalPaisa);
  int get _discountPaisa => _discountType == 'percent'
      ? (_subtotal * _discountValue / 100).round()
      : (_discountValue * 100).clamp(0, _subtotal);
  int get _total => _subtotal - _discountPaisa;
  int get _receivedPaisa => (int.tryParse(_received.text) ?? 0) * 100;

  @override
  void dispose() {
    _search.dispose();
    _customer.dispose();
    _received.dispose();
    super.dispose();
  }

  Future<void> _searchProducts() async {
    setState(() => _busy = true);
    try {
      final data = await api
          .get('/products?search=' + Uri.encodeComponent(_search.text) + '&status=active');
      setState(() {
        _results = (data['data'] as List<dynamic>)
            .map((p) => Product.fromJson(p as Map<String, dynamic>))
            .toList();
        _error = null;
      });
    } catch (e) {
      setState(() => _error = e.toString());
    } finally {
      setState(() => _busy = false);
    }
  }

  void _add(Product product, Variant variant) {
    final existing = _cart.where((l) => l.variantId == variant.id).toList();
    if (existing.isNotEmpty) {
      setState(() => existing.first.qty += 1);
    } else {
      setState(() => _cart.add(CartLine(
            variantId: variant.id,
            name: product.name,
            sku: variant.sku,
            qty: 1,
            unitPricePaisa: variant.pricePaisa,
          )));
    }
  }

  void _setQty(CartLine line, int qty) {
    setState(() {
      if (qty <= 0) {
        _cart.remove(line);
      } else {
        line.qty = qty;
      }
    });
  }

  Future<void> _scan() async {
    final code = await Navigator.of(context).push<String>(
      MaterialPageRoute(builder: (_) => const ScannerScreen()),
    );
    if (code == null) return;
    try {
      final data =
          await api.get('/barcodes/lookup?code=' + Uri.encodeComponent(code));
      final variant = Variant.fromJson(data['variant'] as Map<String, dynamic>);
      final product = Product.fromJson(data['product'] as Map<String, dynamic>);
      _add(product, variant);
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Unknown barcode ' + code + ' — create a product first.')),
        );
      }
    }
  }

  Future<void> _charge() async {
    setState(() => _busy = true);
    // Stable idempotency key: if the checkout actually reaches the server
    // but the response is lost, the offline retry replays with THIS key and
    // the server returns the same order instead of double-selling.
    final idem = _uuid();
    final payments = [
      {
        'method': 'cash',
        'amountPaisa': _receivedPaisa >= _total ? _receivedPaisa : _total,
      }
    ];
    try {
      // Mirror the mobile POS flow: server cart → items → discount →
      // customer → atomic checkout (BR-05, NFR-013).
      final cartRes = await api.post('/pos/carts', {'device_id': 'flutter-pos'});
      final cartId = cartRes['id'] as String;
      for (final line in _cart) {
        await api.post(
            '/pos/carts/' + cartId + '/items', {'variantId': line.variantId, 'qty': line.qty});
      }
      if (_discountValue > 0) {
        // Server contract: discount `value` is paisa for amount discounts;
        // the UI enters rupees, so convert on submission (H-01). Above the
        // PIN threshold the server rejects with PIN_REQUIRED (BR-10) and we
        // re-verify via OTP → elevation token.
        var elevationToken = '';
        for (var attempt = 0; ; attempt += 1) {
          try {
            await api.post(
              '/pos/carts/' + cartId + '/discount',
              {
                'type': _discountType,
                'value': _discountType == 'percent' ? _discountValue : _discountValue * 100,
              },
              extra: elevationToken.isEmpty ? const {} : {'X-Elevation-Token': elevationToken},
            );
            break;
          } on ApiException catch (e) {
            if (e.code != 'PIN_REQUIRED' || attempt >= 2) rethrow;
            final pin = await _promptPin();
            if (pin == null) rethrow;
            final v = await api.post('/auth/pin/verify',
                {'phone': pin.phone, 'pin': pin.code, 'purpose': 'pos_sensitive'});
            elevationToken = v['elevation_token'] as String;
          }
        }
      }
      if (_customer.text.isNotEmpty) {
        await api.post('/pos/carts/' + cartId + '/customer', {'phone': _customer.text});
      }
      final co = await api.post(
        '/pos/carts/' + cartId + '/checkout',
        {'payments': payments},
        extra: {'Idempotency-Key': idem},
      );
      final order = co['order'] as Map<String, dynamic>;
      final invoice = co['invoice'] as Map<String, dynamic>;
      final change = co['change_due_paisa'] as int;
      final totalPaid = _total;
      if (!mounted) return;
      setState(() {
        _cart.clear();
        _received.clear();
        _customer.clear();
        _discountValue = 0;
        _error = null;
      });
      showDialog<void>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: const Text('Sale complete 🎉'),
          content: Text(
              'Order ' + order['number'].toString() + '\n'
              'Invoice ' + invoice['number'].toString() + '\n'
              'Total ' + formatPaisa(totalPaid) + '\n'
              'Change ' + formatPaisa(change)),
          actions: [
            TextButton(
                onPressed: () => Navigator.of(ctx).pop(), child: const Text('New sale')),
          ],
        ),
      );
    } catch (e) {
      if (!mounted) return;
      if (e is ApiException) {
        // Server answered with an error (bad payment, out of stock, PIN
        // required…) — show it, do NOT queue.
        setState(() => _error = e.toString());
      } else {
        // Network-level failure: the API is unreachable. Save the sale
        // locally; it replays with the same idempotency key when the API
        // is back (offline_queue.dart).
        await pendingSales.enqueue(
          id: idem,
          items: _cart.map((l) => {'variantId': l.variantId, 'qty': l.qty}).toList(),
          payments: payments,
          discount: _discountValue > 0
              ? {
                  'type': _discountType,
                  'value': _discountType == 'percent' ? _discountValue : _discountValue * 100,
                }
              : null,
          customerPhone: _customer.text.isEmpty ? null : _customer.text,
        );
        setState(() {
          _cart.clear();
          _received.clear();
          _customer.clear();
          _discountValue = 0;
          _error = null;
        });
        if (!mounted) return;
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(
          content: Text('No connection — sale saved offline. It will sync automatically.'),
        ));
      }
    } finally {
      setState(() => _busy = false);
    }
  }

  /// BR-10: ask the cashier for the staff phone + OTP code, which
  /// /auth/pin/verify exchanges for a short-lived elevation token.
  Future<_PinEntry?> _promptPin() async {
    final phone = TextEditingController();
    final code = TextEditingController();
    final result = await showDialog<_PinEntry>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Staff PIN required'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Text('This discount exceeds the threshold. Enter the staff phone and the 6-digit OTP code.'),
            const SizedBox(height: 12),
            TextField(
              controller: phone,
              keyboardType: TextInputType.phone,
              decoration: const InputDecoration(
                  labelText: 'Staff phone', hintText: '03001234567'),
            ),
            TextField(
              controller: code,
              keyboardType: TextInputType.number,
              maxLength: 6,
              decoration: const InputDecoration(
                  labelText: 'OTP code', hintText: '6-digit code'),
            ),
          ],
        ),
        actions: [
          TextButton(onPressed: () => Navigator.of(ctx).pop(), child: const Text('Cancel')),
          TextButton(
            onPressed: () =>
                Navigator.of(ctx).pop(_PinEntry(phone.text.trim(), code.text.trim())),
            child: const Text('Verify'),
          ),
        ],
      ),
    );
    phone.dispose();
    code.dispose();
    if (result == null || result.phone.isEmpty || result.code.isEmpty) return null;
    return result;
  }

  String _uuid() {
    final r = Random();
    final bytes = List<int>.generate(16, (_) => r.nextInt(256));
    bytes[6] = (bytes[6] & 0x0F) | 0x40;
    bytes[8] = (bytes[8] & 0x3F) | 0x80;
    final hex = bytes.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
    return hex.substring(0, 8) +
        '-' +
        hex.substring(8, 12) +
        '-' +
        hex.substring(12, 16) +
        '-' +
        hex.substring(16, 20) +
        '-' +
        hex.substring(20);
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text('Scan & Sell'),
        actions: [
          IconButton(
            icon: const Icon(Icons.qr_code_scanner),
            tooltip: 'Scan barcode',
            onPressed: _scan,
          ),
        ],
      ),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          ListenableBuilder(
            listenable: pendingSales,
            builder: (context, _) {
              if (pendingSales.items.isEmpty) return const SizedBox.shrink();
              return Card(
                color: const Color(0xFFFFF3E0),
                child: Padding(
                  padding: const EdgeInsets.all(12),
                  child: Row(
                    children: [
                      const Icon(Icons.cloud_off, size: 18, color: Color(0xFFC47F17)),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Text(
                          '${pendingSales.items.length} offline sale(s) queued — will sync when the API is back',
                          style: const TextStyle(fontSize: 12.5),
                        ),
                      ),
                    ],
                  ),
                ),
              );
            },
          ),
          const SizedBox(height: 8),
          Row(children: [
            Expanded(
              child: TextField(
                controller: _search,
                decoration: const InputDecoration(
                  labelText: 'Search name or SKU',
                  hintText: 'e.g. kameez or SKU',
                  border: OutlineInputBorder(),
                ),
                onSubmitted: (_) => _searchProducts(),
              ),
            ),
            const SizedBox(width: 8),
            FilledButton(onPressed: _searchProducts, child: const Text('Search')),
          ]),
          const SizedBox(height: 12),
          if (_results.isNotEmpty)
            ..._results.map((p) {
              final variant = p.variants.firstWhere(
                (v) => v.id == _selected[p.id],
                orElse: () => p.variants.first,
              );
              return Card(
                child: ListTile(
                  title: Text(p.name),
                  subtitle: DropdownButton<String>(
                    value: variant.id,
                    isExpanded: true,
                    items: p.variants
                        .map((v) => DropdownMenuItem(
                              value: v.id,
                              child: Text(
                                  (v.label.isEmpty ? v.sku : v.label) +
                                      ' — ' +
                                      formatPaisa(v.pricePaisa) +
                                      ' (' +
                                      v.stock.toString() +
                                      ')'),
                            ))
                        .toList(),
                    onChanged: (v) => setState(() => _selected[p.id] = v!),
                  ),
                  trailing: FilledButton(
                    onPressed: variant.stock == 0 ? null : () => _add(p, variant),
                    child: const Text('Add'),
                  ),
                ),
              );
            }),
          const Divider(height: 24),
          Text('Cart', style: Theme.of(context).textTheme.titleMedium),
          ..._cart.map((l) => ListTile(
                dense: true,
                title: Text(l.name + ' · ' + l.sku),
                subtitle: Row(children: [
                  IconButton(
                      icon: const Icon(Icons.remove_circle_outline),
                      onPressed: () => _setQty(l, l.qty - 1)),
                  Text(l.qty.toString()),
                  IconButton(
                      icon: const Icon(Icons.add_circle_outline),
                      onPressed: () => _setQty(l, l.qty + 1)),
                ]),
                trailing: Text(formatPaisa(l.totalPaisa)),
              )),
          Text('Subtotal: ' + formatPaisa(_subtotal),
              style: Theme.of(context).textTheme.titleMedium),
          Row(children: [
            Expanded(
              child: DropdownButtonFormField<String>(
                initialValue: _discountType,
                decoration: const InputDecoration(
                    labelText: 'Discount', border: OutlineInputBorder()),
                items: const [
                  DropdownMenuItem(value: 'percent', child: Text('Percent')),
                  DropdownMenuItem(value: 'amount', child: Text('Rupees')),
                ],
                onChanged: (v) => setState(() => _discountType = v ?? 'percent'),
              ),
            ),
            const SizedBox(width: 8),
            Expanded(
              child: TextField(
                keyboardType: TextInputType.number,
                decoration: const InputDecoration(
                    labelText: 'Value', hintText: '0', border: OutlineInputBorder()),
                onChanged: (v) =>
                    setState(() => _discountValue = int.tryParse(v) ?? 0),
              ),
            ),
          ]),
          if (_discountPaisa > 0) Text('Discount: −' + formatPaisa(_discountPaisa)),
          TextField(
            controller: _customer,
            decoration: const InputDecoration(
                labelText: 'Customer phone (optional)',
                hintText: '03001234567',
                border: OutlineInputBorder()),
          ),
          const SizedBox(height: 12),
          Text('Cash received', style: Theme.of(context).textTheme.titleMedium),
          Wrap(spacing: 8, children: [
            for (final paisa in [50000, 100000, 200000, 500000])
              ActionChip(
                label: Text(formatPaisa(paisa)),
                onPressed: () =>
                    setState(() => _received.text = (paisa ~/ 100).toString()),
              ),
            ActionChip(
              label: const Text('Exact'),
              onPressed: () =>
                  setState(() => _received.text = (_total ~/ 100).toString()),
            ),
          ]),
          TextField(
            controller: _received,
            keyboardType: TextInputType.number,
            decoration: InputDecoration(
              labelText: 'Received (Rs)',
              hintText: '0',
              border: const OutlineInputBorder(),
              suffixText: _receivedPaisa >= _total
                  ? 'Change ' + formatPaisa(_receivedPaisa - _total)
                  : null,
            ),
          ),
          if (_error != null)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Text(_error!,
                  style: TextStyle(color: Theme.of(context).colorScheme.error)),
            ),
          const SizedBox(height: 12),
          FilledButton(
            onPressed:
                (_cart.isEmpty || _receivedPaisa < _total || _busy) ? null : _charge,
            child: Text('Charge ' + formatPaisa(_total)),
          ),
        ],
      ),
    );
  }
}

class ScannerScreen extends StatelessWidget {
  const ScannerScreen({super.key});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Scan barcode')),
      body: MobileScanner(
        onDetect: (capture) {
          final code =
              capture.barcodes.isNotEmpty ? capture.barcodes.first.rawValue : null;
          if (code != null) Navigator.of(context).pop(code);
        },
      ),
    );
  }
}
