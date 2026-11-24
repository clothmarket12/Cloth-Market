import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

import '../api.dart';
import '../models.dart';
import '../widgets/manager_pin_dialog.dart';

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
            final token = await promptManagerPinElevation(
              context,
              title: 'Manager Authorization',
              reason: 'Resolving return requests requires Manager PIN elevation.',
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
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            action == 'reject'
                ? 'Return request rejected.'
                : 'Return request approved successfully.',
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
        const SnackBar(
          content: Text('POS Return processed successfully.'),
          backgroundColor: Colors.green,
        ),
      );
      _refresh();
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text('Return Requests'),
        actions: [
          IconButton(
            icon: const Icon(Icons.add_shopping_cart),
            tooltip: 'In-Store POS Return',
            onPressed: _showPosReturnDialog,
          ),
          IconButton(
            icon: const Icon(Icons.refresh),
            tooltip: 'Refresh',
            onPressed: _refresh,
          ),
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
                    hintText: 'Search by Order #, SKU, Item, Phone...',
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
                      _buildFilterChip('Pending', 'pending'),
                      const SizedBox(width: 8),
                      _buildFilterChip('Approved', 'approved'),
                      const SizedBox(width: 8),
                      _buildFilterChip('Rejected', 'rejected'),
                      const SizedBox(width: 8),
                      _buildFilterChip('All', 'all'),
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
                              child: const Text('Retry'),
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
                    return const Center(
                      child: Text('No return requests found.'),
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
        label: const Text('POS Return'),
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

  Widget _buildReturnCard(ReturnRequest r) {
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
                        r.itemName.isNotEmpty ? r.itemName : 'Return Request',
                        style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 15),
                      ),
                      if (r.sku.isNotEmpty)
                        Text(
                          'SKU: ${r.sku}',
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
                    r.status.toUpperCase(),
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
              'Order: ${r.orderNumber} · Customer: ${r.customerPhone}',
              style: TextStyle(color: Colors.grey.shade700, fontSize: 13),
            ),
            const SizedBox(height: 4),
            Row(
              children: [
                Text(
                  'Qty: ${r.requestedQty}',
                  style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 13),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    'Reason: ${r.reason}',
                    style: TextStyle(color: Colors.grey.shade800, fontSize: 13),
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
              ],
            ),
            if (r.resolution != null && r.resolution!.isNotEmpty) ...[
              const SizedBox(height: 4),
              Text(
                'Resolution: ${r.resolution}',
                style: const TextStyle(color: Colors.teal, fontWeight: FontWeight.bold, fontSize: 12),
              ),
            ],
            if (r.createdAt.isNotEmpty) ...[
              const SizedBox(height: 4),
              Text(
                'Created: ${r.createdAt}',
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
                      child: const Text('Refund'),
                    ),
                    const SizedBox(width: 6),
                    FilledButton.tonal(
                      onPressed: _isProcessing ? null : () => _resolveReturn(r, 'restock'),
                      child: const Text('Restock & Refund'),
                    ),
                    const SizedBox(width: 6),
                    FilledButton.tonal(
                      onPressed: _isProcessing ? null : () => _resolveReturn(r, 'replace'),
                      child: const Text('Replace'),
                    ),
                    const SizedBox(width: 6),
                    OutlinedButton(
                      style: OutlinedButton.styleFrom(
                        foregroundColor: Colors.red.shade700,
                        side: BorderSide(color: Colors.red.shade400),
                      ),
                      onPressed: _isProcessing ? null : () => _promptReject(r),
                      child: const Text('Reject'),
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
    return AlertDialog(
      title: const Text('Reject Return Request'),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text('Item: ${widget.request.itemName} (${widget.request.sku})'),
          const SizedBox(height: 12),
          TextField(
            controller: _noteCtrl,
            decoration: const InputDecoration(
              labelText: 'Rejection reason / note',
              hintText: 'e.g. Return window expired, item damaged by customer',
              border: OutlineInputBorder(),
            ),
            maxLines: 2,
          ),
        ],
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(null),
          child: const Text('Cancel'),
        ),
        FilledButton(
          style: FilledButton.styleFrom(backgroundColor: Colors.red.shade700),
          onPressed: () => Navigator.of(context).pop(_noteCtrl.text.trim()),
          child: const Text('Reject'),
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
        _dialogError = 'Please fill invoice, variant ID, and valid qty.';
      });
      return;
    }

    setState(() {
      _submitting = true;
      _dialogError = null;
    });

    String? elevationToken;
    try {
      for (int attempt = 0; attempt < 2; attempt++) {
        try {
          await api.posReturn(
            invoiceId: invoice,
            items: [
              {
                'variantId': variantId,
                'qty': qty,
                'reason': _reasonCtrl.text.trim(),
              }
            ],
            refundMethod: _refundMethod,
            elevationToken: elevationToken,
          );
          break;
        } on ApiException catch (e) {
          if (e.code == 'PIN_REQUIRED' && attempt == 0) {
            if (!mounted) rethrow;
            final tok = await promptManagerPinElevation(
              context,
              title: 'Manager Authorization',
              reason: 'POS Returns require Manager PIN elevation.',
            );
            if (tok == null) rethrow;
            elevationToken = tok;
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
        _dialogError = e is ApiException ? e.message : e.toString();
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Row(
        children: [
          Icon(Icons.assignment_return, color: Color(0xFFC47F17)),
          SizedBox(width: 8),
          Text('In-Store POS Return'),
        ],
      ),
      content: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text(
              'Process an immediate customer return against an existing invoice.',
              style: TextStyle(fontSize: 12.5),
            ),
            const SizedBox(height: 12),
            TextField(
              controller: _invoiceCtrl,
              decoration: const InputDecoration(
                labelText: 'Invoice # or ID',
                hintText: 'e.g. INV-2026-000001',
                border: OutlineInputBorder(),
              ),
            ),
            const SizedBox(height: 10),
            TextField(
              controller: _variantCtrl,
              decoration: const InputDecoration(
                labelText: 'Variant ID',
                hintText: 'UUID of returned variant',
                border: OutlineInputBorder(),
              ),
            ),
            const SizedBox(height: 10),
            Row(
              children: [
                Expanded(
                  child: TextField(
                    controller: _qtyCtrl,
                    keyboardType: TextInputType.number,
                    decoration: const InputDecoration(
                      labelText: 'Quantity',
                      border: OutlineInputBorder(),
                    ),
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: DropdownButtonFormField<String>(
                    initialValue: _refundMethod,
                    decoration: const InputDecoration(
                      labelText: 'Refund',
                      border: OutlineInputBorder(),
                    ),
                    items: const [
                      DropdownMenuItem(value: 'cash', child: Text('Cash')),
                      DropdownMenuItem(value: 'original', child: Text('Original')),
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
              decoration: const InputDecoration(
                labelText: 'Reason',
                border: OutlineInputBorder(),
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
              : const Text('Process Return'),
        ),
      ],
    );
  }
}
