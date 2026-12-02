import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:path_provider/path_provider.dart';
import 'package:share_plus/share_plus.dart';

import '../api.dart';
import '../l10n/app_localizations.dart';
import 'manager_pin_dialog.dart';

/// mob-25: mobile POS invoice receipt + void, matching the web PosScreen
/// voidInvoice/printInvoice flow:
///  - receipt: authenticated GET /invoices/:id/pdf?format=a4 -> temp file ->
///    native share sheet (PDF viewers, nearby printers, WhatsApp, ...);
///  - void:    manager PIN elevation -> POST /invoices/:id/void with a stable
///    per-submission idempotency key (the server's 'void:' namespace replays
///    the stored void instead of double-reversing on retry).

/// Downloads the invoice PDF with auth headers and opens the native share
/// sheet. Returns false (and shows a snackbar) when the download fails, no
/// app can handle the PDF, or the widget was disposed mid-flight.
Future<bool> shareInvoicePdf(BuildContext context, String invoiceId) async {
  final Uint8List bytes;
  try {
    bytes = await api.getBytes(
      '/invoices/${Uri.encodeComponent(invoiceId.trim())}/pdf?format=a4',
    );
  } catch (e) {
    if (context.mounted) _showReceiptError(context, e);
    return false;
  }
  try {
    final dir = await getTemporaryDirectory();
    final safe = invoiceId.trim().replaceAll(RegExp(r'[^\w.-]'), '_');
    final file = File('${dir.path}/invoice-${safe.isEmpty ? 'receipt' : safe}.pdf');
    await file.writeAsBytes(bytes, flush: true);
    // SYS4-MOB-006: the temp PDF is handed to the share sheet and then
    // deleted in the finally below, so the app temp directory does not
    // accumulate one PDF per shared/printed receipt for the life of the
    // install.
    try {
      if (!context.mounted) return false;
      // iPad requires a popover anchor for the share sheet.
      final box = context.findRenderObject() as RenderBox?;
      final origin =
          box == null ? null : box.localToGlobal(Offset.zero) & box.size;
      final result = await SharePlus.instance.share(
        ShareParams(
          files: [XFile(file.path, mimeType: 'application/pdf')],
          subject: 'Invoice ${invoiceId.trim()}',
          sharePositionOrigin: origin,
        ),
      );
      if (result.status == ShareResultStatus.unavailable) {
        if (context.mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(
                content: Text(
                    AppLocalizations.of(context)!.receiptShareUnavailable)),
          );
        }
        return false;
      }
      return true;
    } catch (e) {
      if (context.mounted) _showReceiptError(context, e);
      return false;
    } finally {
      // SYS4-MOB-006: best-effort cleanup; the share sheet holds its own copy
      // once handed off, so the file is safe to delete.
      try {
        await file.delete();
      } catch (_) {
        // Ignore: temp files are OS-clearable.
      }
    }
  } catch (e) {
    if (context.mounted) _showReceiptError(context, e);
    return false;
  }
}

void _showReceiptError(BuildContext context, Object e) {
  ScaffoldMessenger.of(context).showSnackBar(
    SnackBar(
      content: Text(AppLocalizations.of(context)!
          .receiptError(e is ApiException ? e.message : e.toString())),
      backgroundColor: Colors.red.shade800,
    ),
  );
}

/// Opens the void-invoice dialog (optionally prefilled with the invoice
/// number of the sale just completed) and shows a success snackbar when the
/// invoice was voided.
Future<bool> showVoidInvoiceDialog(
  BuildContext context, {
  String? initialInvoiceNumber,
}) async {
  final done = await showDialog<bool>(
    context: context,
    barrierDismissible: false,
    builder: (_) =>
        InvoiceVoidDialog(initialInvoiceNumber: initialInvoiceNumber),
  );
  if (done == true && context.mounted) {
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(AppLocalizations.of(context)!.invoiceVoided),
        backgroundColor: Colors.green,
      ),
    );
  }
  return done ?? false;
}

/// Manager-PIN-elevated invoice void dialog. The idempotency key is created
/// once per dialog instance, so a retry after a stale elevation token re-uses
/// the same key and the server replays the stored void result (APIDB-003).
class InvoiceVoidDialog extends StatefulWidget {
  const InvoiceVoidDialog({super.key, this.initialInvoiceNumber});

