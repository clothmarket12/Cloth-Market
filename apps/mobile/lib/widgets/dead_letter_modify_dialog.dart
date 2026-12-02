import 'package:flutter/material.dart';

import '../api.dart';
import '../l10n/app_localizations.dart';
import '../models.dart';
import '../offline_queue.dart';
import '../phone.dart';

/// AUD-C4-030: extracted verbatim from dead_letter_dialog.dart (the
/// Modify Items workflow) so the dead-letter dialog stays within the
/// ARCH-008 line budget. Behaviour is unchanged.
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

Future<void> showDeadLetterModifyItemsDialog(
    BuildContext context, PendingSale sale) async {
  final l10n = AppLocalizations.of(context)!;
  final editableItems = sale.items
      .map((i) => Map<String, dynamic>.from(i))
      .toList();
  // SYS4-MOB-001: let the cashier correct (or clear) a stranded customer
  // phone that the API would reject at replay time, instead of discarding the
  // sale and losing the order/invoice record. Plain string state (no
  // TextEditingController): a controller disposed when showDialog returns
  // crashes the route's closing animation, which still references it.
  String customerPhone = sale.customerPhone ?? '';
  // AUD-C2-021: save-time state lives outside the builder so it survives
  // the setSubState rebuilds (a rejected quote must keep the dialog open).
  String? saveError;
  bool saving = false;
  // AUD-C3-020: the last successful server quote for the CURRENT edited
  // cart. Once set, the banner / New Total / cap read the quote total (the
  // exact amount checkout will require) instead of the queue-time estimate.
  // Invalidated on every edit. Lets the guard path show the true refund.
  int? quotedTotalPaisa;
  // AUD-C4-020: monotonic cart revision, bumped on every item edit. A quote
  // response is only applied when the revision it was requested at still
  // matches, so a response that prices a cart the cashier has since edited is
  // discarded and re-quoted instead of recording a mismatched payment.
  int cartRevision = 0;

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
                            // SYS-UX-009: localized label for screen readers.
                            tooltip: l10n.decreaseQuantity,
                            // AUD-C4-020: editing is frozen while the save's
                            // quote is in flight, so the response can never
                            // price a different cart than the one being saved.
                            onPressed: saving
                                ? null
                                : () {
                                    final current = ((item['qty'] ?? 1) as num).toInt();
                                    setSubState(() {
                                      if (current > 1) {
                                        item['qty'] = current - 1;
                                      } else {
                                        editableItems.removeAt(idx);
                                      }
                                      cartRevision += 1;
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
                            // SYS-UX-009: localized label for screen readers.
                            tooltip: l10n.increaseQuantity,
                            // Disabled once another unit would push the
                            // recorded total above the cash already paid, and
                            // while the save quote is in flight (AUD-C4-020).
                            onPressed: canIncrement && !saving
                                ? () {
                                    final current =
                                        ((item['qty'] ?? 1) as num).toInt();
                                    setSubState(() {
                                      item['qty'] = current + 1;
                                      cartRevision += 1;
                                      quotedTotalPaisa = null;
                                      saveError = null;
                                    });
                                  }
                                : null,
                          ),
                          IconButton(
                            icon: const Icon(Icons.delete_outline, size: 20, color: Colors.red),
                            // SYS-UX-009: localized label for screen readers.
                            tooltip: l10n.removeItem,
                            // AUD-C4-020: frozen while the save quote is in
                            // flight (see the remove button).
                            onPressed: saving
                                ? null
                                : () {
                                    setSubState(() {
                                      editableItems.removeAt(idx);
                                      cartRevision += 1;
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
                  // SYS4-MOB-001: editable customer phone so a phone the API
                  // would reject at replay can be fixed/cleared here instead
                  // of discarding the sale.
                  TextFormField(
                    key: const ValueKey('modify-phone-field'),
                    initialValue: customerPhone,
                    textDirection: TextDirection.ltr,
                    decoration: InputDecoration(
                      labelText: l10n.customerPhoneOptional,
                      hintText: '03001234567',
                      border: const OutlineInputBorder(),
                      errorText: !isValidCustomerPhone(customerPhone)
                          ? l10n.invalidCustomerPhone
                          : null,
                    ),
                    onChanged: (v) {
                      customerPhone = v;
                      setSubState(() {});
                    },
                  ),
                  const SizedBox(height: 8),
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
                      saving ||
                      !isValidCustomerPhone(customerPhone)
                  ? null
                  : () async {
                      final messenger = ScaffoldMessenger.of(context);
                      int paidPaisa = quotedTotalPaisa ?? estimatedTotalPaisa;
                      setSubState(() {
                        saving = true;
                        saveError = null;
                      });
                      if (quotedTotalPaisa == null) {
                        // AUD-C4-020: quote the cart snapshot the revision
                        // belongs to. If the cart is edited while the request
                        // is in flight the response prices a cart that no
                        // longer exists — discard it and re-quote the current
                        // cart instead of recording a mismatched payment.
                        var revision = cartRevision;
                        var quoteResolved = false;
                        for (var attempt = 0; attempt < 3; attempt++) {
                          final quotedItems = editableItems
                              .map((i) => {
                                    'variantId': i['variantId'],
                                    'qty': i['qty'],
                                  })
                              .toList();
                          try {
                            final quote = await api.quoteCart(
                              items: quotedItems,
                              discount: sale.discount,
                            );
                            if (!ctx.mounted) return;
                            if (cartRevision != revision) {
                              revision = cartRevision;
                              continue; // stale response: discard & re-quote
                            }
                            paidPaisa = quote.totalPaisa;
                            // AUD-C3-020: recompute New Total / refund from
                            // the authoritative quote before the guard or pop
                            // so the instruction matches the recorded payment.
                            setSubState(() => quotedTotalPaisa = paidPaisa);
                            quoteResolved = true;
                            break;
                          } on ApiException catch (e) {
                            // The server priced the cart and rejected it
                            // (e.g. an archived variant): surface the reason
                            // instead of saving a total the replay will bounce
                            // on.
                            if (!ctx.mounted) return;
                            setSubState(() {
                              saving = false;
                              saveError = e.message;
                            });
                            return;
                          } catch (_) {
                            // AUD-C2-021 risk: offline — the quote could not
                            // be reached, so fall back to the discount/tax
                            // aware estimate of the CURRENT cart (never the
                            // tap-time snapshot). If a price/tax changed since
                            // queueing, the replayed total may differ from
                            // this one (INVALID_PAYMENT 400 or a change-due
                            // drift); with no network nothing better is
                            // possible.
                            paidPaisa =
                                _estimateTotalPaisa(editableItems, sale.discount);
                            quoteResolved = true;
                            break;
                          }
                        }
                        if (!quoteResolved) {
                          // The cart kept changing under every attempt; do not
                          // record a payment against any one of them.
                          if (!ctx.mounted) return;
                          setSubState(() {
                            saving = false;
                            quotedTotalPaisa = null;
                          });
                          return;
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
                      final updated = await pendingSales.updateSaleItems(
                        sale.id,
                        items: editableItems,
                        payments: newPayments,
                        netPaidPaisa: paidPaisa,
                        customerPhone: customerPhone.trim(),
                      );
                      if (!ctx.mounted) return;
                      if (!updated) {
                        // AUD-C4-021: the sale left the queue while this
                        // dialog was open (a sync committed it). Never claim
                        // success: keep the dialog open and tell the cashier
                        // to review the sale on the server before refunding.
                        setSubState(() {
                          saving = false;
                          saveError = l10n.saleAlreadySyncedError;
                        });
                        return;
                      }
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
