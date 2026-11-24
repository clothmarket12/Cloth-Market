import 'package:flutter/material.dart';

import '../api.dart';

/// Reusable dialog modal for Manager PIN elevation across POS discounts,
/// Return approvals/rejections, Stock overrides, and Dead-letter resolution.
class ManagerPinDialog extends StatefulWidget {
  const ManagerPinDialog({
    super.key,
    required this.title,
    required this.reason,
    this.purpose = 'pos_sensitive',
  });

  final String title;
  final String reason;
  final String purpose;

  @override
  State<ManagerPinDialog> createState() => _ManagerPinDialogState();
}

class _ManagerPinDialogState extends State<ManagerPinDialog> {
  late final TextEditingController _phoneController;
  final TextEditingController _pinController = TextEditingController();
  String? _error;
  bool _verifying = false;

  @override
  void initState() {
    super.initState();
    _phoneController = TextEditingController(
      text: api.userPhone ?? '+923001234567',
    );
  }

  @override
  void dispose() {
    _phoneController.dispose();
    _pinController.dispose();
    super.dispose();
  }

  Future<void> _verify() async {
    final phone = _phoneController.text.trim();
    final pin = _pinController.text.trim();
    if (phone.isEmpty) {
      setState(() => _error = 'Please enter manager phone number.');
      return;
    }
    if (pin.length < 4 || pin.length > 6) {
      setState(() => _error = 'Manager PIN must be 4 to 6 digits.');
      return;
    }

    setState(() {
      _verifying = true;
      _error = null;
    });

    try {
      final token = await api.verifyManagerPin(
        phone: phone,
        pin: pin,
        purpose: widget.purpose,
      );
      if (!mounted) return;
      if (token.isEmpty) {
        setState(() {
          _verifying = false;
          _error = 'Invalid PIN or unauthorized role.';
        });
        return;
      }
      Navigator.of(context).pop(token);
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _verifying = false;
        _error = e is ApiException ? e.message : e.toString();
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: Row(
        children: [
          const Icon(Icons.security, color: Color(0xFFC47F17)),
          const SizedBox(width: 8),
          Expanded(child: Text(widget.title)),
        ],
      ),
      content: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              widget.reason,
              style: Theme.of(context).textTheme.bodyMedium,
            ),
            const SizedBox(height: 16),
            TextField(
              controller: _phoneController,
              keyboardType: TextInputType.phone,
              decoration: const InputDecoration(
                labelText: 'Manager Phone',
                hintText: '+923001234567',
                prefixIcon: Icon(Icons.phone),
                border: OutlineInputBorder(),
              ),
            ),
            const SizedBox(height: 12),
            TextField(
              controller: _pinController,
              keyboardType: TextInputType.number,
              obscureText: true,
              maxLength: 6,
              decoration: const InputDecoration(
                labelText: 'Manager PIN (4–6 digits)',
                hintText: '1234',
                prefixIcon: Icon(Icons.lock),
                border: OutlineInputBorder(),
              ),
              onSubmitted: (_) => _verify(),
            ),
            if (_error != null) ...[
              const SizedBox(height: 8),
              Container(
                padding: const EdgeInsets.all(8),
                decoration: BoxDecoration(
                  color: const Color(0xFFFFEBEE),
                  borderRadius: BorderRadius.circular(4),
                ),
                child: Row(
                  children: [
                    const Icon(Icons.error_outline, size: 16, color: Colors.red),
                    const SizedBox(width: 6),
                    Expanded(
                      child: Text(
                        _error!,
                        style: const TextStyle(color: Colors.red, fontSize: 12),
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: _verifying ? null : () => Navigator.of(context).pop(null),
          child: const Text('Cancel'),
        ),
        FilledButton(
          onPressed: _verifying ? null : _verify,
          child: _verifying
              ? const SizedBox(
                  width: 16,
                  height: 16,
                  child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                )
              : const Text('Authorize'),
        ),
      ],
    );
  }
}

/// Helper function to prompt for Manager PIN and return elevation token.
Future<String?> promptManagerPinElevation(
  BuildContext context, {
  required String title,
  required String reason,
  String purpose = 'pos_sensitive',
}) async {
  return await showDialog<String>(
    context: context,
    barrierDismissible: false,
    builder: (ctx) => ManagerPinDialog(
      title: title,
      reason: reason,
      purpose: purpose,
    ),
  );
}
