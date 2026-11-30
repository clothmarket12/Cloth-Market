import 'package:flutter/material.dart';

import '../api.dart';
import '../l10n/app_localizations.dart';
import '../offline_queue.dart';
import 'dead_letter_discard_dialog.dart';
import 'dead_letter_modify_dialog.dart';
import 'ltr_text.dart';
import 'manager_pin_dialog.dart';

/// Comprehensive Dead-Letter Conflict Resolution dialog (PR4-04).
/// Allows cashiers and managers to resolve 409 STOCK_INSUFFICIENT,
/// 403 PIN_REQUIRED, and unavailable items with 3 distinct workflows:
/// 1. Physical Inventory Reconciliation (Manager-elevated restock & sync)
/// 2. Item Modification (Adjust quantities/remove item & record cash refund)
/// 3. Audited Discard (Explicit reason & collected cash safety warning)
class DeadLetterResolutionDialog extends StatefulWidget {
  const DeadLetterResolutionDialog({super.key, this.selectedSaleId});

  final String? selectedSaleId;

  @override
  State<DeadLetterResolutionDialog> createState() => _DeadLetterResolutionDialogState();
}

class _DeadLetterResolutionDialogState extends State<DeadLetterResolutionDialog> {
  String? _activeSaleId;
  bool _busy = false;
  /// AUD-C3-022: (saleId|variantId) pairs already restocked by this dialog.
  /// A mid-loop failure leaves the committed SKUs here so a re-tap skips
  /// them; the stable idempotency key makes that replay safe even if this
  /// in-memory set is lost (app restart, dialog reopen).
  final Set<String> _reconciledVariants = <String>{};

  /// mob-21: localize the conflict type; unknown values fall back to the
  /// generic 'Unknown conflict' label instead of the raw enum name.
  String _conflictLabel(ConflictType type) {
    final l10n = AppLocalizations.of(context)!;
    switch (type) {
      case ConflictType.stockInsufficient:
        return l10n.conflictStockInsufficient;
      case ConflictType.pinRequired:
        return l10n.conflictPinRequired;
      case ConflictType.productUnavailable:
        return l10n.conflictProductUnavailable;
      case ConflictType.priceChanged:
        return l10n.conflictPriceChanged;
      case ConflictType.serverError:
        return l10n.conflictServerError;
      case ConflictType.unknown:
        return l10n.conflictUnknown;
    }
  }

  @override
  void initState() {
    super.initState();
    _activeSaleId = widget.selectedSaleId;
    // AUD-C4-021: the home-shell background sync timer pauses while this
    // dialog is open, so a retry cannot commit the sale being corrected.
    pendingSales.beginResolutionDialog();
  }

  @override
  void dispose() {
    pendingSales.endResolutionDialog();
    super.dispose();
  }

  PendingSale? _currentSale(List<PendingSale> failedSales) {
    if (failedSales.isEmpty) return null;
    if (_activeSaleId != null) {
      final found = failedSales.where((s) => s.id == _activeSaleId);
      if (found.isNotEmpty) return found.first;
    }
    return failedSales.first;
  }

  /// Resolves the parent product id for a sale item so the stock-adjust route
  /// receives the real product id (mob-02). Items persisted by newer builds
  /// carry `productId`; legacy queued sales only have `variantId`, so fall
  /// back to the cached catalog and then to a live SKU search.
  Future<String?> _resolveProductId(Map<String, dynamic> item, String variantId) async {
    final persisted = item['productId'] as String?;
    if (persisted != null && persisted.isNotEmpty) return persisted;
    final sku = item['sku']?.toString() ?? '';
    try {
      var products = await api.loadCachedCatalog(query: sku);
      if (products.isEmpty) {
        products = await api.getProducts(search: sku);
      }
      for (final product in products) {
        if (product.variants.any((v) => v.id == variantId)) return product.id;
      }
    } catch (_) {
      // Catalog unreachable; the caller reports this SKU as not adjusted.
    }
    return null;
  }

