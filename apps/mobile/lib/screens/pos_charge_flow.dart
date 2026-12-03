// SYS-DEP budget split: the offline-charge flow of the POS screen (PIN
// prompt, offline enqueue, sale-complete dialog, sign-out guard, offline
// queue entry point, uuid) extracted from pos_screen.dart into this mixin so
// the screen file stays inside its 800-line file-budget. The State provides
// the small set of hooks below; every behavior is byte-identical to the
// pre-split implementation (covered by pos_screen/offline_queue tests).
import 'dart:math';

import 'package:flutter/material.dart';

import '../api.dart';
import '../l10n/app_localizations.dart';
import '../models.dart';
import '../offline_queue.dart';
import '../widgets/dead_letter_dialog.dart' show DeadLetterResolutionDialog;
import 'login_page.dart';
import '../widgets/invoice_actions.dart' show shareInvoicePdf, showVoidInvoiceDialog;

class PosPinEntry {
  final String phone;
  final String code;
  const PosPinEntry(this.phone, this.code);
}

mixin PosChargeFlowMixin<T extends StatefulWidget> on State<T> {
  // ---- hooks implemented by _PosScreenState ----
  List<CartLine> get chargeCart;
  String get chargeCustomerPhone;
  String get chargeDiscountType;
  double get chargeDiscountValue;
  /// SYS4-MOB-003: the exact integer amount-discount paisa for the offline
  /// queue (comma-aware). Percent discounts keep deriving from
  /// [chargeDiscountValue]; the amount path uses this exact integer instead of
  /// `chargeDiscountValue * 100`, which double-parses and drops commas.
  int get chargeDiscountAmountPaisa;
  int get chargeNetTotal;
  String? get chargeIdempotencyKey;
  set chargeIdempotencyKey(String? value);
  void chargeSetState(VoidCallback fn);
  /// Clears cart/received/customer/discount/idempotency-key/error state.
  void clearChargeState();

  String newChargeUuid() {
    final r = Random();
    final bytes = List<int>.generate(16, (_) => r.nextInt(256));
    bytes[6] = (bytes[6] & 0x0F) | 0x40;
    bytes[8] = (bytes[8] & 0x3F) | 0x80;
    final hex = bytes.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
    return '${hex.substring(0, 8)}-${hex.substring(8, 12)}-${hex.substring(12, 16)}-${hex.substring(16, 20)}-${hex.substring(20)}';
  }

  /// SYS-MOB-005: best-effort release of the server-side cart when the charge
  /// is abandoned and the sale is queued for direct-checkout replay (which
  /// builds its own virtual cart). The API exposes no DELETE-cart endpoint, so
  /// the cart is moved to 'held' — no longer an 'open' row the pruner would
  /// otherwise have to wait out. Failures are ignored: the replay path never
  /// reads this cart again.
  Future<void> abandonServerCart(String? cartId) async {
    if (cartId == null) return;
    try {
      await api.post('/pos/carts/$cartId/hold', {});
    } catch (_) {
      // Best effort only.
    }
  }

  /// mob-04: persist the pending cart as an offline sale (shared by the 5xx
  /// and network-failure branches of _charge), then reset the cart and tell
  /// the cashier the sale is queued.
  Future<void> enqueueOfflineSale(
    String idem,
    List<Map<String, dynamic>> payments,
    String? verifiedElevationToken,
  ) async {
    // mob-10: record the NET applied amount (the sale total) before the cart
    // is cleared — change = tendered - net was already handed back.
    final netPaidPaisa = chargeNetTotal;
    await pendingSales.enqueue(
      id: idem,
      netPaidPaisa: netPaidPaisa,
      items: chargeCart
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
      // SYS4-MOB-003: gate on the EXACT integer amount-discount paisa, not
      // the double chargeDiscountValue, so a comma-formatted amount discount
      // ('1,500') commits the same integer the display and online charge use.
      discount: buildOfflineDiscount(
        chargeDiscountType,
        chargeDiscountValue,
        chargeDiscountAmountPaisa,
      ),
      customerPhone: chargeCustomerPhone.isEmpty ? null : chargeCustomerPhone,
      elevationToken: verifiedElevationToken,
    );
    clearChargeState();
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
  void showSaleComplete(Map<String, dynamic> co) {
    final order = co['order'] as Map<String, dynamic>;
    final invoice = co['invoice'] as Map<String, dynamic>;
    final change = (co['change_due_paisa'] as num?)?.toInt() ?? 0;
    // Compute the client net and the fallback total BEFORE the cart is cleared.
    final clientNet = chargeNetTotal;
    final totalPaid = (order['totalPaisa'] as num?)?.toInt() ?? clientNet;
    // SYS2-MOB-002: the server re-prices at checkout from CURRENT tax/variant
    // data. If an admin edited rates mid-session, the committed total silently
    // differs from what the cashier collected (the delta is booked as change).
    // Mirror the offline _reconcileCommittedTotal with a visible warning.
    final committed = committedCheckoutTotal(co) ?? totalPaid;
    final totalMismatch = committed != clientNet;
    if (!mounted) return;
    clearChargeState();
    final l10n = AppLocalizations.of(context)!;
    final invoiceNumber = invoice['number'].toString();
    showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(l10n.saleComplete),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              l10n.saleCompleteBody(
                order['number'].toString(),
                invoiceNumber,
                formatPaisa(totalPaid),
                formatPaisa(change),
              ),
            ),
            if (totalMismatch) ...[
              const SizedBox(height: 12),
              Text(
                l10n.saleTotalMismatch(
                    formatPaisa(committed), formatPaisa(clientNet)),
                style: TextStyle(color: Theme.of(ctx).colorScheme.error),
              ),
            ],
          ],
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
  Future<PosPinEntry?> promptPin() async {
    // SYS5-MOB-006: default to the signed-in user's own phone (empty when
    // unknown) — never the fixed dev placeholder.
    final phone = TextEditingController(text: api.userPhone ?? '');
    final code = TextEditingController();
    final l10n = AppLocalizations.of(context)!;
    final result = await showDialog<PosPinEntry>(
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
                Navigator.of(ctx).pop(PosPinEntry(phone.text.trim(), code.text.trim())),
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

  /// SYS-MOB-006: queued sales are stamped with the tenant active at enqueue
  /// time and every read/sync surface filters to the CURRENT tenant, so
  /// signing into another shop strands them (cash collected, never committed).
  /// Warn (and require confirmation) before the switch completes.
  Future<void> signOutWithPendingGuard() async {
    final l10n = AppLocalizations.of(context)!;
    final unsynced = pendingSales.items
        .where((s) => s.status == 'pending' || s.status == 'failed')
        .length;
    if (unsynced > 0) {
      final confirmed = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text(l10n.pendingSalesLogoutTitle),
          content: Text(l10n.pendingSalesLogoutBody(unsynced)),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(ctx).pop(false),
              child: Text(l10n.cancel),
            ),
            FilledButton(
              onPressed: () => Navigator.of(ctx).pop(true),
              child: Text(l10n.signOutAnyway),
            ),
          ],
        ),
      );
      if (confirmed != true) return;
    }
    await api.logout();
    if (!mounted) return;
    // SYS5-MOB-003: sign-out lands on the same simplified LoginPage the boot
    // and hard-401 paths use — never the debug-only DevLoginScreen. Pass the
    // pending count so the operator re-enters the SAME shop (SYS3-MOB-005).
    Navigator.of(context).pushReplacement(
      MaterialPageRoute<void>(
        builder: (_) => LoginPage(
          sessionExpired: false,
          pendingSalesCount: unsynced,
        ),
      ),
    );
  }

  void showOfflineQueueDialog() {
    showDialog<void>(
      context: context,
      builder: (ctx) => const DeadLetterResolutionDialog(),
    );
  }
}
