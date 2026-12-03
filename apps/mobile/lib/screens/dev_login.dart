import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

import '../api.dart';
import '../l10n/app_localizations.dart';
import '../locale.dart';
import 'home_shell.dart';

/// Authentication & connection screen supporting both OTP/JWT login (F-01, F-02)
/// and local dev identity headers when running against a development server.
class DevLoginScreen extends StatefulWidget {
  const DevLoginScreen({
    super.key,
    this.sessionExpired = false,
    this.pendingSalesCount = 0,
  });

  /// mob-15: set when the app was bounced here after a hard 401 so the
  /// staff member knows why they must sign in again.
  final bool sessionExpired;

  /// SYS3-MOB-005: number of unsynced offline-queued sales for the shop the
  /// operator was in when the session expired. Shown as a warning banner so
  /// they re-enter the SAME shop (a different shop strands those sales).
  final int pendingSalesCount;

  @override
  State<DevLoginScreen> createState() => _DevLoginScreenState();
}

class _DevLoginScreenState extends State<DevLoginScreen> {
  late final TextEditingController _base = TextEditingController(text: api.baseUrl);
  late final TextEditingController _tenant = TextEditingController(text: api.tenantId);
  late final TextEditingController _user = TextEditingController(text: api.userId);
  // SYS5-MOB-006: default to the signed-in user's own phone (empty when
  // unknown) — never pre-fill the fixed dev placeholder.
  final TextEditingController _phone = TextEditingController(text: api.userPhone ?? '');
  final TextEditingController _otp = TextEditingController();
  final TextEditingController _totp = TextEditingController();

