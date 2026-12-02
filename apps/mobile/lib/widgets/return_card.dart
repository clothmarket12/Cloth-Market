// SYS3 budget split: the return-request card (info + pending-action buttons)
// extracted from returns_screen.dart so the screen stays under its line
// budget. Pure presentation — the screen passes the resolved labels and the
// action callback.
import 'package:flutter/material.dart';

import '../l10n/app_localizations.dart';
import '../api.dart' show formatPktDateTime;
import '../models.dart';

class ReturnCard extends StatelessWidget {
  const ReturnCard({
    super.key,
    required this.request,
    required this.statusLabel,
    required this.resolutionText,
    required this.isPending,
    required this.isProcessing,
    required this.onResolve,
    required this.onReject,
  });

  final ReturnRequest request;
  final String statusLabel;
  final String resolutionText;
  final bool isPending;
  final bool isProcessing;
  final void Function(String action) onResolve;
  final VoidCallback onReject;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;
    final r = request;
    final isApproved = r.status.toLowerCase() == 'approved';
    final isRejected = r.status.toLowerCase() == 'rejected';

    Color badgeColor = Colors.grey;
    if (isPending) badgeColor = const Color(0xFFC47F17);
    if (isApproved) badgeColor = Colors.green;
    if (isRejected) badgeColor = Colors.red;

    return Card(
      elevation: 2,
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        r.itemName.isNotEmpty ? r.itemName : l10n.returnRequestFallback,
                        style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 15),
                      ),
                      if (r.sku.isNotEmpty)
                        Text(
                          l10n.skuLine(r.sku),
                          style: TextStyle(color: Colors.grey.shade700, fontSize: 13),
                        ),
                    ],
                  ),
                ),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                  decoration: BoxDecoration(
                    color: badgeColor.withValues(alpha: 0.15),
                    borderRadius: BorderRadius.circular(12),
                    border: Border.all(color: badgeColor),
                  ),
                  child: Text(
                    statusLabel,
                    style: TextStyle(
                      color: badgeColor,
                      fontWeight: FontWeight.bold,
                      fontSize: 11,
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 8),
            Text(
              l10n.orderCustomerLine(r.orderNumber, r.customerPhone),
              style: TextStyle(color: Colors.grey.shade700, fontSize: 13),
            ),
            const SizedBox(height: 4),
            Row(
              children: [
                Text(
                  l10n.qtyLine(r.requestedQty),
                  style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 13),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    l10n.reasonLine(r.reason),
                    style: TextStyle(color: Colors.grey.shade800, fontSize: 13),
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
              ],
            ),
            if (r.resolution != null && r.resolution!.isNotEmpty) ...[
              const SizedBox(height: 4),
              Text(
                resolutionText,
                style: const TextStyle(color: Colors.teal, fontWeight: FontWeight.bold, fontSize: 12),
              ),
            ],
            if (r.createdAt.isNotEmpty) ...[
              const SizedBox(height: 4),
              Text(
                l10n.createdLine(formatPktDateTime(r.createdAt)),
                style: TextStyle(color: Colors.grey.shade500, fontSize: 11),
              ),
            ],
            if (isPending) ...[
              const Divider(height: 20),
              SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                child: Row(
                  children: [
                    FilledButton.tonal(
                      onPressed: isProcessing ? null : () => onResolve('refund'),
                      child: Text(l10n.refund),
                    ),
                    const SizedBox(width: 6),
                    FilledButton.tonal(
                      onPressed: isProcessing ? null : () => onResolve('restock'),
                      child: Text(l10n.restockAndRefund),
                    ),
                    const SizedBox(width: 6),
                    FilledButton.tonal(
                      onPressed: isProcessing ? null : () => onResolve('replace'),
                      child: Text(l10n.replace),
                    ),
                    const SizedBox(width: 6),
                    OutlinedButton(
                      style: OutlinedButton.styleFrom(
                        foregroundColor: Colors.red.shade700,
                        side: BorderSide(color: Colors.red.shade400),
                      ),
                      onPressed: isProcessing ? null : onReject,
                      child: Text(l10n.reject),
                    ),
                  ],
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}
