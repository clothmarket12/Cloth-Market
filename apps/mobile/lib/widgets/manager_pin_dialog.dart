import 'package:flutter/material.dart';

import '../api.dart';
import '../l10n/app_localizations.dart';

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
    // SYS5-MOB-006: default to the signed-in user's own phone (empty when
    // unknown) — never the fixed dev placeholder.
    _phoneController = TextEditingController(
      text: api.userPhone ?? '',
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
    final l10n = AppLocalizations.of(context)!;
    if (phone.isEmpty) {
      setState(() => _error = l10n.pleaseEnterManagerPhone);
      return;
    }
    if (pin.length < 4 || pin.length > 6) {
      setState(() => _error = l10n.pinLengthError);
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
          _error = l10n.invalidPin;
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
    final l10n = AppLocalizations.of(context)!;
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
              textDirection: TextDirection.ltr,
              decoration: InputDecoration(
                labelText: l10n.managerPhoneLabel,
                hintText: '+923001234567',
                prefixIcon: const Icon(Icons.phone),
                border: const OutlineInputBorder(),
              ),
            ),
            const SizedBox(height: 12),
            TextField(
              controller: _pinController,
              keyboardType: TextInputType.number,
              obscureText: true,
              maxLength: 6,
              textDirection: TextDirection.ltr,
              decoration: InputDecoration(
                labelText: l10n.managerPinLabel,
                hintText: '1234',
                prefixIcon: const Icon(Icons.lock),
                border: const OutlineInputBorder(),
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
          child: Text(l10n.cancel),
        ),
        FilledButton(
          onPressed: _verifying ? null : _verify,
          child: _verifying
              ? const SizedBox(
                  width: 16,
                  height: 16,
                  child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                )
              : Text(l10n.authorize),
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