  Future<void> _reconcileStockAndSync(PendingSale sale) async {
    setState(() => _busy = true);
    final l10n = AppLocalizations.of(context)!;
    try {
      final token = await promptManagerPinElevation(
        context,
        title: l10n.physicalInventoryReconciliation,
        reason: l10n.reconcileElevationReason(sale.id),
      );
      if (token == null) {
        setState(() => _busy = false);
        return;
      }

      // Reconcile only the SKU that failed the stock check; if it cannot be
      // parsed from the error, fall back to all items (legacy behaviour).
      final targets = sale.conflictingSku == null
          ? sale.items
          : sale.items.where((i) => i['sku'] == sale.conflictingSku).toList();

      final failedSkus = <String>[];
      for (final item in targets) {
        final variantId = item['variantId'] as String?;
        final sku = item['sku']?.toString() ?? variantId ?? '?';
        if (variantId == null) {
          failedSkus.add(sku);
          continue;
        }
        // AUD-C3-022: skip SKUs this dialog already restocked. A previous
        // attempt may have committed them before a later SKU failed; the
        // stable key below also makes a re-send a server-side replay rather
        // than a second delta.
        final reconcileId = '${sale.id}|$variantId';
        if (_reconciledVariants.contains(reconcileId)) continue;
        final productId = await _resolveProductId(item, variantId);
        if (productId == null) {
          failedSkus.add(sku);
          continue;
        }
        final qty = ((item['qty'] ?? 1) as num).toInt();
        try {
          final res = await api.adjustStock(
            productId: productId,
            variantId: variantId,
            delta: qty,
            reason: 'count_adjustment',
            note: l10n.reconciliationNote(sale.id),
            allowNegative: true,
            elevationToken: token,
            // AUD-C3-022: stable per-(sale, variant) key so the server's
            // 'adjust:' replay returns the committed result for an already
            // restocked SKU instead of double-applying the delta on re-tap.
            idempotencyKey: 'reconcile:${sale.id}:$variantId',
          );
          final success = res is Map && (res['success'] == true || res['new_stock'] != null);
          if (success) {
            _reconciledVariants.add(reconcileId);
          } else {
            failedSkus.add(sku);
          }
        } catch (_) {
          // Per-variant failure recorded; the sale must not be reported synced.
          failedSkus.add(sku);
        }
      }

      if (failedSkus.isNotEmpty) {
        if (!mounted) return;
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(l10n.reconcileAdjustmentFailed(failedSkus.join(', '))),
            backgroundColor: Colors.red,
          ),
        );
        return;
      }

      // Re-queue the sale with the elevation token and sync it; retrySale
      // runs syncNow() itself.
      await pendingSales.retrySale(sale.id, elevationToken: token);

