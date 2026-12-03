// FR-AUTH-LOGIN: the EMAIL-based 2FA step (no SMS). Verifies the code sent to
// the masked address and stores the session, then signals the login page to
// enter the shell.
import 'package:flutter/material.dart';

import '../api.dart';
import '../l10n/app_localizations.dart';

class EmailCodePage extends StatefulWidget {
  const EmailCodePage({
    super.key,
    required this.challengeId,
    required this.emailMasked,
    required this.rememberMe,
    required this.identifier,
    this.devCode,
  });

  final String challengeId;
  final String emailMasked;
  final bool rememberMe;
  final String identifier;
  final String? devCode;

  @override
  State<EmailCodePage> createState() => _EmailCodePageState();
}

class _EmailCodePageState extends State<EmailCodePage> {
  final TextEditingController _code = TextEditingController();
  bool _busy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    if (widget.devCode != null && widget.devCode!.isNotEmpty) {
      _code.text = widget.devCode!;
    }
  }

  @override
  void dispose() {
    _code.dispose();
    super.dispose();
  }

  Future<void> _verify() async {
    if (_busy) return;
    final l10n = AppLocalizations.of(context)!;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final res = await api.post('/auth/login/verify', {
        'challenge_id': widget.challengeId,
        'code': _code.text.trim(),
        'remember_me': widget.rememberMe,
      });
      final user = res['user'] as Map<String, dynamic>?;
      final userId = user?['id'] as String?;
      final userRole = user?['role'] as String?;
      // SYS5-XSYS-007: snake_case tenant_id, matching /auth/otp/verify and
      // /auth/refresh — one canonical shape across all auth endpoints.
      final tenantId = user?['tenant_id']?.toString();
      // SYS5-MOB-002: a login that does not establish a COMPLETE identity
      // (token, user id, role, tenant) is an error state — never proceed as a
      // hardcoded owner.
      if (res['access_token'] == null ||
          user == null ||
          userId == null ||
          userId.isEmpty ||
          userRole == null ||
          userRole.isEmpty ||
          tenantId == null ||
          tenantId.isEmpty) {
        if (!mounted) return;
        setState(() => _error = l10n.loginFailed);
        return;
      }
      api.accessToken = res['access_token'] as String?;
      api.refreshToken = res['refresh_token'] as String?;
      api.userPhone = (user['phone'] as String?) ?? widget.identifier;
      api.userId = userId;
      api.role = userRole;
      api.tenantId = tenantId;
      await saveConnection();
      if (!mounted) return;
      Navigator.of(context).pop(true);
    } catch (e) {
      if (!mounted) return;
      setState(() => _error = e is ApiException ? e.message : e.toString());
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;
    return Scaffold(
      appBar: AppBar(),
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 32),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 420),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  const Icon(Icons.email_outlined, size: 44),
                  const SizedBox(height: 12),
                  Text(
                    l10n.emailCodeTitle,
                    textAlign: TextAlign.center,
                    style: const TextStyle(fontSize: 20, fontWeight: FontWeight.bold),
                  ),
                  const SizedBox(height: 8),
                  Text(
                    l10n.emailCodeBody(widget.emailMasked),
                    textAlign: TextAlign.center,
                    style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant),
                  ),
                  if (widget.devCode != null && widget.devCode!.isNotEmpty) ...[
                    const SizedBox(height: 8),
                    Text(
                      l10n.devCodeLabel(widget.devCode!),
                      textAlign: TextAlign.center,
                      style: const TextStyle(fontFamily: 'monospace'),
                    ),
                  ],
                  const SizedBox(height: 20),
                  TextField(
                    controller: _code,
                    autofocus: widget.devCode == null,
                    keyboardType: TextInputType.number,
                    maxLength: 6,
                    textAlign: TextAlign.center,
                    style: const TextStyle(fontSize: 22, letterSpacing: 8),
                    decoration: const InputDecoration(
                      hintText: '••••••',
                      counterText: '',
                      border: OutlineInputBorder(),
                    ),
                    onSubmitted: (_) => _verify(),
                  ),
                  const SizedBox(height: 12),
                  if (_error != null)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 8),
                      child: Text(
                        _error!,
                        textAlign: TextAlign.center,
                        style: TextStyle(color: Theme.of(context).colorScheme.error),
                      ),
                    ),
                  FilledButton(
                    onPressed: _busy ? null : _verify,
                    style: FilledButton.styleFrom(padding: const EdgeInsets.symmetric(vertical: 14)),
                    child: _busy
                        ? const SizedBox(
                            width: 20,
                            height: 20,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        : Text(l10n.verifyButton),
                  ),
                  const SizedBox(height: 8),
                  TextButton(
                    onPressed: () => Navigator.of(context).pop(false),
                    child: Text(l10n.backToLogin),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
