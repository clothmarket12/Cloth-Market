import 'dart:math';

import 'package:flutter/material.dart';
import 'package:mobile_scanner/mobile_scanner.dart';

import '../api.dart';
import '../l10n/app_localizations.dart';
import '../models.dart';
import '../offline_queue.dart';
import '../widgets/dead_letter_dialog.dart';
import '../widgets/invoice_actions.dart';
import '../widgets/ltr_text.dart';
import '../widgets/notif_bell.dart';
import 'dev_login.dart';

/// W1/W2 from docs/Wireframes.md: scan-first POS with cart, tax, PIN elevation,
/// offline catalog fallback, and queued sales conflict resolution.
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
  final TextEditingController _discount = TextEditingController();

  List<Product> _results = [];
  final List<CartLine> _cart = [];
  final Map<String, String> _selected = {};
  String _discountType = 'percent';
  double _discountValue = 0;
  bool _busy = false;
  String? _error;
  String? _cartIdempotencyKey;

  int get _subtotal => _cart.fold(0, (sum, l) => sum + l.totalPaisa);
  int get _discountPaisa => _discountType == 'percent'
      ? (_subtotal * _discountValue / 100).round()
      : (_discountValue * 100).round().clamp(0, _subtotal);
  // cs-01 + cs-02: net-of-discount tax at the tenant's configured rates — the
  // same model PosService.totals records (shared defaults until the fetch
  // resolves / offline).
  int get _taxPaisa => posNetTaxPaisa(_cart, _discountPaisa, api.taxClasses);
  int get _total => max(0, _subtotal - _discountPaisa + _taxPaisa);
  // F-31: Parse decimal rupee amounts properly instead of rejecting fractional input.
  int get _receivedPaisa => ((double.tryParse(_received.text.trim()) ?? 0) * 100).round();

  @override
  void initState() {
    super.initState();
    // cs-01: load tenant tax classes so displayed totals/change match the
    // recorded order (shared defaults until the fetch resolves).
    api.loadTaxClasses().then((_) {
      if (mounted) setState(() {});
    });
  }

  @override
  void dispose() {
    _search.dispose();
    _customer.dispose();
    _received.dispose();
    _discount.dispose();
    super.dispose();
  }

  void _invalidateIdempotencyKey() {
    _cartIdempotencyKey = null;
  }

  Future<void> _searchProducts() async {
    setState(() => _busy = true);
    try {
      // cs-08: route search through getProductsPage so the offline catalog
      // union is never touched by a filtered lookup (only unfiltered browses
      // seed it). The old direct get() + cacheCatalog(products) replaced the
      // whole cached catalog with just the current search results.
      final page = await api.getProductsPage(
        search: _search.text,
        status: 'active',
      );
      final products = page.items;
      setState(() {
        _results = products;
        _error = null;
      });
    } catch (e) {
      // F-60: Fall back to locally cached catalog when offline.
      final cached = await api.loadCachedCatalog(query: _search.text);
      if (cached.isNotEmpty) {
        setState(() {
          _results = cached;
          _error = AppLocalizations.of(context)!.offlineCatalog(cached.length);
        });
      } else {
        setState(() => _error = e.toString());
      }
    } finally {
      setState(() => _busy = false);
    }
  }

  void _add(Product product, Variant variant) {
    _invalidateIdempotencyKey();
    final existing = _cart.where((l) => l.variantId == variant.id).toList();
    if (existing.isNotEmpty) {
      if (existing.first.qty >= variant.stock) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(AppLocalizations.of(context)!
                .stockLimitMessage(variant.stock, variant.sku)),
          ),
        );
        return;
      }
      setState(() => existing.first.qty += 1);
    } else {
      if (variant.stock <= 0) return;
      setState(() => _cart.add(CartLine(
            productId: product.id,
            variantId: variant.id,
            name: product.name,
            sku: variant.sku,
            qty: 1,
            unitPricePaisa: variant.pricePaisa,
            taxClass: product.taxClass,
            maxStock: variant.stock,
          )));
    }
  }

  void _setQty(CartLine line, int qty) {
    _invalidateIdempotencyKey();
    if (line.maxStock != null && qty > line.maxStock!) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(AppLocalizations.of(context)!
              .stockLimitMessage(line.maxStock!, line.sku)),
        ),
      );
      return;
    }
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
      final data = await api.get('/barcodes/lookup?code=${Uri.encodeComponent(code)}');
      final variant = Variant.fromJson(data['variant'] as Map<String, dynamic>);
      final product = Product.fromJson(data['product'] as Map<String, dynamic>);
      _add(product, variant);
    } catch (_) {
      final cached = await api.loadCachedCatalog(query: code);
      if (cached.isNotEmpty) {
        final product = cached.first;
        final variant = product.variants.firstWhere(
          (v) => v.barcode == code || v.sku == code,
          orElse: () => product.variants.first,
        );
        _add(product, variant);
        return;
      }
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(AppLocalizations.of(context)!.unknownBarcode(code)),
          ),
        );
      }
    }
  }

  Future<void> _charge() async {
    setState(() => _busy = true);
    // F-32: Reuse the same idempotency key across retries of the same cart.
    final idem = _cartIdempotencyKey ??= _uuid();
    final payments = [
      {
        'method': 'cash',
        'amountPaisa': _receivedPaisa >= _total ? _receivedPaisa : _total,
      }
    ];
    String? verifiedElevationToken;
    try {
      final cartRes = await api.post('/pos/carts', {'device_id': 'flutter-pos'});
      final cartId = cartRes['id'] as String;
      for (final line in _cart) {
        await api.post(
          '/pos/carts/$cartId/items',
          {'variantId': line.variantId, 'qty': line.qty},
        );
      }
      if (_discountValue > 0) {
        final discountPayloadValue = _discountType == 'percent'
            ? _discountValue.round()
            : (_discountValue * 100).round();
        var elevationToken = '';
        for (var attempt = 0; ; attempt += 1) {
          try {
            await api.post(
              '/pos/carts/$cartId/discount',
              {
                'type': _discountType,
                'value': discountPayloadValue,
              },
              extra: elevationToken.isEmpty ? const {} : {'X-Elevation-Token': elevationToken},
            );
            verifiedElevationToken = elevationToken.isEmpty ? null : elevationToken;
            break;
          } on ApiException catch (e) {
            if (e.code != 'PIN_REQUIRED' || attempt >= 2) rethrow;
            final pin = await _promptPin();
            if (pin == null) rethrow;
            final v = await api.post('/auth/pin/verify', {
              'phone': pin.phone,
              'pin': pin.code,
              'purpose': 'pos_sensitive',
              'tenant_id': api.tenantId,
            });
            elevationToken = v['elevation_token'] as String;
          }
        }
      }
      if (_customer.text.isNotEmpty) {
        await api.post('/pos/carts/$cartId/customer', {'phone': _customer.text.trim()});
      }
      final co = await api.post(
        '/pos/carts/$cartId/checkout',
        {'payments': payments},
        extra: {'Idempotency-Key': idem},
      );
      _showSaleComplete(co as Map<String, dynamic>);
    } catch (e) {
      if (!mounted) return;
      if (e is ApiException) {
        if (e.code == 'IDEMPOTENCY_KEY_REUSED') {
          // mob-03 / 0.19: the key was consumed by a checkout whose stored
          // payload hash differs (e.g. committed before the cartId hash fix).
          // The probe is hash-agnostic: confirm the sale instead of failing.
          try {
            final probe = await api.probeCheckoutIdempotency(idem);
            if (probe.completed && probe.receipt != null) {
              _showSaleComplete(probe.receipt!);
              return;
            }
          } catch (_) {
            // Probe failed; fall through to the error below.
          }
        }
        // mob-04: a server-side 5xx at charge time means the API is degraded,
        // not that the sale is invalid — queue it for offline replay exactly
        // like a network failure instead of leaving the cashier stuck.
        if (e.statusCode != null && e.statusCode! >= 500) {
          await _enqueueOfflineSale(idem, payments, verifiedElevationToken);
          return;
        }
        setState(() => _error = e.toString());
      } else {
        // Network-level failure (timeout / dropped connection): the checkout
        // may still have committed server-side. Probe before queueing for
        // offline replay so a committed sale is confirmed, not re-submitted.
        try {
          final probe = await api.probeCheckoutIdempotency(idem);
          if (probe.completed && probe.receipt != null) {
            _showSaleComplete(probe.receipt!);
            return;
          }
        } catch (_) {
          // Probe failed: queue the sale for offline replay as before.
        }
        await _enqueueOfflineSale(idem, payments, verifiedElevationToken);
      }
    } finally {
      setState(() => _busy = false);
    }
  }

  /// mob-04: persist the pending cart as an offline sale (shared by the 5xx
  /// and network-failure branches of _charge), then reset the cart and tell
  /// the cashier the sale is queued.
  Future<void> _enqueueOfflineSale(
    String idem,
    List<Map<String, dynamic>> payments,
    String? verifiedElevationToken,
  ) async {
    // mob-10: record the NET applied amount (the sale total) before the cart
    // is cleared — change = tendered - net was already handed back.
    final netPaidPaisa = _total;
    await pendingSales.enqueue(
      id: idem,
      netPaidPaisa: netPaidPaisa,
      items: _cart
          .map((l) => {
                'productId': l.productId,
                'variantId': l.variantId,
                'qty': l.qty,
                'unitPricePaisa': l.unitPricePaisa,
                'name': l.name,
                'sku': l.sku,
                // AUD-C3-020: persist the line tax class so the dead-letter
                // Modify Items estimate can mirror pos_screen._total offline.
                'taxClass': l.taxClass,
              })
          .toList(),
      payments: payments,
      discount: _discountValue > 0
          ? {
              'type': _discountType,
              'value': _discountType == 'percent'
                  ? _discountValue.round()
                  : (_discountValue * 100).round(),
            }
          : null,
      customerPhone: _customer.text.trim().isEmpty ? null : _customer.text.trim(),
      elevationToken: verifiedElevationToken,
    );
    setState(() {
      _cart.clear();
      _received.clear();
      _customer.clear();
      _discountValue = 0;
      _cartIdempotencyKey = null;
      _error = null;
    });
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(AppLocalizations.of(context)!.offlineSaleSaved),
      ),
    );
  }

  /// F-38 / NFR-013: reset the cart and show the receipt dialog for a checkout
  /// result. Shared by the normal success path and the idempotency-recovery
  /// path (a checkout that committed server-side but lost its response).
  void _showSaleComplete(Map<String, dynamic> co) {
    final order = co['order'] as Map<String, dynamic>;
    final invoice = co['invoice'] as Map<String, dynamic>;
    final change = (co['change_due_paisa'] as num?)?.toInt() ?? 0;
    // Compute the fallback total BEFORE the cart is cleared below.
    final totalPaid = (order['totalPaisa'] as num?)?.toInt() ?? _total;
    if (!mounted) return;
    setState(() {
      _cart.clear();
      _received.clear();
      _customer.clear();
      _discount.clear();
      _discountValue = 0;
      _cartIdempotencyKey = null;
      _error = null;
    });
    final l10n = AppLocalizations.of(context)!;
    final invoiceNumber = invoice['number'].toString();
    showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(l10n.saleComplete),
        content: Text(
          l10n.saleCompleteBody(
            order['number'].toString(),
            invoiceNumber,
            formatPaisa(totalPaid),
            formatPaisa(change),
          ),
        ),
        actions: [
          // mob-25: void the just-rung invoice (manager PIN elevation),
          // mirroring the web POS void flow for mis-rung sales.
          TextButton(
            onPressed: () async {
              Navigator.of(ctx).pop();
              await showVoidInvoiceDialog(context,
                  initialInvoiceNumber: invoiceNumber);
            },
            child: Text(l10n.voidInvoiceAction),
          ),
          // mob-25: authenticated invoice PDF -> native share sheet
          // (PDF viewers, nearby printers, WhatsApp, ...).
          TextButton(
            onPressed: () => shareInvoicePdf(ctx, invoiceNumber),
            child: Text(l10n.receipt),
          ),
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(),
            child: Text(l10n.newSale),
          ),
        ],
      ),
    );
  }

  /// F-17: Prompt for a 4-6 digit Manager PIN (or optional staff phone + OTP).
  Future<_PinEntry?> _promptPin() async {
    final phone = TextEditingController(text: api.userPhone ?? '+923001234567');
    final code = TextEditingController();
    final l10n = AppLocalizations.of(context)!;
    final result = await showDialog<_PinEntry>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(l10n.managerPinRequired),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(l10n.managerPinRequiredBody),
            const SizedBox(height: 12),
            TextField(
              controller: code,
              keyboardType: TextInputType.number,
              obscureText: true,
              maxLength: 6,
              textDirection: TextDirection.ltr,
              decoration: InputDecoration(
                labelText: l10n.managerPinPromptLabel,
                hintText: '1234',
              ),
            ),
            TextField(
              controller: phone,
              keyboardType: TextInputType.phone,
              textDirection: TextDirection.ltr,
              decoration: InputDecoration(
                labelText: l10n.managerPhone,
                hintText: '+923001234567',
              ),
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(),
            child: Text(l10n.cancel),
          ),
          TextButton(
            onPressed: () =>
                Navigator.of(ctx).pop(_PinEntry(phone.text.trim(), code.text.trim())),
            child: Text(l10n.verify),
          ),
        ],
      ),
    );
    phone.dispose();
    code.dispose();
    if (result == null || result.phone.isEmpty || result.code.isEmpty) return null;
    return result;
  }

  void _showOfflineQueueDialog() {
    showDialog<void>(
      context: context,
      builder: (ctx) => const DeadLetterResolutionDialog(),
    );
  }

  String _uuid() {
    final r = Random();
    final bytes = List<int>.generate(16, (_) => r.nextInt(256));
    bytes[6] = (bytes[6] & 0x0F) | 0x40;
    bytes[8] = (bytes[8] & 0x3F) | 0x80;
    final hex = bytes.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
    return '${hex.substring(0, 8)}-${hex.substring(8, 12)}-${hex.substring(12, 16)}-${hex.substring(16, 20)}-${hex.substring(20)}';
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;
    return Scaffold(
      appBar: AppBar(
        title: Text(l10n.scanAndSell),
        actions: [
          IconButton(
            icon: const Icon(Icons.qr_code_scanner),
            tooltip: l10n.scanBarcode,
            onPressed: _scan,
          ),
          IconButton(
            icon: const Icon(Icons.block),
            tooltip: l10n.voidInvoiceTooltip,
            onPressed: () => showVoidInvoiceDialog(context),
          ),
          IconButton(
            icon: const Icon(Icons.logout),
            tooltip: l10n.signOutSwitchShop,
            onPressed: () async {
              await api.logout();
              if (!context.mounted) return;
              Navigator.of(context).pushReplacement(
                MaterialPageRoute<void>(builder: (_) => const DevLoginScreen()),
              );
            },
          ),
          const NotifBell(),
        ],
      ),
      floatingActionButton: FloatingActionButton(
        heroTag: 'pos-scan-fab',
        tooltip: l10n.scanBarcode,
        onPressed: _scan,
        child: const Icon(Icons.qr_code_scanner),
      ),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 88),
        children: [
          // AUD-C1-031: warn when load() had to drop unreadable queued rows
          // (they are retained under PendingSalesStore.corruptSalvageKey).
          // Rendered independently of items.isEmpty so a fully corrupted
          // queue still surfaces instead of silently looking empty.
          ListenableBuilder(
            listenable: pendingSales,
            builder: (context, _) {
              if (!pendingSales.hasCorruptSalvage) {
                return const SizedBox.shrink();
              }
              return Card(
                color: const Color(0xFFFFEBEE),
                child: Padding(
                  padding: const EdgeInsets.all(12),
                  child: Row(
                    children: [
                      Icon(Icons.report_problem_outlined,
                          size: 18, color: Colors.red.shade800),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Text(
                          l10n.offlineQueueCorrupt(
                              pendingSales.corruptRowsDropped),
                          style: const TextStyle(fontSize: 12.5),
                        ),
                      ),
                    ],
                  ),
                ),
              );
            },
          ),
          ListenableBuilder(
            listenable: pendingSales,
            builder: (context, _) {
              if (pendingSales.items.isEmpty) return const SizedBox.shrink();
              final hasFailed = pendingSales.failedCount > 0;
              return Card(
                color: hasFailed ? const Color(0xFFFFEBEE) : const Color(0xFFFFF3E0),
                child: InkWell(
                  onTap: _showOfflineQueueDialog,
                  child: Padding(
                    padding: const EdgeInsets.all(12),
                    child: Row(
                      children: [
                        Icon(
                          hasFailed ? Icons.error_outline : Icons.cloud_off,
                          size: 18,
                          color: hasFailed ? Colors.red.shade800 : const Color(0xFFC47F17),
                        ),
                        const SizedBox(width: 8),
                        Expanded(
                          child: Text(
                            hasFailed
                                ? l10n.offlineSalesNeedAttention(
                                    pendingSales.failedCount,
                                    pendingSales.pendingCount,
                                  )
                                : l10n.offlineSalesQueued(pendingSales.items.length),
                            style: const TextStyle(fontSize: 12.5),
                          ),
                        ),
                        TextButton(
                          onPressed: _showOfflineQueueDialog,
                          child: Text(l10n.review),
                        ),
                      ],
                    ),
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
                decoration: InputDecoration(
                  labelText: l10n.searchNameOrSku,
                  hintText: l10n.searchHint,
                  border: const OutlineInputBorder(),
                ),
                onSubmitted: (_) => _searchProducts(),
              ),
            ),
            const SizedBox(width: 8),
            FilledButton(onPressed: _searchProducts, child: Text(l10n.search)),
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
                                l10n.variantOption(
                                  v.label.isEmpty ? v.sku : v.label,
                                  formatPaisa(v.pricePaisa),
                                  v.stock,
                                ),
                              ),
                            ))
                        .toList(),
                    onChanged: (v) => setState(() => _selected[p.id] = v!),
                  ),
                  trailing: FilledButton(
                    onPressed: variant.stock == 0 ? null : () => _add(p, variant),
                    child: Text(l10n.add),
                  ),
                ),
              );
            }),
          const Divider(height: 24),
          Text(l10n.cart, style: Theme.of(context).textTheme.titleMedium),
          ..._cart.map((l) => ListTile(
                dense: true,
                title: Text(l10n.cartLineTitle(l.name, l.sku)),
                subtitle: Row(children: [
                  IconButton(
                    icon: const Icon(Icons.remove_circle_outline),
                    onPressed: () => _setQty(l, l.qty - 1),
                  ),
                  Text(l.qty.toString()),
                  IconButton(
                    icon: const Icon(Icons.add_circle_outline),
                    onPressed: () => _setQty(l, l.qty + 1),
                  ),
                ]),
                trailing: LtrText(formatPaisa(l.totalPaisa)),
              )),
          Text(l10n.subtotal(formatPaisa(_subtotal)),
              style: Theme.of(context).textTheme.titleMedium),
          if (_taxPaisa > 0)
            Text(l10n.taxGst(formatPaisa(_taxPaisa)),
                style: Theme.of(context).textTheme.bodyMedium),
          const SizedBox(height: 8),
          Row(children: [
            Expanded(
              child: DropdownButtonFormField<String>(
                initialValue: _discountType,
                decoration: InputDecoration(
                    labelText: l10n.discount, border: const OutlineInputBorder()),
                items: [
                  DropdownMenuItem(value: 'percent', child: Text(l10n.percent)),
                  DropdownMenuItem(value: 'amount', child: Text(l10n.rupees)),
                ],
                onChanged: (v) {
                  _invalidateIdempotencyKey();
                  setState(() => _discountType = v ?? 'percent');
                },
              ),
            ),
            const SizedBox(width: 8),
            Expanded(
              child: TextField(
                controller: _discount,
                keyboardType: const TextInputType.numberWithOptions(decimal: true),
                textDirection: TextDirection.ltr,
                decoration: InputDecoration(
                    labelText: l10n.value,
                    hintText: '0',
                    border: const OutlineInputBorder()),
                onChanged: (v) {
                  _invalidateIdempotencyKey();
                  setState(() => _discountValue = double.tryParse(v) ?? 0);
                },
              ),
            ),
          ]),
          if (_discountPaisa > 0) Text(l10n.discountLine(formatPaisa(_discountPaisa))),
          const SizedBox(height: 8),
          TextField(
            controller: _customer,
            textDirection: TextDirection.ltr,
            decoration: InputDecoration(
                labelText: l10n.customerPhoneOptional,
                hintText: '03001234567',
                border: const OutlineInputBorder()),
          ),
          const SizedBox(height: 12),
          Text(l10n.cashReceived, style: Theme.of(context).textTheme.titleMedium),
          Wrap(spacing: 8, children: [
            for (final paisa in [50000, 100000, 200000, 500000])
              ActionChip(
                label: LtrText(formatPaisa(paisa)),
                onPressed: () =>
                    setState(() => _received.text = (paisa / 100).toStringAsFixed(0)),
              ),
            ActionChip(
              label: Text(l10n.exact),
              onPressed: () =>
                  setState(() => _received.text = (_total / 100).toStringAsFixed(2)),
            ),
          ]),
          const SizedBox(height: 8),
          TextField(
            controller: _received,
            keyboardType: const TextInputType.numberWithOptions(decimal: true),
            textDirection: TextDirection.ltr,
            onChanged: (_) => setState(() {}),
            decoration: InputDecoration(
              labelText: l10n.receivedRs,
              hintText: '0.00',
              border: const OutlineInputBorder(),
              suffixText: _receivedPaisa >= _total
                  ? l10n.changeLabel(formatPaisa(_receivedPaisa - _total))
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
            child: Text(l10n.chargeTotal(formatPaisa(_total))),
          ),
        ],
      ),
    );
  }
}

class ScannerScreen extends StatefulWidget {
  const ScannerScreen({super.key});

  @override
  State<ScannerScreen> createState() => _ScannerScreenState();
}

class _ScannerScreenState extends State<ScannerScreen> {
  bool _popped = false;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: Text(AppLocalizations.of(context)!.scanBarcode)),
      body: MobileScanner(
        onDetect: (capture) {
          if (_popped) return;
          final code =
              capture.barcodes.isNotEmpty ? capture.barcodes.first.rawValue : null;
          if (code != null) {
            _popped = true;
            Navigator.of(context).pop(code);
          }
        },
      ),
    );
  }
}
