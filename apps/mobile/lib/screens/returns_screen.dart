import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../api.dart';
import '../l10n/app_localizations.dart';
import '../models.dart';
import '../widgets/manager_pin_dialog.dart';
import '../widgets/notif_bell.dart';

/// AUD-C2-022 / AUD-C3-023: persisted pending POS-return idempotency keys,
/// keyed by the submission identity. A lost response followed by
/// cancel-and-reopen reuses the same key so the server's 'return:' replay
/// confirms the committed return instead of double-restocking/double-refunding
/// a PARTIAL return.
///
/// AUD-C3-023: the identity now matches the fields the server hashes for the
/// replay (invoiceId, variantId, qty, reason, refundMethod — see
/// pos.service.ts returnItems). A later return with a different reason or
/// refund method therefore gets its OWN key instead of replaying an unrelated
/// committed credit note, and the staff-typed invoice is normalised so a
/// re-typed casing after a lost response still finds the pending key.
const String _posReturnKeyPrefix = 'posReturnIdemKey:';

String _normalizePosReturnInvoice(String invoice) =>
    invoice.trim().toUpperCase();

String _posReturnIdentity(String invoice, String variantId, int qty,
        String reason, String refundMethod) =>
    '${_normalizePosReturnInvoice(invoice)}|${variantId.trim()}|$qty|'
    '${reason.trim()}|$refundMethod';

Future<String?> _readPosReturnKey(String identity) async {
  try {
    final prefs = await SharedPreferences.getInstance();
    final stored = prefs.getString('$_posReturnKeyPrefix$identity');
    return (stored != null && stored.isNotEmpty) ? stored : null;
  } catch (_) {
    return null;
  }
}

Future<void> _storePosReturnKey(String identity, String key) async {
  try {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString('$_posReturnKeyPrefix$identity', key);
  } catch (_) {
    // Storage unavailable: the in-memory key still covers this dialog's
    // retries; a lost response across a restart cannot be replayed, which is
    // the pre-C2-022 behaviour.
  }
}

/// Returns the persisted key for [identity], creating one on first use.
Future<String> _getOrCreatePosReturnKey(String identity) async {
  final stored = await _readPosReturnKey(identity);
  if (stored != null) return stored;
  final key = uuidV4();
  await _storePosReturnKey(identity, key);
  return key;
}

/// Drops the persisted key once the return has committed (or the server gave
/// a definitive business rejection, which rolls the claim back).
Future<void> _clearPosReturnKey(String identity) async {
  try {
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove('$_posReturnKeyPrefix$identity');
  } catch (_) {
    // AUD-C3-023: storage failure here can only be corrected on the next
    // submission (the server answers IDEMPOTENCY_KEY_REUSED, which the dialog
    // recovers from with explicit staff confirmation).
  }
}

class ReturnsScreen extends StatefulWidget {
  const ReturnsScreen({
    super.key,
    this.refreshSignal,
    this.tabIndex = 3,
  });

  final ValueListenable<int>? refreshSignal;
  final int tabIndex;

  @override
  State<ReturnsScreen> createState() => _ReturnsScreenState();
}

class _ReturnsScreenState extends State<ReturnsScreen> {
  String _statusFilter = 'pending'; // 'pending' | 'approved' | 'rejected' | 'all'
  String _searchQuery = '';
  late Future<List<ReturnRequest>> _future = _load();
  bool _isProcessing = false;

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

  Future<List<ReturnRequest>> _load() async {
    return await api.getReturns(
      status: _statusFilter == 'all' ? null : _statusFilter,
    );
  }

  void _refresh() {
    setState(() {
      _future = _load();
    });
  }

