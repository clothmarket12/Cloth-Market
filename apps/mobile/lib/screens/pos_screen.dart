import 'dart:math';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'scanner_screen.dart' show ScannerScreen;


import '../api.dart';
import '../l10n/app_localizations.dart';
import '../models.dart';
import '../offline_queue.dart';
import '../phone.dart';
import '../tax.dart';
import '../widgets/ltr_text.dart';
import '../widgets/notif_bell.dart';
import '../widgets/invoice_actions.dart';
import 'pos_charge_flow.dart';

/// W1/W2 from docs/Wireframes.md: scan-first POS with cart, tax, PIN elevation,
/// offline catalog fallback, and queued sales conflict resolution.
class PosScreen extends StatefulWidget {
  const PosScreen({super.key, this.refreshSignal, this.tabIndex = 0});

  /// SYS2-MOB-002: notified whenever the shell switches tabs. The POS is kept
  /// alive in the IndexedStack, so a one-shot initState tax-class fetch goes
  /// stale when an admin edits rates mid-session; refresh when this tab
  /// becomes active again (the ApiClient TTL throttles the actual request).
  final ValueListenable<int>? refreshSignal;
  final int tabIndex;

  @override
  State<PosScreen> createState() => _PosScreenState();
}

class _PosScreenState extends State<PosScreen> with PosChargeFlowMixin {
  // ---- PosChargeFlowMixin hooks (pos_charge_flow.dart) ----
  @override
  List<CartLine> get chargeCart => _cart;
  @override
  String get chargeCustomerPhone => _customer.text.trim();
  @override
  String get chargeDiscountType => _discountType;
  @override
  double get chargeDiscountValue => _discountValue;
  @override
  // SYS4-MOB-003: the exact integer amount-discount paisa (comma-aware, <=2
  // decimals) already used for display and the online charge. The offline
  // queue must persist the same integer so a comma-formatted amount discount
  // is not silently dropped from the replay.
  int get chargeDiscountAmountPaisa => _discountAmountPaisa ?? 0;
  @override
  int get chargeNetTotal => _total;
  @override
  String? get chargeIdempotencyKey => _cartIdempotencyKey;
  @override
  set chargeIdempotencyKey(String? value) => _cartIdempotencyKey = value;
  @override
  void chargeSetState(VoidCallback fn) => setState(fn);
  @override
  void clearChargeState() {
    setState(() {
      _cart.clear();
      _received.clear();
      _customer.clear();
      _discount.clear();
      _discountValue = 0;
      _cartIdempotencyKey = null;
      _error = null;
    });
  }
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
  // SYS3-XSYS-003: the rupee-amount discount parses through the EXACT
  // string parser (same half-up, <=2-decimal contract as the dashboard's
  // toHundredths). Invalid (>2-decimal) input yields null — Charge disables
  // instead of silently committing a different amount.
  int? get _discountAmountPaisa {
    final text = _discount.text.trim();
    if (text.isEmpty) return 0;
    return parsePaisaFromDecimalString(text);
  }

  bool get _discountInvalid =>
      _discountType == 'amount' && _discountAmountPaisa == null;

  /// SYS4-MOB-001: the optional customer phone must satisfy the server's
  /// PHONE_PATTERN at capture time. A phone that passes here but would 400 on
  /// replay can never be committed once queued offline, so it is rejected up
  /// front (the cashier can clear the field or fix it).
  bool get _customerPhoneInvalid => !isValidCustomerPhone(_customer.text);

  int get _discountPaisa => _discountType == 'percent'
      ? (_subtotal * _discountValue / 100).round()
      : (_discountAmountPaisa ?? 0).clamp(0, _subtotal);
  // cs-01 + cs-02: net-of-discount tax at the tenant's configured rates — the
  // same model PosService.totals records (shared defaults until the fetch
  // resolves / offline).
  int get _taxPaisa => posNetTaxPaisa(_cart, _discountPaisa, api.taxClasses);
  int get _total => max(0, _subtotal - _discountPaisa + _taxPaisa);

