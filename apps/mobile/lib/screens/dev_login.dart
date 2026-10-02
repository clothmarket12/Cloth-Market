import 'dart:io';

import 'package:flutter/material.dart';

import '../api.dart';
import 'home_shell.dart';

/// Dev-mode gate: API base URL + tenant/user identity (JWT/OTP in production).
class DevLoginScreen extends StatefulWidget {
  const DevLoginScreen({super.key});

  @override
  State<DevLoginScreen> createState() => _DevLoginScreenState();
}

class _DevLoginScreenState extends State<DevLoginScreen> {
  late final TextEditingController _base = TextEditingController(text: api.baseUrl);
  late final TextEditingController _tenant = TextEditingController(text: api.tenantId);
  late final TextEditingController _user = TextEditingController(text: api.userId);

  String? _lanIp;

  @override
  void initState() {
    super.initState();
    _detectLanIp();
  }

  /// Find the first private IPv4 address so the LAN preset targets this PC.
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
      // LAN detection is best-effort; the field stays editable.
    }
  }

  void _setBase(String url) => setState(() => _base.text = url);

  @override
  void dispose() {
    _base.dispose();
    _tenant.dispose();
    _user.dispose();
    super.dispose();
  }

  Future<void> _continue() async {
    api.baseUrl = _base.text.trim();
    api.tenantId = _tenant.text.trim();
    api.userId = _user.text.trim();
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
                Text('Dev connection',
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
                const SizedBox(height: 12),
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
                    hintText: 'e2e-owner',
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
