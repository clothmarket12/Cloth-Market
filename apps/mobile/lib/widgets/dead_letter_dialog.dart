import 'package:flutter/material.dart';

import '../api.dart';
import '../l10n/app_localizations.dart';
import '../models.dart';
import '../offline_queue.dart';
import 'ltr_text.dart';
import 'manager_pin_dialog.dart';

/// AUD-C3-020: the sale discount exactly as the server applies it
/// (packages/shared/src/tax.ts — percent is `round(subtotal * pct / 100)`,
/// amount is the stored paisa value clamped to the subtotal).
int _estimateDiscountPaisa(int subtotalPaisa, Map<String, dynamic>? discount) {
  if (discount == null || subtotalPaisa <= 0) return 0;
  final type = discount['type']?.toString();
  final value = (discount['value'] as num?)?.toDouble() ?? 0;
  final raw = type == 'percent'
      ? (subtotalPaisa * value / 100).round()
      : value.round();
  return raw.clamp(0, subtotalPaisa);
}

/// AUD-C3-020: discount + tax aware estimate of the edited cart, mirroring
/// `pos_screen._total` (subtotal - discount + [posNetTaxPaisa]). Items queued
/// by older builds carry no `taxClass`, so the fallback is the zero rate
/// rather than the 17% 'std' default: an estimate must never overstate the
/// cash owed and wrongly block a legitimate correction. The authoritative
/// total is the server quote, which replaces this estimate on save.
int _estimateTotalPaisa(
    List<Map<String, dynamic>> items, Map<String, dynamic>? discount) {
  var subtotal = 0;
  final lines = <CartLine>[];
  for (final item in items) {
    final qty = ((item['qty'] ?? 0) as num).toInt();
    final price = ((item['unitPricePaisa'] ?? 0) as num).toInt();
    subtotal += qty * price;
    lines.add(CartLine(
      productId: item['productId']?.toString() ?? '',
      variantId: item['variantId']?.toString() ?? '',
      name: item['name']?.toString() ?? '',
      sku: item['sku']?.toString() ?? '',
      qty: qty,
      unitPricePaisa: price,
      taxClass: item['taxClass']?.toString() ?? 'zero',
    ));
  }
  final discountPaisa = _estimateDiscountPaisa(subtotal, discount);
  final taxPaisa = posNetTaxPaisa(lines, discountPaisa, api.taxClasses);
  final total = subtotal - discountPaisa + taxPaisa;
  return total < 0 ? 0 : total;
}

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

  Future<void> _showModifyItemsDialog(PendingSale sale) async {
    final l10n = AppLocalizations.of(context)!;
    final editableItems = sale.items
        .map((i) => Map<String, dynamic>.from(i))
        .toList();
    // AUD-C2-021: save-time state lives outside the builder so it survives
    // the setSubState rebuilds (a rejected quote must keep the dialog open).
    String? saveError;
    bool saving = false;
    // AUD-C3-020: the last successful server quote for the CURRENT edited
    // cart. Once set, the banner / New Total / cap read the quote total (the
    // exact amount checkout will require) instead of the queue-time estimate.
    // Invalidated on every edit. Lets the guard path show the true refund.
    int? quotedTotalPaisa;

    await showDialog<void>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (context, setSubState) {
          // AUD-C3-020: discount + tax aware estimate mirroring
          // `pos_screen._total` (the old gross queue-time sum ignored both and
          // instructed the wrong refund on every discounted sale).
          final estimatedTotalPaisa =
              _estimateTotalPaisa(editableItems, sale.discount);
          final displayTotalPaisa = quotedTotalPaisa ?? estimatedTotalPaisa;
          // AUD-C2-020: baseline on the NET cash actually kept (tendered minus
          // change already handed back), never the tendered sum — otherwise
          // the refund is overstated by the change and the cap lets staff
          // record cash that was never collected.
          final collectedPaisa = sale.netPaidOrTendered;
          final refundDuePaisa = collectedPaisa - displayTotalPaisa;

          return AlertDialog(
            title: Text(l10n.modifyItemsTitle),
            content: SizedBox(
              width: 360,
              child: SingleChildScrollView(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      l10n.modifyItemsDescription,
                      style: const TextStyle(fontSize: 12.5),
                    ),
                    const SizedBox(height: 12),
                    ...editableItems.asMap().entries.map((entry) {
                      final idx = entry.key;
                      final item = entry.value;
                      final isConflict = sale.conflictingSku != null &&
                          item['sku'] == sale.conflictingSku;
                      // AUD-C1-030 / AUD-C2-020 / AUD-C3-020: never let a
                      // correction record more cash than was actually
                      // collected. Increments are allowed only while the
                      // discount/tax aware total stays within the NET cash
                      // kept (tendered minus change already returned).
                      final unitPrice =
                          ((item['unitPricePaisa'] ?? 0) as num).toInt();
                      final canIncrement =
                          displayTotalPaisa + unitPrice <= collectedPaisa;

                      return Container(
                        margin: const EdgeInsets.only(bottom: 8),
                        padding: const EdgeInsets.all(8),
                        decoration: BoxDecoration(
                          color: isConflict ? const Color(0xFFFFEBEE) : Colors.grey.shade100,
                          borderRadius: BorderRadius.circular(6),
                          border: isConflict ? Border.all(color: Colors.red.shade300) : null,
                        ),
                        child: Row(
                          children: [
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    item['name']?.toString() ?? l10n.item,
                                    style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 13),
                                  ),
                                  Text(
                                    '${item['sku'] ?? ''} · ${formatPaisa((item['unitPricePaisa'] as num).toInt())}',
                                    style: TextStyle(fontSize: 12, color: Colors.grey.shade700),
                                  ),
                                ],
                              ),
                            ),
                            IconButton(
                              icon: const Icon(Icons.remove_circle_outline, size: 20),
                              onPressed: () {
                                final current = ((item['qty'] ?? 1) as num).toInt();
                                setSubState(() {
                                  if (current > 1) {
                                    item['qty'] = current - 1;
                                  } else {
                                    editableItems.removeAt(idx);
                                  }
                                  // AUD-C3-020: the cached quote priced the
                                  // pre-edit cart — drop it so the display
                                  // reverts to the fresh estimate.
                                  quotedTotalPaisa = null;
                                  saveError = null;
                                });
                              },
                            ),
                            Text(
                              '${item['qty']}',
                              style: const TextStyle(fontWeight: FontWeight.bold),
                            ),
                            IconButton(
                              icon: const Icon(Icons.add_circle_outline, size: 20),
                              // Disabled once another unit would push the
                              // recorded total above the cash already paid.
                              onPressed: canIncrement
                                  ? () {
                                      final current =
                                          ((item['qty'] ?? 1) as num).toInt();
                                      setSubState(() {
                                        item['qty'] = current + 1;
                                        quotedTotalPaisa = null;
                                        saveError = null;
                                      });
                                    }
                                  : null,
                            ),
                            IconButton(
                              icon: const Icon(Icons.delete_outline, size: 20, color: Colors.red),
                              onPressed: () {
                                setSubState(() {
                                  editableItems.removeAt(idx);
                                  quotedTotalPaisa = null;
                                  saveError = null;
                                });
                              },
                            ),
                          ],
                        ),
                      );
                    }),
                    const Divider(height: 16),
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Text(l10n.originalPaid,
                            style: const TextStyle(fontSize: 12.5)),
                        // AUD-C2-020: show the net retained cash (what the
                        // drawer actually holds), not the tendered amount.
                        Text(formatPaisa(collectedPaisa),
                            style: const TextStyle(fontSize: 12.5)),
                      ],
                    ),
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Text(l10n.newTotal,
                            style: const TextStyle(fontWeight: FontWeight.bold)),
                        // AUD-C3-020: quote total once the server has priced
                        // the edited cart, otherwise the discount/tax aware
                        // estimate.
                        Text(formatPaisa(displayTotalPaisa),
                            style: const TextStyle(fontWeight: FontWeight.bold)),
                      ],
                    ),
                    if (refundDuePaisa > 0) ...[
                      const SizedBox(height: 8),
                      Container(
                        padding: const EdgeInsets.all(8),
                        decoration: BoxDecoration(
                          color: const Color(0xFFE8F5E9),
                          borderRadius: BorderRadius.circular(4),
                        ),
                        child: Row(
                          children: [
                            const Icon(Icons.currency_exchange, size: 16, color: Colors.green),
                            const SizedBox(width: 6),
                            Expanded(
                              child: Text(
                                l10n.refundCashToCustomer(formatPaisa(refundDuePaisa)),
                                style: const TextStyle(
                                  color: Colors.green,
                                  fontWeight: FontWeight.bold,
                                  fontSize: 12,
                                ),
                              ),
                            ),
                          ],
                        ),
                      ),
                    ],
                    if (saveError != null) ...[
                      const SizedBox(height: 8),
                      Text(
                        saveError!,
                        style: const TextStyle(color: Colors.red, fontSize: 12),
                      ),
                    ],
                  ],
                ),
              ),
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.of(ctx).pop(),
                child: Text(l10n.cancel),
              ),
              FilledButton(
                // AUD-C1-030 / AUD-C2-020: belt-and-braces invariant — a save
                // that would record more cash than was collected is rejected.
                // AUD-C2-021: on save the edited cart is re-priced by the
                // server (POST /pos/quote) so the recorded payment matches the
                // CURRENT price+tax checkout will require.
                // AUD-C3-020: the disable gate reads the discount/tax aware
                // estimate (or the quote already obtained), not the gross
                // queue-time sum.
                onPressed: editableItems.isEmpty ||
                        displayTotalPaisa > collectedPaisa ||
                        saving
                    ? null
                    : () async {
                        final messenger = ScaffoldMessenger.of(context);
                        int paidPaisa = quotedTotalPaisa ?? estimatedTotalPaisa;
                        setSubState(() {
                          saving = true;
                          saveError = null;
                        });
                        if (quotedTotalPaisa == null) {
                          try {
                            final quote = await api.quoteCart(
                              items: editableItems
                                  .map((i) => {
                                        'variantId': i['variantId'],
                                        'qty': i['qty'],
                                      })
                                  .toList(),
                              discount: sale.discount,
                            );
                            paidPaisa = quote.totalPaisa;
                            if (!ctx.mounted) return;
                            // AUD-C3-020: recompute New Total / refund from the
                            // authoritative quote before the guard or pop so
                            // the instruction matches the recorded payment.
                            setSubState(() => quotedTotalPaisa = paidPaisa);
                          } on ApiException catch (e) {
                            // The server priced the cart and rejected it (e.g.
                            // an archived variant): surface the reason instead
                            // of saving a total the replay will bounce on.
                            if (!ctx.mounted) return;
                            setSubState(() {
                              saving = false;
                              saveError = e.message;
                            });
                            return;
                          } catch (_) {
                            // AUD-C2-021 risk: offline — the quote could not
                            // be reached, so fall back to the discount/tax
                            // aware estimate. If a price/tax changed since
                            // queueing, the replayed total may differ from
                            // this one (INVALID_PAYMENT 400 or a change-due
                            // drift); with no network nothing better is
                            // possible.
                            paidPaisa = estimatedTotalPaisa;
                          }
                        }

                        // AUD-C2-021 / AUD-C3-021: a quoted total above the
                        // cash collected is not a dead end — the cashier can
                        // confirm the customer paid the difference, and the
                        // payment is then recorded at the quoted total.
                        if (paidPaisa > collectedPaisa) {
                          if (!ctx.mounted) return;
                          setSubState(() => saving = false);
                          final confirmed = await showDialog<bool>(
                            context: ctx,
                            builder: (confirmCtx) => AlertDialog(
                              title: Text(l10n.confirm),
                              content: Text(l10n.collectAdditionalCash),
                              actions: [
                                TextButton(
                                  onPressed: () =>
                                      Navigator.of(confirmCtx).pop(false),
                                  child: Text(l10n.cancel),
                                ),
                                FilledButton(
                                  onPressed: () =>
                                      Navigator.of(confirmCtx).pop(true),
                                  child: Text(l10n.customerPaidDifference),
                                ),
                              ],
                            ),
                          );
                          if (confirmed != true) {
                            if (!ctx.mounted) return;
                            setSubState(() {
                              // Drop the cached quote so the estimate (and a
                              // re-enabled Save) is shown again; the staff may
                              // still remove items to fit the cash on hand.
                              quotedTotalPaisa = null;
                              saving = false;
                              saveError = l10n.collectAdditionalCash;
                            });
                            return;
                          }
                          if (!ctx.mounted) return;
                          setSubState(() {
                            saving = true;
                            saveError = null;
                          });
                        }

                        // Record the payment against the quoted (server) total.
                        final newPayments = <Map<String, dynamic>>[
                          {
                            'method': 'cash',
                            'amountPaisa': paidPaisa,
                          }
                        ];
                        await pendingSales.updateSaleItems(
                          sale.id,
                          items: editableItems,
                          payments: newPayments,
                          netPaidPaisa: paidPaisa,
                        );
                        if (!ctx.mounted) return;
                        Navigator.of(ctx).pop();
                        await pendingSales.syncNow();
                        messenger.showSnackBar(
                          SnackBar(
                            content: Text(l10n.itemsModified),
                            backgroundColor: Colors.teal,
                          ),
                        );
                      },
                child: Text(l10n.saveAndResync),
              ),
            ],
          );
        },
      ),
    );
  }

  Future<void> _showAuditedDiscardDialog(PendingSale sale) async {
    final l10n = AppLocalizations.of(context)!;
    String selectedReason = 'Customer abandoned / goods returned to shelf';
    final customReasonCtrl = TextEditingController();

    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (context, setSubState) {
          return AlertDialog(
            title: Row(
              children: [
                Icon(Icons.warning, color: Colors.red.shade700),
                const SizedBox(width: 8),
                Text(l10n.auditedDiscard),
              ],
            ),
            content: SingleChildScrollView(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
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
                        Text(
                          l10n.cashRecorded(formatPaisa(sale.netPaidOrTendered)),
                          style: TextStyle(
                            fontWeight: FontWeight.bold,
                            color: Colors.red.shade900,
                          ),
                        ),
                        const SizedBox(height: 4),
                        Text(
                          l10n.discardWarning,
                          style: const TextStyle(fontSize: 12),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 12),
                  DropdownButtonFormField<String>(
                    initialValue: selectedReason,
                    decoration: InputDecoration(
                      labelText: l10n.auditReason,
                      border: const OutlineInputBorder(),
                    ),
                    items: [
                      DropdownMenuItem(
                        value: 'Customer abandoned / goods returned to shelf',
                        child: Text(l10n.discardReasonCancelled),
                      ),
                      DropdownMenuItem(
                        value: 'Duplicate offline entry',
                        child: Text(l10n.discardReasonDuplicate),
                      ),
                      DropdownMenuItem(
                        value: 'Training or test transaction',
                        child: Text(l10n.discardReasonTraining),
                      ),
                      DropdownMenuItem(
                        value: 'Manager authorized write-off',
                        child: Text(l10n.discardReasonManager),
                      ),
                    ],
                    onChanged: (v) {
                      if (v != null) setSubState(() => selectedReason = v);
                    },
                  ),
                  const SizedBox(height: 10),
                  const SizedBox(height: 8),
                  TextField(
                    controller: customReasonCtrl,
                    decoration: InputDecoration(
                      labelText: l10n.additionalNotes,
                      border: const OutlineInputBorder(),
                    ),
                  ),
                ],
              ),
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.of(ctx).pop(false),
                child: Text(l10n.cancel),
              ),
              FilledButton(
                style: FilledButton.styleFrom(backgroundColor: Colors.red.shade800),
                onPressed: () => Navigator.of(ctx).pop(true),
                child: Text(l10n.confirmDiscard),
              ),
            ],
          );
        },
      ),
    );

    if (confirmed == true) {
      final reason = customReasonCtrl.text.trim().isNotEmpty
          ? '$selectedReason: ${customReasonCtrl.text.trim()}'
          : selectedReason;
      await pendingSales.discardSaleWithAudit(sale.id, reason: reason);
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(l10n.saleDiscarded(reason)),
          backgroundColor: Colors.grey.shade800,
        ),
      );
    }
    customReasonCtrl.dispose();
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
                    // Action 1: Reconcile Stock & Sync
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
                    const SizedBox(height: 6),
                    Row(
                      children: [
                        Expanded(
                          child: OutlinedButton.icon(
                            style: OutlinedButton.styleFrom(
                              // mob-22: 48dp minimum touch target.
                              minimumSize: const Size(0, 48),
                            ),
                            icon: const Icon(Icons.edit, size: 14),
                            label: Text(l10n.modifyItems, style: const TextStyle(fontSize: 12)),
                            onPressed: _busy ? null : () => _showModifyItemsDialog(sale),
                          ),
                        ),
                        const SizedBox(width: 8),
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
                            onPressed: _busy ? null : () => _showAuditedDiscardDialog(sale),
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
                          subtitle: Text(l10n.queuedAt(formatPktDateTime(s.createdAt))),
                          trailing: IconButton(
                            icon: const Icon(Icons.refresh),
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