  /// SYS-UX-014: the single non-zero tax rate applied to the cart, or null
  /// when the lines mix rates (or none is taxable). Drives the tax-line label
  /// so it names the tenant's ACTUAL rate instead of a hardcoded 17%.
  int? get _singleAppliedTaxRateBps {
    final rates = <int>{};
    for (final l in _cart) {
      if (l.totalPaisa <= 0) continue;
      final rate = resolveTaxRateBps(l.taxClass, api.taxClasses);
      if (rate <= 0) continue;
      rates.add(rate);
      if (rates.length > 1) return null;
    }
    return rates.length == 1 ? rates.first : null;
  }

  /// 1700 bps -> "17", 1750 bps -> "17.5" (no trailing ".0").
  String _formatRateBps(int bps) {
    final value = bps / 100;
    return value == value.roundToDouble()
        ? value.toInt().toString()
        : value.toString();
  }

  // F-31 + SYS3-XSYS-003: decimal rupees parse through the shared
  // parsePaisaFromDecimalString — exact string parsing, <=2 fraction digits,
  // identical half-up behavior across mobile/dashboard/admin. Invalid or
  // >2-decimal input yields null -> 0 (the Charge button disables on NaN
  // downstream, mirroring the dashboard's toHundredths reject).
  int get _receivedPaisa => parsePaisaFromDecimalString(_received.text) ?? 0;

  /// SYS2-MOB-003 / SYS2-CON-001: normalize the discount at INPUT time so the
  /// displayed totals, the cart-discount payload and the offline queue all use
  /// ONE value. Percent values are rounded to a whole percent (the server's
  /// DiscountDto is @IsInt and applies exactly the integer it receives) and
  /// clamped to 0..100 like the dashboard; rupee amounts stay fractional and
  /// non-negative. Rounding here — not at payload-build time — removes the
  /// display-vs-committed drift for 12.5%-style input.
  double _normalizeDiscount(double raw, String type) =>
      type == 'percent' ? raw.clamp(0, 100).roundToDouble() : max(0, raw);

  @override
  void initState() {
    super.initState();
    widget.refreshSignal?.addListener(_onTabActivated);
    // cs-01: load tenant tax classes so displayed totals/change match the
    // recorded order (shared defaults until the fetch resolves).
    _refreshTaxClasses();
  }

  @override
  void dispose() {
    widget.refreshSignal?.removeListener(_onTabActivated);
    _search.dispose();
    _customer.dispose();
    _received.dispose();
    _discount.dispose();
    super.dispose();
  }

  /// SYS2-MOB-002: re-fetch the tenant tax classes when the POS tab becomes
  /// active again (the ApiClient TTL throttles the request), so a mid-session
  /// rate edit cannot leave displayed totals drifting from checkout pricing.
  void _onTabActivated() {
    if (widget.refreshSignal?.value != widget.tabIndex) return;
    _refreshTaxClasses();
  }

  void _refreshTaxClasses() {
    api.loadTaxClasses().then((_) {
      if (mounted) setState(() {});
    });
  }

  void _invalidateIdempotencyKey() {
    _cartIdempotencyKey = null;
  }

