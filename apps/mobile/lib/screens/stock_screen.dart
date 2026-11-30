import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

import '../api.dart';
import '../l10n/app_localizations.dart';
import '../models.dart';
import '../widgets/ltr_text.dart';
import '../widgets/manager_pin_dialog.dart';
import '../widgets/notif_bell.dart';

class StockScreen extends StatefulWidget {
  const StockScreen({
    super.key,
    this.refreshSignal,
    this.tabIndex = 1,
    this.initialLowStockFilter = false,
    this.searchSeed,
  });

  final ValueListenable<int>? refreshSignal;
  final int tabIndex;
  final bool initialLowStockFilter;

  /// mob-24: a deep-linked SKU pre-fills the search field.
  final ValueListenable<String?>? searchSeed;

  @override
  State<StockScreen> createState() => _StockScreenState();
}

class _StockScreenState extends State<StockScreen> {
  late bool _lowStockOnly = widget.initialLowStockFilter;
  final TextEditingController _searchCtrl = TextEditingController();
  String _searchQuery = '';
  // cs-13 (3.12): server-side status filter (null = all statuses).
  String? _statusFilter;
  // cs-08: paged catalog browsing (server default was a silent 20 products).
  int _page = 1;
  int _total = 0;
  late Future<List<Product>> _future = _load();
  // mob-18: offline cache fallback banner state (non-empty cache only).
  bool _usingCache = false;
  DateTime? _cacheSavedAt;

  @override
  void initState() {
    super.initState();
    widget.refreshSignal?.addListener(_onTabChanged);
    widget.searchSeed?.addListener(_onSearchSeed);
  }

  @override
  void dispose() {
    widget.refreshSignal?.removeListener(_onTabChanged);
    widget.searchSeed?.removeListener(_onSearchSeed);
    _searchCtrl.dispose();
    super.dispose();
  }

  void _onTabChanged() {
    if (widget.refreshSignal?.value == widget.tabIndex) {
      _refresh();
    }
  }

  /// mob-24 review fix: the deep link must ALSO clear a stale status filter —
  /// a low-stock SKU under an active draft/archived filter returns nothing.
  /// The search field is visible too (TextEditingController set from the
  /// seed), not just the filtered list.
  void _onSearchSeed() {
    final v = widget.searchSeed?.value;
    if (v == null || v.isEmpty) return;
    _lowStockOnly = false;
    _statusFilter = null;
    _searchQuery = v;
    _searchCtrl.text = v;
    _page = 1;
    _refresh();
  }

  /// mob-18: "x min / hr / d ago" label for the offline banner, clamped at
  /// zero so clock skew can never produce a negative count.
  String _agoLabel(DateTime at) {
    final l10n = AppLocalizations.of(context)!;
    final diff = DateTime.now().difference(at);
    final minutes = diff.inMinutes < 0 ? 0 : diff.inMinutes;
    if (minutes < 60) return l10n.minutesAgo(minutes);
    final hours = diff.inHours < 0 ? 0 : diff.inHours;
    if (hours < 24) return l10n.hoursAgo(hours);
    final days = diff.inDays < 0 ? 0 : diff.inDays;
    return l10n.daysAgo(days);
  }

  Future<List<Product>> _load() async {
    try {
      // cs-08: paged browsing (page size 20). The low-stock filter is
      // client-side, so while it is active we fetch the server max (100,
      // bounded) to see beyond page 1 — the pager is hidden in that mode.
      final page = await api.getProductsPage(
        search: _searchQuery,
        status: _statusFilter,
        page: _lowStockOnly ? 1 : _page,
        pageSize: _lowStockOnly ? 100 : 20,
      );
      // cs-08 review fix: assign under a mounted guard — the FutureBuilder
      // only rebuilds its own subtree, so the pager row (a Column sibling)
      // needs this parent-level rebuild to appear on first load.
      if (mounted) {
        setState(() {
          _total = page.total;
          _usingCache = false;
        });
      }
      return page.items;
    } catch (e) {
      // Fallback to local cached catalog if offline (filter applied client-side)
      final cached = await api.loadCachedCatalog(query: _searchQuery);
      final s = _statusFilter;
      final items = s == null ? cached : cached.where((p) => p.status == s).toList();
      // mob-18: an EMPTY cache is not a fallback — rethrow so the error UI
      // (and its Retry button) stays reachable.
      if (items.isEmpty) rethrow;
      final savedAt = await api.cachedCatalogSavedAt();
      if (!mounted) return items;
      // Hide the pager offline — the cached union has no page boundaries.
      setState(() {
        _total = 0;
        _usingCache = true;
        _cacheSavedAt = savedAt;
      });
      return items;
    }
  }

