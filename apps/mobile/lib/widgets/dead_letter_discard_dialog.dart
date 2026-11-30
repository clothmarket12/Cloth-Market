import 'package:flutter/material.dart';

import '../api.dart';
import '../l10n/app_localizations.dart';
import '../offline_queue.dart';

/// AUD-C4-030: extracted verbatim from dead_letter_dialog.dart (the
/// Audited Discard workflow) so the dead-letter dialog stays within the
/// ARCH-008 line budget. Behaviour is unchanged.
Future<void> showDeadLetterDiscardDialog(
    BuildContext context, PendingSale sale) async {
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
    final discarded =
        await pendingSales.discardSaleWithAudit(sale.id, reason: reason);
    if (!context.mounted) return;
    if (!discarded) {
      // AUD-C4-021: the sale already left the queue (a sync committed it).
      // Do not report a discard that never happened; the dead-letter dialog
      // stays open so the cashier can review the sale on the server.
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(l10n.saleAlreadySyncedError),
          backgroundColor: Colors.red,
        ),
      );
      customReasonCtrl.dispose();
      return;
    }
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(l10n.saleDiscarded(reason)),
        backgroundColor: Colors.grey.shade800,
      ),
    );
  }
  customReasonCtrl.dispose();
}