  String? _lanIp;
  String? _statusMessage;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    // SYS-MOB-002: the LAN quick-connect chip (http://<lanIp>:3000) is
    // debug-only — a RELEASE build's network security config blocks cleartext
    // to arbitrary LAN IPs, so detecting (and advertising) one there would
    // point staff at an address the OS refuses before the request leaves the
    // device. Debug builds keep the hint via the debug NSC overlay.
    if (kDebugMode) _detectLanIp();
  }

  Future<void> _detectLanIp() async {
    try {
      final interfaces = await NetworkInterface.list(type: InternetAddressType.IPv4);
      for (final iface in interfaces) {
        for (final addr in iface.addresses) {
          if (!addr.isLoopback &&
              (addr.address.startsWith('192.') ||
                  addr.address.startsWith('10.') ||
                  addr.address.startsWith('172.'))) {
            if (mounted) setState(() => _lanIp = addr.address);
            return;
          }
        }
      }
    } catch (_) {
      // LAN detection is best-effort.
    }
  }

  void _setBase(String url) => setState(() => _base.text = url);

  /// SYS-MOB-002: translate the platform's raw
  /// "CLEARTEXT communication ... not permitted" exception into an actionable,
  /// localized message instead of showing staff an opaque client exception.
  /// The Dart client's own guard rejection (code CLEARTEXT_HOST_REJECTED)
  /// already carries a platform-aware, actionable message (https vs. per-shop
  /// network-security-config entry), so it is surfaced verbatim rather than
  /// flattened to the generic localized string.
  /// SYS4-MOB-004: [l10n] is captured synchronously before the caller's await
  /// so the error path never dereferences a deactivated widget's context.
  String _errorMessage(Object error, AppLocalizations l10n) {
    if (error is ApiException && error.code == 'CLEARTEXT_HOST_REJECTED') {
      return error.message;
    }
    final text = error.toString();
    if (text.contains('CLEARTEXT') || text.toLowerCase().contains('cleartext')) {
      return l10n.cleartextBlocked;
    }
    return text;
  }

  /// E16: switches the app language and persists the choice immediately.
  Future<void> _changeLanguage(String languageCode) async {
    appLocale.value = Locale(languageCode);
    await saveLanguage(languageCode);
  }

  @override
  void dispose() {
    _base.dispose();
    _tenant.dispose();
    _user.dispose();
    _phone.dispose();
    _otp.dispose();
    _totp.dispose();
    super.dispose();
  }

  Future<void> _requestOtp() async {
    final l10n = AppLocalizations.of(context)!;
    setState(() {
      _busy = true;
      _statusMessage = null;
    });
    try {
      api.baseUrl = _base.text.trim();
      final res = await api.post('/auth/otp/request', {
        'phone': _phone.text.trim(),
        'purpose': 'login',
      });
      final devCode = res['devCode'] as String?;
      if (devCode != null) {
        _otp.text = devCode;
      }
      if (!mounted) return;
      setState(() =>
          _statusMessage = devCode != null ? l10n.otpSentDevCode(devCode) : l10n.otpSent);
    } catch (e) {
      if (!mounted) return;
      setState(() => _statusMessage = _errorMessage(e, l10n));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _verifyOtpAndContinue() async {
    final l10n = AppLocalizations.of(context)!;
    setState(() {
      _busy = true;
      _statusMessage = null;
    });
    try {
      api.baseUrl = _base.text.trim();
      final res = await api.post('/auth/otp/verify', {
        'phone': _phone.text.trim(),
        'purpose': 'login',
        'code': _otp.text.trim(),
        if (_totp.text.trim().isNotEmpty) 'totp': _totp.text.trim(),
      });
      final user = res['user'] as Map<String, dynamic>?;
      final userId = user?['id'] as String?;
      final userRole = user?['role'] as String?;
      // SYS5-MOB-002: no hardcoded-owner fallback — a login without a token,
      // user id or role is an error state, never an owner session.
      if (res['access_token'] == null ||
          user == null ||
          userId == null ||
          userId.isEmpty ||
          userRole == null ||
          userRole.isEmpty) {
        if (!mounted) return;
        setState(() => _statusMessage = l10n.loginFailed);
        return;
      }
      api.accessToken = res['access_token'] as String?;
      api.refreshToken = res['refresh_token'] as String?;
      api.userPhone = (user['phone'] as String?) ?? _phone.text.trim();
      api.userId = userId;
      api.role = userRole;
      if (user['tenant_id'] != null) {
        api.tenantId = user['tenant_id'].toString();
      }
      await saveConnection();
      if (!mounted) return;
      Navigator.of(context).pushReplacement(
        MaterialPageRoute<void>(builder: (_) => const HomeShell()),
      );
    } catch (e) {
      if (!mounted) return;
      setState(() => _statusMessage = _errorMessage(e, l10n));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _continue() async {
    api.baseUrl = _base.text.trim();
    api.tenantId = _tenant.text.trim();
    api.userId = _user.text.trim();
    api.userPhone = _phone.text.trim();
    api.accessToken = null;
    api.refreshToken = null;
    await saveConnection();
    if (!mounted) return;
    Navigator.of(context).pushReplacement(
      MaterialPageRoute<void>(builder: (_) => const HomeShell()),
    );
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;
    final currentLanguage = Localizations.localeOf(context).languageCode;
    return Scaffold(
      body: Center(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(24),
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 420),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                const Icon(Icons.storefront, size: 56, color: Color(0xFF0E6F66)),
                const SizedBox(height: 12),
                Text(l10n.appTitle,
                    textAlign: TextAlign.center,
                    style: Theme.of(context).textTheme.headlineSmall),
                const SizedBox(height: 4),
                Text(l10n.devLoginSubtitle,
                    textAlign: TextAlign.center,
                    style: Theme.of(context).textTheme.bodySmall),
                const SizedBox(height: 16),
                // E16: accessible EN/اردو language switcher; persists immediately.
                Semantics(
                  label: l10n.languageLabel,
                  child: SegmentedButton<String>(
                    segments: [
                      ButtonSegment(
                        value: 'en',
                        label: Text(l10n.languageEnglish),
                      ),
                      ButtonSegment(
                        value: 'ur',
                        label: Text(l10n.languageUrdu),
                      ),
                    ],
                    selected: {currentLanguage == 'ur' ? 'ur' : 'en'},
                    onSelectionChanged: (selection) =>
                        _changeLanguage(selection.first),
                    style: ButtonStyle(
                      visualDensity: VisualDensity.compact,
                      backgroundColor: WidgetStateProperty.resolveWith(
                        (states) => states.contains(WidgetState.selected)
                            ? const Color(0xFF0E6F66)
                            : const Color(0xFFFFFDF9),
                      ),
                      foregroundColor: WidgetStateProperty.resolveWith(
                        (states) => states.contains(WidgetState.selected)
                            ? Colors.white
                            : const Color(0xFF161F2B),
                      ),
                    ),
                  ),
                ),
                const SizedBox(height: 16),
                // SYS5-MOB-003: the base-URL editor and the OTP sign-in flow
                // are debug-only — a release build can never point itself at
                // another origin or bypass the password login.
                if (kDebugMode) ...[
                TextField(
                  controller: _base,
                  decoration: InputDecoration(
                    labelText: l10n.apiBaseUrl,
                    hintText: 'http://10.0.2.2:3000/api/v1',
                    // SYS-MOB-002: the debug hint advertises a device LAN IP,
                    // which a RELEASE build's network security config blocks —
                    // release users see only what the strict build allows.
                    helperText:
                        kDebugMode ? l10n.devBaseUrlHelp : l10n.devBaseUrlHelpRelease,
                    border: const OutlineInputBorder(),
                  ),
                ),
                const SizedBox(height: 8),
                Wrap(
                  spacing: 8,
                  runSpacing: 4,
                  children: [
                    ActionChip(
                      label: Text(l10n.chipEmulator),
                      onPressed: () => _setBase('http://10.0.2.2:3000/api/v1'),
                    ),
                    ActionChip(
                      label: Text(l10n.chipUsbAdbReverse),
                      onPressed: () => _setBase('http://localhost:3000/api/v1'),
                    ),
                    // SYS-MOB-002: the LAN quick-connect chip is debug-only
                    // (see initState) — release staff must use https or a
                    // per-shop network-security-config entry.
                    if (kDebugMode && _lanIp != null)
                      ActionChip(
                        label: Text(l10n.chipLan(_lanIp!)),
                        onPressed: () => _setBase('http://$_lanIp:3000/api/v1'),
                      ),
                  ],
                ),
                const SizedBox(height: 16),
                Row(
                  children: [
                    Expanded(
                      child: TextField(
                        controller: _phone,
                        keyboardType: TextInputType.phone,
                        textDirection: TextDirection.ltr,
                        decoration: InputDecoration(
                          labelText: l10n.phoneNumber,
                          hintText: '+923001234567',
                          border: const OutlineInputBorder(),
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    OutlinedButton(
                      onPressed: _busy ? null : _requestOtp,
                      child: Text(l10n.sendOtp),
                    ),
                  ],
                ),
                const SizedBox(height: 8),
                Row(
                  children: [
                    Expanded(
                      child: TextField(
                        controller: _otp,
                        keyboardType: TextInputType.number,
                        textDirection: TextDirection.ltr,
                        decoration: InputDecoration(
                          labelText: l10n.sixDigitOtp,
                          border: const OutlineInputBorder(),
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: TextField(
                        controller: _totp,
                        keyboardType: TextInputType.number,
                        textDirection: TextDirection.ltr,
                        decoration: InputDecoration(
                          labelText: l10n.twoFaCode,
                          border: const OutlineInputBorder(),
                        ),
                      ),
                    ),
                  ],
                ),
                ],
                if (_statusMessage != null || widget.sessionExpired)
                  Padding(
                    padding: const EdgeInsets.only(top: 8),
                    child: Text(
                      _statusMessage ?? l10n.sessionExpiredNotice,
                      style: const TextStyle(fontSize: 12),
                    ),
                  ),
                // SYS3-MOB-005: warn about unsynced offline sales before the
                // operator can sign into a DIFFERENT shop and strand them.
                if (widget.pendingSalesCount > 0)
                  Padding(
                    padding: const EdgeInsets.only(top: 8),
                    child: Container(
                      padding: const EdgeInsets.all(10),
                      decoration: BoxDecoration(
                        color: const Color(0xFFFFF3E0),
                        borderRadius: BorderRadius.circular(8),
                        border: Border.all(color: const Color(0xFFC47F17)),
                      ),
                      child: Row(
                        children: [
                          const Icon(Icons.warning_amber_rounded,
                              color: Color(0xFFC47F17)),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              l10n.sessionExpiredPendingSales(
                                  widget.pendingSalesCount),
                              style: const TextStyle(fontSize: 12),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                if (kDebugMode) ...[
                const SizedBox(height: 8),
                OutlinedButton(
                  onPressed: _busy ? null : _verifyOtpAndContinue,
                  child: Text(l10n.verifyOtpSignIn),
                ),
                ],
                // mob-15: the dev identity section (and its token-clearing
                // Continue action) is debug-only; release staff sign in
                // exclusively through OTP/JWT.
                if (kDebugMode) ...[
                  const Divider(height: 24),
                  TextField(
                    controller: _tenant,
                    decoration: InputDecoration(
                      labelText: l10n.tenantIdDev,
                      hintText: '11111111-1111-4111-8111-111111111111',
                      border: const OutlineInputBorder(),
                    ),
                  ),
                  const SizedBox(height: 12),
                  TextField(
                    controller: _user,
                    decoration: InputDecoration(
                      labelText: l10n.userIdDev,
                      hintText: '00000000-0000-4000-8000-000000000002',
                      border: const OutlineInputBorder(),
                    ),
                  ),
                  const SizedBox(height: 20),
                  FilledButton(onPressed: _continue, child: Text(l10n.continueAction)),
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }
}