  Future<void> _resolveReturn(
    ReturnRequest request,
    String action, { // 'refund' | 'restock' | 'replace' | 'reject'
    String? note,
  }) async {
    if (_isProcessing) return;
    setState(() => _isProcessing = true);

    String? elevationToken;
    try {
      for (int attempt = 0; attempt < 2; attempt++) {
        try {
          if (action == 'reject') {
            await api.rejectReturn(
              request.id,
              note: note,
              elevationToken: elevationToken,
            );
          } else {
            await api.approveReturn(
              request.id,
              restock: action == 'restock' || action == 'replace',
              resolution: action == 'replace' ? 'replace' : 'refund',
              elevationToken: elevationToken,
            );
          }
          break;
        } on ApiException catch (e) {
          if (e.code == 'PIN_REQUIRED' && attempt == 0) {
            if (!mounted) return;
            final l10n = AppLocalizations.of(context)!;
            final token = await promptManagerPinElevation(
              context,
              title: l10n.managerAuthorization,
              reason: l10n.returnsElevationReason,
            );
            if (token == null) {
              setState(() => _isProcessing = false);
              return;
            }
            elevationToken = token;
            continue;
          }
          rethrow;
        }
      }

      if (!mounted) return;
      final l10n = AppLocalizations.of(context)!;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            action == 'reject' ? l10n.returnRejected : l10n.returnApproved,
          ),
          backgroundColor: action == 'reject' ? Colors.orange.shade800 : Colors.green.shade800,
        ),
      );
      _refresh();
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(e is ApiException ? e.message : e.toString()),
          backgroundColor: Colors.red.shade800,
        ),
      );
    } finally {
      if (mounted) {
        setState(() => _isProcessing = false);
      }
    }
  }

  Future<void> _promptReject(ReturnRequest request) async {
    final note = await showDialog<String>(
      context: context,
      builder: (ctx) => _RejectDialog(request: request),
    );
    if (note != null) {
      await _resolveReturn(request, 'reject', note: note);
    }
  }

  Future<void> _showPosReturnDialog() async {
    final success = await showDialog<bool>(
      context: context,
      barrierDismissible: false,
      builder: (ctx) => const _PosReturnDialog(),
    );
    if (success == true) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(AppLocalizations.of(context)!.posReturnSuccess),
          backgroundColor: Colors.green,
        ),
      );
      _refresh();
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;
    return Scaffold(
      appBar: AppBar(
        title: Text(l10n.returnRequests),
        actions: [
          IconButton(
            icon: const Icon(Icons.add_shopping_cart),
            tooltip: l10n.posReturnTooltip,
            onPressed: _showPosReturnDialog,
          ),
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
          // Filter and search controls
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
            child: Column(
              children: [
                TextField(
                  decoration: InputDecoration(
                    hintText: l10n.returnsSearchHint,
                    prefixIcon: const Icon(Icons.search),
                    suffixIcon: _searchQuery.isNotEmpty
                        ? IconButton(
                            icon: const Icon(Icons.clear),
                            onPressed: () => setState(() => _searchQuery = ''),
                          )
                        : null,
                    border: OutlineInputBorder(borderRadius: BorderRadius.circular(8)),
                    contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                  ),
                  onChanged: (v) => setState(() => _searchQuery = v.trim().toLowerCase()),
                ),
                const SizedBox(height: 8),
                SingleChildScrollView(
                  scrollDirection: Axis.horizontal,
                  child: Row(
                    children: [
                      _buildFilterChip(l10n.statusPending, 'pending'),
                      const SizedBox(width: 8),
                      _buildFilterChip(l10n.statusApproved, 'approved'),
                      const SizedBox(width: 8),
                      _buildFilterChip(l10n.statusRejected, 'rejected'),
                      const SizedBox(width: 8),
                      _buildFilterChip(l10n.filterAll, 'all'),
                    ],
                  ),
                ),
              ],
            ),
          ),
          const Divider(height: 1),
          // Returns list
          Expanded(
            child: RefreshIndicator(
              onRefresh: () async => _refresh(),
              child: FutureBuilder<List<ReturnRequest>>(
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

                  final all = snapshot.data ?? [];
                  final filtered = all.where((r) {
                    if (_searchQuery.isEmpty) return true;
                    return r.orderNumber.toLowerCase().contains(_searchQuery) ||
                        r.sku.toLowerCase().contains(_searchQuery) ||
                        r.itemName.toLowerCase().contains(_searchQuery) ||
                        r.customerPhone.toLowerCase().contains(_searchQuery);
                  }).toList();

                  if (filtered.isEmpty) {
                    return Center(
                      child: Text(l10n.noReturnRequests),
                    );
                  }

                  return ListView.separated(
                    padding: const EdgeInsets.all(16),
                    itemCount: filtered.length,
                    separatorBuilder: (_, _) => const SizedBox(height: 12),
                    itemBuilder: (context, index) {
                      return _buildReturnCard(filtered[index]);
                    },
                  );
                },
              ),
            ),
          ),
        ],
      ),
      floatingActionButton: FloatingActionButton.extended(
        onPressed: _showPosReturnDialog,
        icon: const Icon(Icons.assignment_return),
        label: Text(l10n.posReturn),
      ),
    );
  }

  Widget _buildFilterChip(String label, String value) {
    final selected = _statusFilter == value;
    return ChoiceChip(
      label: Text(label),
      selected: selected,
      onSelected: (val) {
        if (val) {
          setState(() {
            _statusFilter = value;
            _future = _load();
          });
        }
      },
    );
  }

  /// mob-21: localize the return status token; unknown future tokens keep
  /// their raw value (same contract as the orders _statusLabel).
  String _statusLabel(String status) {
    final l10n = AppLocalizations.of(context)!;
    switch (status.toLowerCase()) {
      case 'pending':
        return l10n.statusPending;
      case 'approved':
        return l10n.statusApproved;
      case 'rejected':
        return l10n.statusRejected;
      default:
        return status;
    }
  }

  /// mob-21: localize the resolution token ('refund' / 'replace').
  String _resolutionLabel(String resolution) {
    final l10n = AppLocalizations.of(context)!;
    switch (resolution.toLowerCase()) {
      case 'refund':
        return l10n.resolutionRefund;
      case 'replace':
        return l10n.resolutionReplace;
      default:
        return resolution;
    }
  }

  Widget _buildReturnCard(ReturnRequest r) {
    final l10n = AppLocalizations.of(context)!;
    final isPending = r.status.toLowerCase() == 'pending';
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
                    _statusLabel(r.status),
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
                l10n.resolutionLine(_resolutionLabel(r.resolution!)),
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
                      onPressed: _isProcessing ? null : () => _resolveReturn(r, 'refund'),
                      child: Text(l10n.refund),
                    ),
                    const SizedBox(width: 6),
                    FilledButton.tonal(
                      onPressed: _isProcessing ? null : () => _resolveReturn(r, 'restock'),
                      child: Text(l10n.restockAndRefund),
                    ),
                    const SizedBox(width: 6),
                    FilledButton.tonal(
                      onPressed: _isProcessing ? null : () => _resolveReturn(r, 'replace'),
                      child: Text(l10n.replace),
                    ),
                    const SizedBox(width: 6),
                    OutlinedButton(
                      style: OutlinedButton.styleFrom(
                        foregroundColor: Colors.red.shade700,
                        side: BorderSide(color: Colors.red.shade400),
                      ),
                      onPressed: _isProcessing ? null : () => _promptReject(r),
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

class _RejectDialog extends StatefulWidget {
  const _RejectDialog({required this.request});
  final ReturnRequest request;

  @override
  State<_RejectDialog> createState() => _RejectDialogState();
}

class _RejectDialogState extends State<_RejectDialog> {
  final TextEditingController _noteCtrl = TextEditingController();

  @override
  void dispose() {
    _noteCtrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;
    return AlertDialog(
      title: Text(l10n.rejectReturnTitle),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(l10n.itemLine(widget.request.itemName, widget.request.sku)),
          const SizedBox(height: 12),
          TextField(
            controller: _noteCtrl,
            decoration: InputDecoration(
              labelText: l10n.rejectionNote,
              hintText: l10n.rejectionHint,
              border: const OutlineInputBorder(),
            ),
            maxLines: 2,
          ),
        ],
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(null),
          child: Text(l10n.cancel),
        ),
        FilledButton(
          style: FilledButton.styleFrom(backgroundColor: Colors.red.shade700),
          onPressed: () => Navigator.of(context).pop(_noteCtrl.text.trim()),
          child: Text(l10n.reject),
        ),
      ],
    );
  }
}