  Future<void> _searchProducts() async {
    // SYS4-MOB-004: capture localization synchronously before the first await
    // so a post-await setState can never look up a deactivated widget's
    // ancestor after sign-out/close.
    final l10n = AppLocalizations.of(context)!;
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
      if (!mounted) return;
      setState(() {
        _results = products;
        _error = null;
      });
    } catch (e) {
      // F-60: Fall back to locally cached catalog when offline. SYS-MOB-004:
      // only ACTIVE products are sellable (the server rejects draft/archived
      // at replay), so never offer the draft/archived rows the Stock tab's
      // unfiltered browse put in the shared cache.
      final cached =
          await api.loadCachedCatalog(query: _search.text, onlyActive: true);
      if (!mounted) return;
      if (cached.isNotEmpty) {
        setState(() {
          _results = cached;
          _error = l10n.offlineCatalog(cached.length);
        });
      } else {
        setState(() => _error = e.toString());
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _add(Product product, Variant variant) {
    _invalidateIdempotencyKey();
    // SYS-MOB-004: defense in depth — a draft/archived product is not sellable
    // (the server would reject the replay with PRODUCT_UNAVAILABLE after the
    // cash and goods already changed hands offline).
    // SYS4-MOB-007: surface the decline instead of a silent no-op so a cashier
    // scanning a draft/archived SKU sees why nothing happened.
    if (product.status != 'active') {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
                AppLocalizations.of(context)!.productNotForSale(product.name)),
          ),
        );
      }
      return;
    }
    final existing = _cart.where((l) => l.variantId == variant.id).toList();
    if (existing.isNotEmpty) {
      if (existing.first.qty >= variant.stock) {
        // SYS4-MOB-004: the ACTIVE branch can run after an await in _scan —
        // never touch the context/setState on a disposed screen.
        if (!mounted) return;
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(AppLocalizations.of(context)!
                .stockLimitMessage(variant.stock, variant.sku)),
          ),
        );
        return;
      }
      if (!mounted) return;
      setState(() => existing.first.qty += 1);
    } else {
      if (variant.stock <= 0) return;
      if (!mounted) return;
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
      if (!mounted) return;
      final variant = Variant.fromJson(data['variant'] as Map<String, dynamic>);
      final product = Product.fromJson(data['product'] as Map<String, dynamic>);
      _add(product, variant);
    } catch (_) {
      // SYS-MOB-004: same active-only restriction for the barcode fallback.
      final cached = await api.loadCachedCatalog(query: code, onlyActive: true);
      if (!mounted) return;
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
    final idem = _cartIdempotencyKey ??= newChargeUuid();
    final payments = [
      {
        'method': 'cash',
        'amountPaisa': _receivedPaisa >= _total ? _receivedPaisa : _total,
      }
    ];
    String? verifiedElevationToken;
    // SYS-MOB-005: track the server-side cart so a failed charge that is
    // queued for offline replay does not leave an abandoned 'open' pos_carts
    // row behind (nothing on the mobile client ever resumes it).
    String? serverCartId;
    try {
      // SYS5-MOB-005: per-install device id, not the shared 'flutter-pos'.
      final cartRes =
          await api.post('/pos/carts', {'device_id': await resolveDeviceId()});
      final cartId = cartRes['id'] as String;
      serverCartId = cartId;
      for (final line in _cart) {
        await api.post(
          '/pos/carts/$cartId/items',
          {'variantId': line.variantId, 'qty': line.qty},
        );
      }
      // SYS4-MOB-003: gate on the exact integer amount-discount paisa too —
      // a comma-formatted amount discount leaves _discountValue == 0 even
      // though _discountAmountPaisa (and the displayed total) carry the real
      // discount, so gating on _discountValue alone would silently drop it.
      final hasDiscount = _discountType == 'percent'
          ? _discountValue > 0
          : (_discountAmountPaisa ?? 0) > 0;
      if (hasDiscount && !_discountInvalid) {
        final discountPayloadValue = _discountType == 'percent'
            ? _discountValue.round()
            : (_discountAmountPaisa ?? 0);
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
            final pin = await promptPin();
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
      showSaleComplete(co as Map<String, dynamic>);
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
              showSaleComplete(probe.receipt!);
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
          await abandonServerCart(serverCartId);
          await enqueueOfflineSale(idem, payments, verifiedElevationToken);
          return;
        }
        // SYS2-MOB-001: business-conflict failures (INVALID_PAYMENT 400,
        // STOCK_INSUFFICIENT / PRODUCT_UNAVAILABLE 409, tenant/subscription
        // 403) never commit, but every retry creates a FRESH server cart
        // (the POST /pos/carts above) that the checkout catch leaves 'open'.
        // Release the open row before surfacing the error so repeated failed
        // attempts cannot accumulate stranded pos_carts rows.
        await abandonServerCart(serverCartId);
        setState(() => _error = e.toString());
      } else {
        // Network-level failure (timeout / dropped connection): the checkout
        // may still have committed server-side. Probe before queueing for
        // offline replay so a committed sale is confirmed, not re-submitted.
        try {
          final probe = await api.probeCheckoutIdempotency(idem);
          if (probe.completed && probe.receipt != null) {
            showSaleComplete(probe.receipt!);
            return;
          }
        } catch (_) {
          // Probe failed: queue the sale for offline replay as before.
        }
        await abandonServerCart(serverCartId);
        await enqueueOfflineSale(idem, payments, verifiedElevationToken);
      }
    } finally {
      setState(() => _busy = false);
    }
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
            onPressed: signOutWithPendingGuard,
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
                  onTap: showOfflineQueueDialog,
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
                          onPressed: showOfflineQueueDialog,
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
                    tooltip: l10n.decreaseQuantity,
                    onPressed: () => _setQty(l, l.qty - 1),
                  ),
                  Text(l.qty.toString()),
                  IconButton(
                    icon: const Icon(Icons.add_circle_outline),
                    tooltip: l10n.increaseQuantity,
                    onPressed: () => _setQty(l, l.qty + 1),
                  ),
                ]),
                trailing: LtrText(formatPaisa(l.totalPaisa)),
              )),
          Text(l10n.subtotal(formatPaisa(_subtotal)),
              style: Theme.of(context).textTheme.titleMedium),
          if (_taxPaisa > 0)
            Text(
                // SYS-UX-014: name the applied class rate; mixed/zero rates
                // fall back to the neutral, rate-agnostic "Tax (GST)" label.
                _singleAppliedTaxRateBps != null
                    ? l10n.taxGstRate(_formatRateBps(_singleAppliedTaxRateBps!),
                        formatPaisa(_taxPaisa))
                    : l10n.taxGst(formatPaisa(_taxPaisa)),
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
                  final type = v ?? 'percent';
                  setState(() {
                    // Re-normalize the current field text for the new unit.
                    _discountType = type;
                    _discountValue = _normalizeDiscount(
                        double.tryParse(_discount.text.trim()) ?? 0, type);
                  });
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
                  final parsed = double.tryParse(v.trim()) ?? 0;
                  setState(
                      () => _discountValue = _normalizeDiscount(parsed, _discountType));
                  // Mirror the dashboard: an out-of-range percent is written
                  // back as 100 so the field cannot show a value the totals
                  // ignored. Do NOT rewrite on rounding alone — intermediate
                  // keystrokes while typing "12.5" round and would be eaten.
                  if (_discountType == 'percent' && parsed > 100) {
                    _discount.text = '100';
                  }
                },
              ),
            ),
          ]),
          if (_discountPaisa > 0) Text(l10n.discountLine(formatPaisa(_discountPaisa))),
          const SizedBox(height: 8),
          TextField(
            controller: _customer,
            textDirection: TextDirection.ltr,
            onChanged: (_) => setState(() {}),
            decoration: InputDecoration(
                labelText: l10n.customerPhoneOptional,
                hintText: '03001234567',
                border: const OutlineInputBorder(),
                errorText: _customerPhoneInvalid ? l10n.invalidCustomerPhone : null),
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
            onPressed: (_cart.isEmpty ||
                    _receivedPaisa < _total ||
                    _busy ||
                    _discountInvalid ||
                    _customerPhoneInvalid)
                ? null
                : _charge,
            child: Text(l10n.chargeTotal(formatPaisa(_total))),
          ),
        ],
      ),
    );
  }
}
