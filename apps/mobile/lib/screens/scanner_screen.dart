// SYS4 budget split: the barcode scanner screen (camera permission UX)
// extracted from pos_screen.dart.
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:mobile_scanner/mobile_scanner.dart';

import '../l10n/app_localizations.dart';

class ScannerScreen extends StatefulWidget {
  const ScannerScreen({super.key});

  @override
  State<ScannerScreen> createState() => _ScannerScreenState();
}

/// SYS4-MOB-002: opens the Android app-details settings screen so a cashier
/// can grant the camera permission that was permanently denied. Implemented
/// as a tiny platform channel (MainActivity.kt handles the "openAppSettings"
/// method) instead of pulling in permission_handler, which would add a new
/// dependency for a single intent. Returns false (and no-ops) on unsupported
/// platforms and inside widget tests where the channel is unmocked.
const MethodChannel _scannerSettingsChannel =
    MethodChannel('clothmarket/scanner_settings');

Future<bool> openScannerSettings() async {
  try {
    return await _scannerSettingsChannel.invokeMethod<bool>('openAppSettings') ??
        false;
  } on PlatformException {
    return false;
  } catch (_) {
    return false;
  }
}

class _ScannerScreenState extends State<ScannerScreen> {
  bool _popped = false;

  Widget _errorState(BuildContext context, MobileScannerException error) {
    final l10n = AppLocalizations.of(context)!;
    final permissionDenied =
        error.errorCode == MobileScannerErrorCode.permissionDenied;
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(
              permissionDenied ? Icons.no_photography_outlined : Icons.error_outline,
              size: 48,
              color: Theme.of(context).colorScheme.error,
            ),
            const SizedBox(height: 12),
            Text(
              permissionDenied
                  ? l10n.cameraPermissionDenied
                  : l10n.cameraUnavailable,
              textAlign: TextAlign.center,
            ),
            if (permissionDenied) ...[
              const SizedBox(height: 16),
              FilledButton.icon(
                icon: const Icon(Icons.settings),
                label: Text(l10n.openSettings),
                onPressed: () => openScannerSettings(),
              ),
            ],
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: Text(AppLocalizations.of(context)!.scanBarcode)),
      body: MobileScanner(
        onDetect: (capture) {
          if (_popped) return;
          final code =
              capture.barcodes.isNotEmpty ? capture.barcodes.first.rawValue : null;
          if (code != null) {
            _popped = true;
            Navigator.of(context).pop(code);
          }
        },
        // SYS4-MOB-002: show a localized permission-denied / no-camera state
        // with a settings deep-link instead of a blank, stuck scanner.
        errorBuilder: _errorState,
      ),
    );
  }
}