class _PosReturnDialog extends StatefulWidget {
  const _PosReturnDialog();

  @override
  State<_PosReturnDialog> createState() => _PosReturnDialogState();
}

class _PosReturnDialogState extends State<_PosReturnDialog> {
  final _invoiceCtrl = TextEditingController();
  final _variantCtrl = TextEditingController();
  final _qtyCtrl = TextEditingController(text: '1');
  final _reasonCtrl = TextEditingController(text: 'Customer in-store return');
  // AUD-C2-022: the key is no longer scoped to this dialog instance — it is
  // resolved per submission identity and persisted (see _getOrCreatePosReturnKey),
  // so closing and reopening the dialog for the same return reuses it.
  String _refundMethod = 'cash';
  bool _submitting = false;
  String? _dialogError;

  @override
  void dispose() {
    _invoiceCtrl.dispose();
    _variantCtrl.dispose();
    _qtyCtrl.dispose();
    _reasonCtrl.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    final invoice = _invoiceCtrl.text.trim();
    final variantId = _variantCtrl.text.trim();
    final qty = int.tryParse(_qtyCtrl.text.trim()) ?? 0;
    if (invoice.isEmpty || variantId.isEmpty || qty <= 0) {
      setState(() {
        _dialogError = AppLocalizations.of(context)!.fillPosReturnFields;
      });
      return;
    }

    setState(() {
      _submitting = true;
      _dialogError = null;
    });

    final reason = _reasonCtrl.text.trim();
    // AUD-C2-022 / AUD-C3-023: reuse the persisted key for this identity so a
    // lost response (e.g. 15s TimeoutException) followed by cancel-and-reopen
    // still replays server-side instead of double-restocking a PARTIAL return.
    final identity =
        _posReturnIdentity(invoice, variantId, qty, reason, _refundMethod);
    var idempotencyKey = await _getOrCreatePosReturnKey(identity);

    String? elevationToken;
    var pinRetried = false;
    var freshKeyRetried = false;
    try {
      while (true) {
        try {
          await api.posReturn(
            invoiceId: invoice,
            items: [
              {
                'variantId': variantId,
                'qty': qty,
                'reason': reason,
              }
            ],
            refundMethod: _refundMethod,
            elevationToken: elevationToken,
            idempotencyKey: idempotencyKey,
          );
          break;
        } on ApiException catch (e) {
          if (e.code == 'PIN_REQUIRED' && !pinRetried) {
            pinRetried = true;
            if (!mounted) rethrow;
            final l10n = AppLocalizations.of(context)!;
            final tok = await promptManagerPinElevation(
              context,
              title: l10n.managerAuthorization,
              reason: l10n.posReturnElevationReason,
            );
            if (tok == null) rethrow;
            elevationToken = tok;
            continue;
          }
          if (e.code == 'IDEMPOTENCY_KEY_REUSED' && !freshKeyRetried) {
            // AUD-C3-023: the stored key belongs to a different payload (e.g.
            // a lost response was followed by an edited re-submission). Ask
            // the cashier to confirm recording this as a NEW return, then
            // retry once with a fresh key instead of dead-ending on the 409.
            if (!mounted) rethrow;
            final l10n = AppLocalizations.of(context)!;
            final retry = await showDialog<bool>(
              context: context,
              builder: (ctx) => AlertDialog(
                title: Text(l10n.posReturnDialogTitle),
                content: Text(l10n.posReturnKeyConflict),
                actions: [
                  TextButton(
                    onPressed: () => Navigator.of(ctx).pop(false),
                    child: Text(l10n.cancel),
                  ),
                  FilledButton(
                    onPressed: () => Navigator.of(ctx).pop(true),
                    child: Text(l10n.confirm),
                  ),
                ],
              ),
            );
            if (retry != true) rethrow;
            freshKeyRetried = true;
            await _clearPosReturnKey(identity);
            idempotencyKey = uuidV4();
            await _storePosReturnKey(identity, idempotencyKey);
            continue;
          }
          rethrow;
        }
      }
      // AUD-C2-022: committed — clear the pending key so the NEXT return of
      // the same invoice/variant/qty gets a fresh one.
      await _clearPosReturnKey(identity);
      if (!mounted) return;
      Navigator.of(context).pop(true);
    } on ApiException catch (e) {
      // AUD-C3-023: a definitive business rejection (4xx) rolls the server
      // claim back, so nothing is replayable — drop the stored key so a later
      // legitimate return is neither silently replayed nor blocked. A
      // PIN_REQUIRED is deliberately retained: its retry must reuse the key.
      if (e.code != 'PIN_REQUIRED' &&
          e.statusCode != null &&
          e.statusCode! >= 400 &&
          e.statusCode! < 500) {
        await _clearPosReturnKey(identity);
      }
      if (!mounted) return;
      setState(() {
        _submitting = false;
        _dialogError = e.message;
      });
    } catch (e) {
      // Network failure / timeout / 5xx: the return may have committed, so
      // keep the key — a later attempt replays instead of double-applying.
      if (!mounted) return;
      setState(() {
        _submitting = false;
        _dialogError = e.toString();
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;
    return AlertDialog(
      title: Row(
        children: [
          const Icon(Icons.assignment_return, color: Color(0xFFC47F17)),
          const SizedBox(width: 8),
          Text(l10n.posReturnDialogTitle),
        ],
      ),
      content: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              l10n.posReturnDescription,
              style: const TextStyle(fontSize: 12.5),
            ),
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
              controller: _variantCtrl,
              textDirection: TextDirection.ltr,
              decoration: InputDecoration(
                labelText: l10n.variantId,
                hintText: l10n.variantIdHint,
                border: const OutlineInputBorder(),
              ),
            ),
            const SizedBox(height: 10),
            Row(
              children: [
                Expanded(
                  child: TextField(
                    controller: _qtyCtrl,
                    keyboardType: TextInputType.number,
                    textDirection: TextDirection.ltr,
                    decoration: InputDecoration(
                      labelText: l10n.quantity,
                      border: const OutlineInputBorder(),
                    ),
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: DropdownButtonFormField<String>(
                    initialValue: _refundMethod,
                    decoration: InputDecoration(
                      labelText: l10n.refund,
                      border: const OutlineInputBorder(),
                    ),
                    items: [
                      DropdownMenuItem(value: 'cash', child: Text(l10n.cash)),
                      DropdownMenuItem(
                          value: 'original', child: Text(l10n.original)),
                    ],
                    onChanged: (v) {
                      if (v != null) setState(() => _refundMethod = v);
                    },
                  ),
                ),
              ],
            ),
            const SizedBox(height: 10),
            TextField(
              controller: _reasonCtrl,
              decoration: InputDecoration(
                labelText: l10n.reasonLabel,
                border: const OutlineInputBorder(),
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
              : Text(l10n.processReturn),
        ),
      ],
    );
  }
}
