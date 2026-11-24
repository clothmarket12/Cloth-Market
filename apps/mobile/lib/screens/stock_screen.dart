import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

import '../api.dart';
import '../models.dart';
import '../widgets/manager_pin_dialog.dart';

class StockScreen extends StatefulWidget {
  const StockScreen({
    super.key,
    this.refreshSignal,
    this.tabIndex = 1,
    this.initialLowStockFilter = false,
  });

  final ValueListenable<int>? refreshSignal;
  final int tabIndex;
  final bool initialLowStockFilter;

  @override
  State<StockScreen> createState() => _StockScreenState();
}

class _StockScreenState extends State<StockScreen> {
  late bool _lowStockOnly = widget.initialLowStockFilter;
  String _searchQuery = '';
  late Future<List<Product>> _future = _load();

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
      _refresh();
    }
  }

  Future<List<Product>> _load() async {
    try {
      return await api.getProducts(search: _searchQuery);
    } catch (_) {
      // Fallback to local cached catalog if offline
      return await api.loadCachedCatalog(query: _searchQuery);
    }
  }

  void _refresh() {
    setState(() {
      _future = _load();
    });
  }

  Future<void> _showAdjustStockDialog(Product product, Variant variant) async {
    final adjusted = await showDialog<bool>(
      context: context,
      barrierDismissible: false,
      builder: (ctx) => _StockAdjustDialog(product: product, variant: variant),
    );
    if (adjusted == true) {
      _refresh();
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text('Inventory & Stock'),
        actions: [
          IconButton(
            icon: const Icon(Icons.refresh),
            tooltip: 'Refresh',
            onPressed: _refresh,
          ),
        ],
      ),
      body: Column(
        children: [
          // Search & Filter controls
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
            child: Column(
              children: [
                TextField(
                  decoration: InputDecoration(
                    hintText: 'Search product, SKU, or barcode...',
                    prefixIcon: const Icon(Icons.search),
                    suffixIcon: _searchQuery.isNotEmpty
                        ? IconButton(
                            icon: const Icon(Icons.clear),
                            onPressed: () {
                              setState(() {
                                _searchQuery = '';
                                _future = _load();
                              });
                            },
                          )
                        : null,
                    border: OutlineInputBorder(borderRadius: BorderRadius.circular(8)),
                    contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                  ),
                  onSubmitted: (v) {
                    setState(() {
                      _searchQuery = v.trim();
                      _future = _load();
                    });
                  },
                ),
                const SizedBox(height: 8),
                Row(
                  children: [
                    FilterChip(
                      label: const Text('All Items'),
                      selected: !_lowStockOnly,
                      onSelected: (val) {
                        setState(() => _lowStockOnly = false);
                      },
                    ),
                    const SizedBox(width: 8),
                    FilterChip(
                      avatar: const Icon(Icons.warning_amber, size: 16, color: Color(0xFFC47F17)),
                      label: const Text('Low Stock Only'),
                      selected: _lowStockOnly,
                      onSelected: (val) {
                        setState(() => _lowStockOnly = true);
                      },
                    ),
                  ],
                ),
              ],
            ),
          ),
          const Divider(height: 1),
          // Product & Variant List
          Expanded(
            child: RefreshIndicator(
              onRefresh: () async => _refresh(),
              child: FutureBuilder<List<Product>>(
                future: _future,
                builder: (context, snapshot) {
                  if (snapshot.connectionState == ConnectionState.waiting) {
                    return const Center(child: CircularProgressIndicator());
                  }
                  if (snapshot.hasError) {
                    return Center(
                      child: Padding(
                        padding: const EdgeInsets.all(16),
                        child: Column(
                          mainAxisAlignment: MainAxisAlignment.center,
                          children: [
                            const Icon(Icons.error_outline, size: 48, color: Colors.red),
                            const SizedBox(height: 8),
                            Text(snapshot.error.toString(), textAlign: TextAlign.center),
                            const SizedBox(height: 12),
                            FilledButton(
                              onPressed: _refresh,
                              child: const Text('Retry'),
                            ),
                          ],
                        ),
                      ),
                    );
                  }

                  final products = snapshot.data ?? [];
                  final filteredProducts = products.where((p) {
                    if (!_lowStockOnly) return true;
                    return p.hasLowStock;
                  }).toList();

                  if (filteredProducts.isEmpty) {
                    return Center(
                      child: Text(
                        _lowStockOnly
                            ? 'No products are currently low on stock.'
                            : 'No products found.',
                      ),
                    );
                  }

                  return ListView.separated(
                    padding: const EdgeInsets.all(16),
                    itemCount: filteredProducts.length,
                    separatorBuilder: (_, _) => const SizedBox(height: 12),
                    itemBuilder: (context, index) {
                      final product = filteredProducts[index];
                      final variantsToShow = _lowStockOnly
                          ? product.variants.where((v) => v.isLowStock).toList()
                          : product.variants;

                      return Card(
                        elevation: 2,
                        child: Padding(
                          padding: const EdgeInsets.all(12),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Row(
                                children: [
                                  Expanded(
                                    child: Text(
                                      product.name,
                                      style: const TextStyle(
                                        fontSize: 16,
                                        fontWeight: FontWeight.bold,
                                      ),
                                    ),
                                  ),
                                  if (product.brand != null && product.brand!.isNotEmpty)
                                    Chip(
                                      visualDensity: VisualDensity.compact,
                                      label: Text(product.brand!, style: const TextStyle(fontSize: 11)),
                                    ),
                                ],
                              ),
                              const SizedBox(height: 8),
                              ...variantsToShow.map((v) => _buildVariantRow(product, v)),
                            ],
                          ),
                        ),
                      );
                    },
                  );
                },
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildVariantRow(Product product, Variant variant) {
    Color badgeColor = Colors.green;
    IconData badgeIcon = Icons.check_circle_outline;
    String badgeText = '${variant.stock} in stock';

    if (variant.stock <= 0) {
      badgeColor = Colors.red;
      badgeIcon = Icons.remove_circle_outline;
      badgeText = variant.stock < 0 ? '${variant.stock} (Negative)' : 'Out of stock';
    } else if (variant.isLowStock) {
      badgeColor = const Color(0xFFC47F17);
      badgeIcon = Icons.warning_amber;
      badgeText = '${variant.stock} left (Low)';
    }

    return Container(
      margin: const EdgeInsets.only(top: 8),
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(
        color: Colors.grey.shade50,
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: Colors.grey.shade200),
      ),
      child: Row(
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Text(
                      variant.sku,
                      style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 13.5),
                    ),
                    if (variant.label.isNotEmpty) ...[
                      const SizedBox(width: 6),
                      Text(
                        '· ${variant.label}',
                        style: TextStyle(color: Colors.grey.shade700, fontSize: 12.5),
                      ),
                    ],
                  ],
                ),
                const SizedBox(height: 4),
                Text(
                  formatPaisa(variant.pricePaisa),
                  style: TextStyle(color: Colors.grey.shade700, fontSize: 12),
                ),
                if (variant.lowStockThreshold > 0)
                  Text(
                    'Threshold: ${variant.lowStockThreshold}',
                    style: TextStyle(color: Colors.grey.shade500, fontSize: 11),
                  ),
              ],
            ),
          ),
          Column(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                decoration: BoxDecoration(
                  color: badgeColor.withValues(alpha: 0.12),
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(color: badgeColor),
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(badgeIcon, size: 13, color: badgeColor),
                    const SizedBox(width: 4),
                    Text(
                      badgeText,
                      style: TextStyle(
                        color: badgeColor,
                        fontWeight: FontWeight.bold,
                        fontSize: 11.5,
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 6),
              OutlinedButton.icon(
                style: OutlinedButton.styleFrom(
                  visualDensity: VisualDensity.compact,
                  padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                ),
                icon: const Icon(Icons.edit, size: 14),
                label: const Text('Adjust', style: TextStyle(fontSize: 12)),
                onPressed: () => _showAdjustStockDialog(product, variant),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

class _StockAdjustDialog extends StatefulWidget {
  const _StockAdjustDialog({required this.product, required this.variant});
  final Product product;
  final Variant variant;

  @override
  State<_StockAdjustDialog> createState() => _StockAdjustDialogState();
}

class _StockAdjustDialogState extends State<_StockAdjustDialog> {
  final _noteCtrl = TextEditingController();
  final _customDeltaCtrl = TextEditingController(text: '1');
  int _delta = 1;
  String _reason = 'count_adjustment';
  String? _dialogError;
  bool _submitting = false;

  @override
  void dispose() {
    _noteCtrl.dispose();
    _customDeltaCtrl.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    final currentStock = widget.variant.stock;
    final projectedStock = currentStock + _delta;
    final wouldBeNegative = projectedStock < 0;

    String? elevationToken;
    try {
      if (wouldBeNegative) {
        if (!mounted) return;
        elevationToken = await promptManagerPinElevation(
          context,
          title: 'Manager Authorization',
          reason: 'Allowing negative stock (${widget.variant.sku}: $projectedStock) requires Manager PIN.',
        );
        if (elevationToken == null) {
          return;
        }
      }

      setState(() {
        _submitting = true;
        _dialogError = null;
      });

      for (int attempt = 0; attempt < 2; attempt++) {
        try {
          await api.adjustStock(
            productId: widget.product.id,
            variantId: widget.variant.id,
            delta: _delta,
            reason: _reason,
            note: _noteCtrl.text.trim(),
            allowNegative: elevationToken != null,
            elevationToken: elevationToken,
          );
          break;
        } on ApiException catch (e) {
          if ((e.code == 'PIN_REQUIRED' || e.code == 'STOCK_INSUFFICIENT') &&
              attempt == 0) {
            if (!mounted) rethrow;
            setState(() => _submitting = false);
            final tok = await promptManagerPinElevation(
              context,
              title: 'Manager Authorization',
              reason: 'Adjusting negative stock requires Manager PIN.',
            );
            if (tok == null) rethrow;
            elevationToken = tok;
            setState(() => _submitting = true);
            continue;
          }
          rethrow;
        }
      }

      if (!mounted) return;
      Navigator.of(context).pop(true);
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            '${widget.variant.sku}: Stock adjusted by $_delta (New stock: $projectedStock)',
          ),
          backgroundColor: Colors.green,
        ),
      );
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _submitting = false;
        _dialogError = e is ApiException ? e.message : e.toString();
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final currentStock = widget.variant.stock;
    final projectedStock = currentStock + _delta;
    final wouldBeNegative = projectedStock < 0;

    return AlertDialog(
      title: Row(
        children: [
          const Icon(Icons.inventory_2, color: Color(0xFFC47F17)),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              'Adjust Stock: ${widget.variant.sku}',
              style: const TextStyle(fontSize: 16),
            ),
          ),
        ],
      ),
      content: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              '${widget.product.name} ${widget.variant.label.isNotEmpty ? "(${widget.variant.label})" : ""}',
              style: const TextStyle(fontWeight: FontWeight.bold),
            ),
            const SizedBox(height: 4),
            Text('Current Stock: $currentStock'),
            const SizedBox(height: 12),
            const Text('Quick Presets:', style: TextStyle(fontSize: 12, fontWeight: FontWeight.bold)),
            const SizedBox(height: 6),
            Wrap(
              spacing: 8,
              children: [1, 5, -1, -5].map((d) {
                final isSelected = _delta == d;
                return ChoiceChip(
                  label: Text(d > 0 ? '+$d' : '$d'),
                  selected: isSelected,
                  onSelected: (selected) {
                    if (selected) {
                      setState(() {
                        _delta = d;
                        _customDeltaCtrl.text = d.toString();
                      });
                    }
                  },
                );
              }).toList(),
            ),
            const SizedBox(height: 12),
            TextField(
              controller: _customDeltaCtrl,
              keyboardType: const TextInputType.numberWithOptions(signed: true),
              decoration: const InputDecoration(
                labelText: 'Adjustment Delta (+ / -)',
                hintText: 'e.g. 5 or -2',
                border: OutlineInputBorder(),
              ),
              onChanged: (val) {
                final parsed = int.tryParse(val.trim());
                if (parsed != null) {
                  setState(() => _delta = parsed);
                }
              },
            ),
            const SizedBox(height: 12),
            DropdownButtonFormField<String>(
              initialValue: _reason,
              decoration: const InputDecoration(
                labelText: 'Reason',
                border: OutlineInputBorder(),
              ),
              items: const [
                DropdownMenuItem(
                  value: 'count_adjustment',
                  child: Text('Inventory Count / Audit'),
                ),
                DropdownMenuItem(
                  value: 'received',
                  child: Text('Shipment Received'),
                ),
                DropdownMenuItem(
                  value: 'damaged',
                  child: Text('Damaged / Written-off'),
                ),
                DropdownMenuItem(
                  value: 'sale',
                  child: Text('Manual POS Sale Adjustment'),
                ),
                DropdownMenuItem(
                  value: 'return',
                  child: Text('Customer Return Restock'),
                ),
              ],
              onChanged: (val) {
                if (val != null) setState(() => _reason = val);
              },
            ),
            const SizedBox(height: 12),
            TextField(
              controller: _noteCtrl,
              decoration: const InputDecoration(
                labelText: 'Note (optional)',
                hintText: 'e.g. Box damaged in storage',
                border: OutlineInputBorder(),
              ),
            ),
            const SizedBox(height: 14),
            Container(
              padding: const EdgeInsets.all(10),
              decoration: BoxDecoration(
                color: wouldBeNegative ? const Color(0xFFFFEBEE) : const Color(0xFFF1F8E9),
                borderRadius: BorderRadius.circular(6),
                border: Border.all(
                  color: wouldBeNegative ? Colors.red.shade300 : Colors.green.shade300,
                ),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'Projected Stock: $currentStock → $projectedStock',
                    style: TextStyle(
                      fontWeight: FontWeight.bold,
                      color: wouldBeNegative ? Colors.red.shade800 : Colors.green.shade800,
                    ),
                  ),
                  if (wouldBeNegative) ...[
                    const SizedBox(height: 4),
                    const Text(
                      '⚠️ Negative stock adjustment requires Manager PIN elevation.',
                      style: TextStyle(fontSize: 11.5, color: Colors.red),
                    ),
                  ],
                ],
              ),
            ),
            if (_dialogError != null) ...[
              const SizedBox(height: 8),
              Text(
                _dialogError!,
                style: const TextStyle(color: Colors.red, fontSize: 12),
              ),
            ],
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: _submitting ? null : () => Navigator.of(context).pop(false),
          child: const Text('Cancel'),
        ),
        FilledButton(
          onPressed: _submitting ? null : _submit,
          child: _submitting
              ? const SizedBox(
                  width: 16,
                  height: 16,
                  child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                )
              : const Text('Apply'),
        ),
      ],
    );
  }
}
