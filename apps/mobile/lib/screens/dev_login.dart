import 'dart:io';

import 'package:flutter/material.dart';

import '../api.dart';
import 'home_shell.dart';

/// Authentication & connection screen supporting both OTP/JWT login (F-01, F-02)
/// and local dev identity headers when running against a development server.
class DevLoginScreen extends StatefulWidget {
  const DevLoginScreen({super.key});

  @override
  State<DevLoginScreen> createState() => _DevLoginScreenState();
}

class _DevLoginScreenState extends State<DevLoginScreen> {
  late final TextEditingController _base = TextEditingController(text: api.baseUrl);
  late final TextEditingController _tenant = TextEditingController(text: api.tenantId);
  late final TextEditingController _user = TextEditingController(text: api.userId);
  final TextEditingController _phone = TextEditingController(text: '+923001234567');
  final TextEditingController _otp = TextEditingController();
  final TextEditingController _totp = TextEditingController();

  String? _lanIp;
  String? _statusMessage;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    _detectLanIp();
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
      setState(() => _statusMessage = 'OTP sent${devCode != null ? ' (dev code: $devCode)' : ''}');
    } catch (e) {
      setState(() => _statusMessage = e.toString());
    } finally {
      setState(() => _busy = false);
    }
  }

  Future<void> _verifyOtpAndContinue() async {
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
      api.accessToken = res['access_token'] as String?;
      api.refreshToken = res['refresh_token'] as String?;
      final user = res['user'] as Map<String, dynamic>?;
      api.userPhone = _phone.text.trim();
      if (user != null) {
        api.userId = (user['id'] as String?) ?? api.userId;
        api.userPhone = (user['phone'] as String?) ?? api.userPhone;
        api.role = (user['role'] as String?) ?? 'owner';
        if (user['tenant_id'] != null) {
          api.tenantId = user['tenant_id'].toString();
        }
      }
      await saveConnection();
      if (!mounted) return;
      Navigator.of(context).pushReplacement(
        MaterialPageRoute<void>(builder: (_) => const HomeShell()),
      );
    } catch (e) {
      setState(() => _statusMessage = e.toString());
    } finally {
      setState(() => _busy = false);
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
                Text('ClothMarket POS',
                    textAlign: TextAlign.center,
                    style: Theme.of(context).textTheme.headlineSmall),
                const SizedBox(height: 4),
                Text('Staff OTP Sign-In & Dev Connection',
                    textAlign: TextAlign.center,
                    style: Theme.of(context).textTheme.bodySmall),
                const SizedBox(height: 24),
                TextField(
                  controller: _base,
                  decoration: const InputDecoration(
                    labelText: 'API base URL',
                    hintText: 'http://10.0.2.2:3000/api/v1',
                    helperText: 'Emulator: 10.0.2.2 · iOS sim: localhost · Device: PC LAN IP',
                    border: OutlineInputBorder(),
                  ),
                ),
                const SizedBox(height: 8),
                Wrap(
                  spacing: 8,
                  runSpacing: 4,
                  children: [
                    ActionChip(
                      label: const Text('Emulator'),
                      onPressed: () => _setBase('http://10.0.2.2:3000/api/v1'),
                    ),
                    ActionChip(
                      label: const Text('USB (adb reverse)'),
                      onPressed: () => _setBase('http://localhost:3000/api/v1'),
                    ),
                    if (_lanIp != null)
                      ActionChip(
                        label: Text('LAN $_lanIp'),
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
                        decoration: const InputDecoration(
                          labelText: 'Phone number',
                          hintText: '+923001234567',
                          border: OutlineInputBorder(),
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    OutlinedButton(
                      onPressed: _busy ? null : _requestOtp,
                      child: const Text('Send OTP'),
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
                        decoration: const InputDecoration(
                          labelText: '6-digit OTP',
                          border: OutlineInputBorder(),
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: TextField(
                        controller: _totp,
                        keyboardType: TextInputType.number,
                        decoration: const InputDecoration(
                          labelText: '2FA code (if enabled)',
                          border: OutlineInputBorder(),
                        ),
                      ),
                    ),
                  ],
                ),
                if (_statusMessage != null)
                  Padding(
                    padding: const EdgeInsets.only(top: 8),
                    child: Text(_statusMessage!, style: const TextStyle(fontSize: 12)),
                  ),
                const SizedBox(height: 8),
                OutlinedButton(
                  onPressed: _busy ? null : _verifyOtpAndContinue,
                  child: const Text('Verify OTP & Sign In'),
                ),
                const Divider(height: 24),
                TextField(
                  controller: _tenant,
                  decoration: const InputDecoration(
                    labelText: 'Tenant ID (dev)',
                    hintText: '11111111-1111-4111-8111-111111111111',
                    border: OutlineInputBorder(),
                  ),
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: _user,
                  decoration: const InputDecoration(
                    labelText: 'User ID (dev)',
                    hintText: '00000000-0000-4000-8000-000000000002',
                    border: OutlineInputBorder(),
                  ),
                ),
                const SizedBox(height: 20),
                FilledButton(onPressed: _continue, child: const Text('Continue')),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