      if (!mounted) return;
      final stillQueued = pendingSales.items.any((s) => s.id == sale.id);
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(stillQueued ? l10n.reconcileStillQueued : l10n.inventoryReconciled),
          backgroundColor: stillQueued ? Colors.orange : Colors.green,
        ),
      );
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(l10n.reconciliationFailed(e.toString())),
          backgroundColor: Colors.red,
        ),
      );
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  /// AUD-C4-022: a sale whose single-use elevation token was consumed by the
  /// discount apply before checkout ran fails every replay with 403
  /// PIN_REQUIRED. syncNow now marks it 'failed'; this action re-prompts the
  /// Manager PIN and retries the sync with the fresh token.
  Future<void> _reverifyPinAndSync(PendingSale sale) async {
    setState(() => _busy = true);
    final l10n = AppLocalizations.of(context)!;
    try {
      final token = await promptManagerPinElevation(
        context,
        title: l10n.reverifyPinTitle,
        reason: l10n.reverifyPinReason(sale.id),
      );
      if (token == null) {
        setState(() => _busy = false);
        return;
      }
      // retrySale clears the failure, stores the fresh token and runs
      // syncNow() itself.
      await pendingSales.retrySale(sale.id, elevationToken: token);

      if (!mounted) return;
      final stillQueued = pendingSales.items.any((s) => s.id == sale.id);
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
              stillQueued ? l10n.reverifyPinStillQueued : l10n.reverifyPinSynced),
          backgroundColor: stillQueued ? Colors.orange : Colors.green,
        ),
      );
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(l10n.reconciliationFailed(e.toString())),
          backgroundColor: Colors.red,
        ),
      );
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;
    return ListenableBuilder(
      listenable: pendingSales,
      builder: (context, _) {
        final failedSales = pendingSales.items.where((s) => s.status == 'failed').toList();
        final pendingOnlySales = pendingSales.items.where((s) => s.status == 'pending').toList();

        if (failedSales.isEmpty && pendingOnlySales.isEmpty) {
          return AlertDialog(
            title: Text(l10n.offlineSalesQueue),
            content: Text(l10n.allSynced),
            actions: [
              TextButton(
                onPressed: () => Navigator.of(context).pop(),
                child: Text(l10n.close),
              ),
            ],
          );
        }

        final sale = _currentSale(failedSales);

        return AlertDialog(
          title: Row(
            children: [
              Icon(
                failedSales.isNotEmpty ? Icons.warning_amber : Icons.cloud_queue,
                color: failedSales.isNotEmpty ? Colors.red.shade700 : const Color(0xFFC47F17),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  failedSales.isNotEmpty
                      ? l10n.deadLetterConflict(failedSales.length)
                      : l10n.queuedOfflineSales(pendingOnlySales.length),
                  style: const TextStyle(fontSize: 16),
                ),
              ),
            ],
          ),
          content: SizedBox(
            width: 360,
            child: SingleChildScrollView(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  if (failedSales.isNotEmpty && sale != null) ...[
                    // Multiple failed sale selector chips
                    if (failedSales.length > 1) ...[
                      SingleChildScrollView(
                        scrollDirection: Axis.horizontal,
                        child: Row(
                          children: failedSales.map((s) {
                            final isSel = s.id == sale.id;
                            return Padding(
                              padding: const EdgeInsetsDirectional.only(end: 6, bottom: 8),
                              child: ChoiceChip(
                                label: Text(s.id.substring(0, 8)),
                                selected: isSel,
                                onSelected: (sel) {
                                  if (sel) setState(() => _activeSaleId = s.id);
                                },
                              ),
                            );
                          }).toList(),
                        ),
                      ),
                      const SizedBox(height: 6),
                    ],

                    // Conflict diagnostics banner
                    Container(
                      padding: const EdgeInsets.all(10),
                      decoration: BoxDecoration(
                        color: const Color(0xFFFFEBEE),
                        borderRadius: BorderRadius.circular(6),
                        border: Border.all(color: Colors.red.shade300),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            children: [
                              const Icon(Icons.error_outline, size: 16, color: Colors.red),
                              const SizedBox(width: 6),
                              Expanded(
                                child: Text(
                                  l10n.conflictLabel(_conflictLabel(sale.conflictType)),
                                  style: TextStyle(
                                    fontWeight: FontWeight.bold,
                                    color: Colors.red.shade900,
                                    fontSize: 12.5,
                                  ),
                                ),
                              ),
                            ],
                          ),
                          const SizedBox(height: 4),
                          Text(
                            sale.lastError ?? l10n.checkoutRejectedFallback,
                            style: const TextStyle(fontSize: 12, color: Colors.black87),
                          ),
                          // SYS-MOB-001: a sale the server COMMITTED at a
                          // total different from the cash collected needs a
                          // human reconciliation; explain instead of offering
                          // actions that re-price a committed sale.
                          if (sale.conflictType == ConflictType.priceChanged) ...[
                            const SizedBox(height: 6),
                            Text(
                              l10n.priceChangedExplanation,
                              style: const TextStyle(fontSize: 12, color: Colors.black87),
                            ),
                          ],
                        ],
                      ),
                    ),
                    const SizedBox(height: 10),

                    // Sale metadata summary
                    Row(
                      children: [
                        Expanded(
                          child: Text(
                            l10n.saleIdLine(
                                sale.id.length > 8 ? sale.id.substring(0, 8) : sale.id),
                            style: const TextStyle(fontSize: 12),
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                        const SizedBox(width: 8),
                        Text(
                          l10n.cashLine(formatPaisa(sale.netPaidOrTendered)),
                          style: const TextStyle(fontSize: 12, fontWeight: FontWeight.bold),
                        ),
                      ],
                    ),
                    const SizedBox(height: 8),

                    // Itemized breakdown
                    Text(l10n.saleItems,
                        style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 13)),
                    const SizedBox(height: 4),
                    ...sale.items.map((i) {
                      final sku = i['sku']?.toString() ?? '';
                      final isConflict = sale.conflictingSku != null && sku == sale.conflictingSku;

                      return Container(
                        margin: const EdgeInsets.only(bottom: 4),
                        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
                        decoration: BoxDecoration(
                          color: isConflict ? const Color(0xFFFFF3E0) : Colors.grey.shade50,
                          borderRadius: BorderRadius.circular(4),
                          border: isConflict ? Border.all(color: const Color(0xFFC47F17)) : null,
                        ),
                        child: Row(
                          children: [
                            Expanded(
                              child: Text(
                                l10n.qtyNameSku(
                                  ((i['qty'] ?? 1) as num).toInt(),
                                  i['name']?.toString() ?? l10n.item,
                                  sku,
                                ),
                                style: TextStyle(
                                  fontSize: 12,
                                  fontWeight: isConflict ? FontWeight.bold : FontWeight.normal,
                                ),
                              ),
                            ),
                            LtrText(
                              formatPaisa(((i['qty'] ?? 1) as num).toInt() *
                                  ((i['unitPricePaisa'] ?? 0) as num).toInt()),
                              style: const TextStyle(fontSize: 12),
                            ),
                          ],
                        ),
                      );
                    }),
                    const SizedBox(height: 12),

                    // Resolution Actions
                    Text(l10n.resolutionActions,
                        style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 13)),
                    const SizedBox(height: 6),
                    // Action 1: Reconcile Stock & Sync. SYS-MOB-001: hidden for
                    // a committed price-change entry — the stock is already
                    // deducted server-side and there is nothing to re-sync.
                    if (sale.conflictType != ConflictType.priceChanged)
                      FilledButton.icon(
                        style: FilledButton.styleFrom(
                          backgroundColor: const Color(0xFF2E7D32),
                          // mob-22: 48dp minimum touch target.
                          minimumSize: const Size.fromHeight(48),
                        ),
                        icon: const Icon(Icons.sync_alt, size: 16),
                        label: Text(l10n.reconcileStockSync,
                            style: const TextStyle(fontSize: 12.5)),
                        onPressed: _busy ? null : () => _reconcileStockAndSync(sale),
                      ),
                    // AUD-C4-022: only a PIN_REQUIRED conflict can be fixed by
                    // re-elevating; the token the sale carried was single-use
                    // and already consumed, so retry with a fresh one.
                    if (sale.conflictType == ConflictType.pinRequired) ...[
                      const SizedBox(height: 6),
                      FilledButton.icon(
                        style: FilledButton.styleFrom(
                          backgroundColor: const Color(0xFFC47F17),
                          // mob-22: 48dp minimum touch target.
                          minimumSize: const Size.fromHeight(48),
                        ),
                        icon: const Icon(Icons.lock_reset, size: 16),
                        label: Text(l10n.reverifyPinAction,
                            style: const TextStyle(fontSize: 12.5)),
                        onPressed: _busy ? null : () => _reverifyPinAndSync(sale),
                      ),
                    ],
                    const SizedBox(height: 6),
                    Row(
                      children: [
                        if (sale.conflictType != ConflictType.priceChanged) ...[
                          Expanded(
                            child: OutlinedButton.icon(
                              style: OutlinedButton.styleFrom(
                                // mob-22: 48dp minimum touch target.
                                minimumSize: const Size(0, 48),
                              ),
                              icon: const Icon(Icons.edit, size: 14),
                              label: Text(l10n.modifyItems,
                                  style: const TextStyle(fontSize: 12)),
                              onPressed: _busy
                                  ? null
                                  : () => showDeadLetterModifyItemsDialog(context, sale),
                            ),
                          ),
                          const SizedBox(width: 8),
                        ],
                        Expanded(
                          child: OutlinedButton.icon(
                            style: OutlinedButton.styleFrom(
                              // mob-22: 48dp minimum touch target.
                              minimumSize: const Size(0, 48),
                              foregroundColor: Colors.red.shade700,
                              side: BorderSide(color: Colors.red.shade300),
                            ),
                            icon: const Icon(Icons.delete_forever, size: 14),
                            label: Text(l10n.discardSale, style: const TextStyle(fontSize: 12)),
                            onPressed: _busy ? null : () =>
                                showDeadLetterDiscardDialog(context, sale),
                          ),
                        ),
                      ],
                    ),
                  ] else ...[
                    // Only pending sales queued
                    ListView.separated(
                      shrinkWrap: true,
                      physics: const NeverScrollableScrollPhysics(),
                      itemCount: pendingOnlySales.length,
                      separatorBuilder: (_, _) => const Divider(height: 8),
                      itemBuilder: (ctx, i) {
                        final s = pendingOnlySales[i];
                        return ListTile(
                          dense: true,
                          contentPadding: EdgeInsets.zero,
                          title: Text(l10n.pendingSaleLine(
                              s.items.length, formatPaisa(s.totalAmountPaisa))),
                          // SYS-MOB-007: surface the last transient error on
                          // pending rows too (e.g. a 401/5xx still retrying)
                          // so staff can see WHY the sale has not committed.
                          subtitle: Text(
                            s.lastError == null
                                ? l10n.queuedAt(formatPktDateTime(s.createdAt))
                                : '${l10n.queuedAt(formatPktDateTime(s.createdAt))}\n${s.lastError}',
                          ),
                          isThreeLine: s.lastError != null,
                          trailing: IconButton(
                            icon: const Icon(Icons.refresh),
                            tooltip: l10n.retrySync,
                            onPressed: () => pendingSales.syncNow(),
                          ),
                        );
                      },
                    ),
                  ],
                ],
              ),
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => pendingSales.syncNow(),
              child: Text(l10n.syncAll),
            ),
            TextButton(
              onPressed: () => Navigator.of(context).pop(),
              child: Text(l10n.close),
            ),
          ],
        );
      },
    );
  }
}