  void _refresh() {
    setState(() {
      _page = 1;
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
    final l10n = AppLocalizations.of(context)!;
    return Scaffold(
      appBar: AppBar(
        title: Text(l10n.inventoryAndStock),
        actions: [
          IconButton(
            icon: const Icon(Icons.refresh),
            tooltip: l10n.refresh,
            onPressed: _refresh,
          ),
          const NotifBell(),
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
                  controller: _searchCtrl,
                  decoration: InputDecoration(
                    hintText: l10n.stockSearchHint,
                    prefixIcon: const Icon(Icons.search),
                    suffixIcon: _searchQuery.isNotEmpty
                        ? IconButton(
                            icon: const Icon(Icons.clear),
                            onPressed: () {
                              setState(() {
                                _searchCtrl.clear();
                                _searchQuery = '';
                                _page = 1;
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
                      _page = 1;
                      _future = _load();
                    });
                  },
                ),
                const SizedBox(height: 8),
                Row(
                  children: [
                    FilterChip(
                      label: Text(l10n.allItems),
                      selected: !_lowStockOnly,
                      onSelected: (val) {
                        // cs-08: toggling the filter refetches — low-stock
                        // mode needs the bounded 100-product fetch to see
                        // beyond page 1.
                        setState(() {
                          _lowStockOnly = false;
                          _page = 1;
                          _future = _load();
                        });
                      },
                    ),
                    const SizedBox(width: 8),
                    FilterChip(
                      avatar: const Icon(Icons.warning_amber, size: 16, color: Color(0xFFC47F17)),
                      label: Text(l10n.lowStockOnly),
                      selected: _lowStockOnly,
                      onSelected: (val) {
                        setState(() {
                          _lowStockOnly = true;
                          _page = 1;
                          _future = _load();
                        });
                      },
                    ),
                  ],
                ),
                const SizedBox(height: 8),
                // cs-13 (3.12): server-side status filter (Wrap so the four
                // chips never overflow on narrow screens).
                Wrap(
                  spacing: 8,
                  children: [
                    ChoiceChip(
                      label: Text(l10n.allStatuses),
                      selected: _statusFilter == null,
                      onSelected: (_) => setState(() {
                        _statusFilter = null;
                        _page = 1;
                        _future = _load();
                      }),
                    ),
                    ChoiceChip(
                      label: Text(l10n.statusActive),
                      selected: _statusFilter == 'active',
                      onSelected: (_) => setState(() {
                        _statusFilter = 'active';
                        _page = 1;
                        _future = _load();
                      }),
                    ),
                    ChoiceChip(
                      label: Text(l10n.statusDraft),
                      selected: _statusFilter == 'draft',
                      onSelected: (_) => setState(() {
                        _statusFilter = 'draft';
                        _page = 1;
                        _future = _load();
                      }),
                    ),
                    ChoiceChip(
                      label: Text(l10n.statusArchived),
                      selected: _statusFilter == 'archived',
                      onSelected: (_) => setState(() {
                        _statusFilter = 'archived';
                        _page = 1;
                        _future = _load();
                      }),
                    ),
                  ],
                ),
              ],
            ),
          ),
          // mob-18: offline cache fallback banner — only when a NON-EMPTY
          // cache was actually served, and it names how old the data is.
          if (_usingCache)
            Container(
              margin: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
              decoration: BoxDecoration(
                color: const Color(0xFFFFF3E0),
                borderRadius: BorderRadius.circular(8),
                border: Border.all(color: const Color(0xFFC47F17)),
              ),
              child: Row(
                children: [
                  const Icon(Icons.cloud_off_outlined, size: 18, color: Color(0xFFC47F17)),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      l10n.offlineCacheBanner(
                        _cacheSavedAt == null ? '' : _agoLabel(_cacheSavedAt!),
                      ),
                    ),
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
                              child: Text(l10n.retry),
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
                        _lowStockOnly ? l10n.noLowStock : l10n.noProducts,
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
                                  // cs-13 (3.12): badge non-active products so
                                  // drafts/archived are visibly distinct.
                                  if (product.status != 'active') ...[
                                    const SizedBox(width: 6),
                                    Container(
                                      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                                      decoration: BoxDecoration(
                                        color: (product.status == 'draft'
                                                ? const Color(0xFFC47F17)
                                                : Colors.grey.shade600)
                                            .withValues(alpha: 0.12),
                                        borderRadius: BorderRadius.circular(12),
                                        border: Border.all(
                                          color: product.status == 'draft'
                                              ? const Color(0xFFC47F17)
                                              : Colors.grey.shade600,
                                        ),
                                      ),
                                      child: Row(
                                        mainAxisSize: MainAxisSize.min,
                                        children: [
                                          Icon(
                                            product.status == 'draft'
                                                ? Icons.edit_note
                                                : Icons.archive_outlined,
                                            size: 13,
                                            color: product.status == 'draft'
                                                ? const Color(0xFFC47F17)
                                                : Colors.grey.shade600,
                                          ),
                                          const SizedBox(width: 4),
                                          Text(
                                            product.status == 'draft'
                                                ? l10n.statusDraft
                                                : l10n.statusArchived,
                                            style: TextStyle(
                                              color: product.status == 'draft'
                                                  ? const Color(0xFFC47F17)
                                                  : Colors.grey.shade600,
                                              fontWeight: FontWeight.bold,
                                              fontSize: 11.5,
                                            ),
                                          ),
                                        ],
                                      ),
                                    ),
                                  ],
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
          // cs-08: paged browsing pager. Hidden while the client-side
          // low-stock filter is active (that mode fetches a bounded 100
          // products and has no page semantics).
          if (_total > 20 && !_lowStockOnly)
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
                  Text(l10n.stockPageInfo(_page, _total)),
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

  Widget _buildVariantRow(Product product, Variant variant) {
    final l10n = AppLocalizations.of(context)!;
    Color badgeColor = Colors.green;
    IconData badgeIcon = Icons.check_circle_outline;
    String badgeText = l10n.inStock(variant.stock);

    if (variant.stock <= 0) {
      badgeColor = Colors.red;
      badgeIcon = Icons.remove_circle_outline;
      badgeText = variant.stock < 0 ? l10n.stockNegative(variant.stock) : l10n.outOfStock;
    } else if (variant.isLowStock) {
      badgeColor = const Color(0xFFC47F17);
      badgeIcon = Icons.warning_amber;
      badgeText = l10n.stockLeftLow(variant.stock);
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
                    LtrText(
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
                LtrText(
                  formatPaisa(variant.pricePaisa),
                  style: TextStyle(color: Colors.grey.shade700, fontSize: 12),
                ),
                if (variant.lowStockThreshold > 0)
                  Text(
                    l10n.thresholdLine(variant.lowStockThreshold),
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
                  minimumSize: const Size(0, 48),
                  tapTargetSize: MaterialTapTargetSize.padded,
                  padding: const EdgeInsets.symmetric(horizontal: 12),
                ),
                icon: const Icon(Icons.edit, size: 18),
                label: Text(l10n.adjust, style: const TextStyle(fontSize: 12)),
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
  // AUD-C2-023: one stable key for this dialog's submission. Retries within
  // the dialog (PIN re-prompts, transient re-taps before the server commits)
  // reuse it so the server replays ('adjust:' namespace) rather than applying
  // the same delta twice after a lost response.
  late final String _idempotencyKey = uuidV4();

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
        final l10n = AppLocalizations.of(context)!;
        elevationToken = await promptManagerPinElevation(
          context,
          title: l10n.managerAuthorization,
          reason: l10n.negativeStockElevationReason(
              widget.variant.sku, projectedStock),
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
            idempotencyKey: _idempotencyKey,
          );
          break;
        } on ApiException catch (e) {
          if ((e.code == 'PIN_REQUIRED' || e.code == 'STOCK_INSUFFICIENT') &&
              attempt == 0) {
            if (!mounted) rethrow;
            setState(() => _submitting = false);
            final l10n = AppLocalizations.of(context)!;
            final tok = await promptManagerPinElevation(
              context,
              title: l10n.managerAuthorization,
              reason: l10n.adjustNegativeReason,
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
            AppLocalizations.of(context)!
                .stockAdjusted(widget.variant.sku, _delta, projectedStock),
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
    final l10n = AppLocalizations.of(context)!;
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
              l10n.adjustStockTitle(widget.variant.sku),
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
            Text(l10n.currentStockLine(currentStock)),
            const SizedBox(height: 12),
            Text(l10n.quickPresets,
                style: const TextStyle(fontSize: 12, fontWeight: FontWeight.bold)),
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
              textDirection: TextDirection.ltr,
              decoration: InputDecoration(
                labelText: l10n.adjustmentDelta,
                hintText: l10n.deltaHint,
                border: const OutlineInputBorder(),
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
              decoration: InputDecoration(
                labelText: l10n.reasonLabel,
                border: const OutlineInputBorder(),
              ),
              items: [
                DropdownMenuItem(
                  value: 'count_adjustment',
                  child: Text(l10n.reasonCountAdjustment),
                ),
                DropdownMenuItem(
                  value: 'received',
                  child: Text(l10n.reasonReceived),
                ),
                DropdownMenuItem(
                  value: 'damaged',
                  child: Text(l10n.reasonDamaged),
                ),
                DropdownMenuItem(
                  value: 'sale',
                  child: Text(l10n.reasonSale),
                ),
                DropdownMenuItem(
                  value: 'return',
                  child: Text(l10n.reasonReturn),
                ),
              ],
              onChanged: (val) {
                if (val != null) setState(() => _reason = val);
              },
            ),
            const SizedBox(height: 12),
            TextField(
              controller: _noteCtrl,
              decoration: InputDecoration(
                labelText: l10n.noteOptional,
                hintText: l10n.noteHint,
                border: const OutlineInputBorder(),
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
                    l10n.projectedStock(currentStock, projectedStock),
                    style: TextStyle(
                      fontWeight: FontWeight.bold,
                      color: wouldBeNegative ? Colors.red.shade800 : Colors.green.shade800,
                    ),
                  ),
                  if (wouldBeNegative) ...[
                    const SizedBox(height: 4),
                    Text(
                      l10n.negativeStockWarning,
                      style: const TextStyle(fontSize: 11.5, color: Colors.red),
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
          child: Text(l10n.cancel),
        ),
        FilledButton(
          onPressed: _submitting ? null : _submit,
          child: _submitting
              ? const SizedBox(
                  width: 16,
                  height: 16,
                  child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                )
              : Text(l10n.apply),
        ),
      ],
    );
  }
}