  final String? initialInvoiceNumber;

  @override
  State<InvoiceVoidDialog> createState() => _InvoiceVoidDialogState();
}

class _InvoiceVoidDialogState extends State<InvoiceVoidDialog> {
  late final TextEditingController _invoiceCtrl =
      TextEditingController(text: widget.initialInvoiceNumber ?? '');
  final TextEditingController _reasonCtrl = TextEditingController();
  // Stable across retries of THIS submission (PIN re-prompts included).
  late final String _idempotencyKey = uuidV4();
  bool _submitting = false;
  String? _error;

  @override
  void dispose() {
    _invoiceCtrl.dispose();
    _reasonCtrl.dispose();
    super.dispose();
  }

  /// Prompts for manager PIN elevation; the context use is synchronous at
  /// method entry (no cross-async-gap use inside this method).
  Future<String?> _elevate(String invoice) {
    final l10n = AppLocalizations.of(context)!;
    return promptManagerPinElevation(
      context,
      title: l10n.managerAuthorization,
      reason: l10n.voidInvoiceElevationReason(invoice),
    );
  }

  Future<void> _submit() async {
    final invoice = _invoiceCtrl.text.trim();
    final reason = _reasonCtrl.text.trim();
    final l10n = AppLocalizations.of(context)!;
    if (invoice.isEmpty) {
      setState(() => _error = l10n.voidInvoiceNumberRequired);
      return;
    }
    setState(() {
      _submitting = true;
      _error = null;
    });
    try {
      String? token;
      for (var attempt = 0; attempt < 2; attempt++) {
        if (token == null) {
          token = await _elevate(invoice);
          if (token == null) {
            if (mounted) setState(() => _submitting = false);
            return;
          }
        }
        try {
          await api.voidInvoice(
            invoiceId: invoice,
            reason: reason.isEmpty ? l10n.voidInvoiceReasonDefault : reason,
            elevationToken: token,
            idempotencyKey: _idempotencyKey,
          );
          break;
        } on ApiException catch (e) {
          if (e.code == 'PIN_REQUIRED' && attempt < 1) {
            // Elevation token consumed/expired — re-prompt once with the
            // SAME idempotency key (server replays, never double-voids).
            token = null;
            continue;
          }
          rethrow;
        }
      }
      if (!mounted) return;
      Navigator.of(context).pop(true);
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _submitting = false;
        _error = e is ApiException ? e.message : e.toString();
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;
    return AlertDialog(
      title: Row(
        children: [
          const Icon(Icons.block, color: Colors.red),
          const SizedBox(width: 8),
          Expanded(child: Text(l10n.voidInvoiceDialogTitle)),
        ],
      ),
      content: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(l10n.voidInvoiceDescription,
                style: const TextStyle(fontSize: 12.5)),
            const SizedBox(height: 12),
            TextField(
              controller: _invoiceCtrl,
              textDirection: TextDirection.ltr,
              decoration: InputDecoration(
                labelText: l10n.invoiceNumberOrId,
                hintText: l10n.invoiceHint,
                border: const OutlineInputBorder(),
              ),
            ),
            const SizedBox(height: 10),
            TextField(
              controller: _reasonCtrl,
              textDirection: TextDirection.ltr,
              decoration: InputDecoration(
                labelText: l10n.reasonLabel,
                hintText: l10n.voidInvoiceReasonDefault,
                border: const OutlineInputBorder(),
              ),
            ),
            if (_error != null) ...[
              const SizedBox(height: 8),
              Text(_error!,
                  style: const TextStyle(color: Colors.red, fontSize: 12)),
            ],
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed:
              _submitting ? null : () => Navigator.of(context).pop(false),
          child: Text(l10n.cancel),
        ),
        FilledButton(
          style: FilledButton.styleFrom(backgroundColor: Colors.red.shade700),
          onPressed: _submitting ? null : _submit,
          child: _submitting
              ? const SizedBox(
                  width: 16,
                  height: 16,
                  child: CircularProgressIndicator(
                      strokeWidth: 2, color: Colors.white),
                )
              : Text(l10n.voidInvoiceAction),
        ),
      ],
    );
  }
}
