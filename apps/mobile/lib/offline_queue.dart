import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'api.dart';

enum ConflictType {
  stockInsufficient,
  pinRequired,
  productUnavailable,
  serverError,
  unknown;

  static ConflictType fromError(String? error) {
    if (error == null) return ConflictType.unknown;
    if (error.contains('STOCK_INSUFFICIENT') ||
        error.contains('Not enough stock') ||
        error.toLowerCase().contains('stock')) {
      return ConflictType.stockInsufficient;
    }
    if (error.contains('PIN_REQUIRED') ||
        error.contains('Staff PIN required') ||
        error.contains('PIN')) {
      return ConflictType.pinRequired;
    }
    if (error.contains('PRODUCT_UNAVAILABLE') ||
        error.contains('not found') ||
        error.contains('ARCHIVED')) {
      return ConflictType.productUnavailable;
    }
    return ConflictType.serverError;
  }
}

/// One offline POS sale waiting to be synced or reviewed after a conflict.
/// `id` doubles as the checkout idempotency key (NFR-013), and `status`
/// transitions to `'failed'` with `lastError` instead of silently deleting
/// the sale when the server returns a 4xx/5xx error (F-04).
class PendingSale {
  PendingSale({
    required this.id,
    required this.items,
    required this.payments,
    required this.deviceId,
    required this.createdAt,
    this.tenantId,
    this.userId,
    this.discount,
    this.customerPhone,
    this.elevationToken,
    this.netPaidPaisa,
    this.status = 'pending',
    this.lastError,
    this.attempts = 0,
  });

  final String id;
  final List<Map<String, dynamic>> items; // {variantId, qty, unitPricePaisa, name, sku}
  final List<Map<String, dynamic>> payments;
  final String deviceId;
  final String createdAt;
  final String? tenantId;
  final String? userId;
  final Map<String, dynamic>? discount; // {type, value}
  String? customerPhone;
  String? elevationToken;
  /// mob-10: net amount actually applied to the sale at charge time (tendered
  /// minus change). Null for legacy rows — callers fall back to the tendered
  /// payment sum, which overstates collected cash by the change already given.
  int? netPaidPaisa;
  String status; // 'pending' | 'failed'
  String? lastError;
  int attempts;

  Map<String, dynamic> toJson() => {
        'id': id,
        'items': items,
        'payments': payments,
        'deviceId': deviceId,
        'createdAt': createdAt,
        'tenantId': tenantId,
        'userId': userId,
        'discount': discount,
        'customerPhone': customerPhone,
        'elevationToken': elevationToken,
        'netPaidPaisa': netPaidPaisa,
        'status': status,
        'lastError': lastError,
        'attempts': attempts,
      };

  factory PendingSale.fromJson(Map<String, dynamic> j) => PendingSale(
        id: j['id'] as String,
        items: (j['items'] as List<dynamic>)
            .map((e) => Map<String, dynamic>.from(e as Map))
            .toList(),
        payments: (j['payments'] as List<dynamic>)
            .map((e) => Map<String, dynamic>.from(e as Map))
            .toList(),
        deviceId: j['deviceId'] as String,
        createdAt: j['createdAt'] as String,
        tenantId: j['tenantId'] as String?,
        userId: j['userId'] as String?,
        discount: j['discount'] == null
            ? null
            : Map<String, dynamic>.from(j['discount'] as Map),
        customerPhone: j['customerPhone'] as String?,
        elevationToken: j['elevationToken'] as String?,
        netPaidPaisa: (j['netPaidPaisa'] as num?)?.toInt(),
        status: (j['status'] as String?) ?? 'pending',
        lastError: j['lastError'] as String?,
        attempts: (j['attempts'] as num?)?.toInt() ?? 0,
      );
}

extension PendingSaleConflict on PendingSale {
  ConflictType get conflictType => ConflictType.fromError(lastError);

  String? get conflictingSku {
    if (lastError == null) return null;
    final match = RegExp(r'for ([A-Za-z0-9_-]+)').firstMatch(lastError!);
    if (match != null) return match.group(1);
    final match2 = RegExp(r'([A-Za-z0-9_-]+) has \d+ in stock').firstMatch(lastError!);
    return match2?.group(1);
  }

  int get totalAmountPaisa {
    return items.fold<int>(
      0,
      (sum, i) => sum + (((i['qty'] ?? 1) as num).toInt() * ((i['unitPricePaisa'] ?? 0) as num).toInt()),
    );
  }

  int get paidAmountPaisa {
    return payments.fold<int>(
      0,
      (sum, p) => sum + (((p['amountPaisa'] ?? 0) as num).toInt()),
    );
  }

  /// mob-10: the amount actually applied to the sale (tendered minus change).
  /// Legacy rows predate this field and fall back to the tendered sum.
  int get netPaidOrTendered => netPaidPaisa ?? paidAmountPaisa;

  /// Cash already handed back to the customer before the sale was queued.
  int get changeDuePaisa {
    final diff = paidAmountPaisa - netPaidOrTendered;
    return diff > 0 ? diff : 0;
  }
}

class PendingSalesStore extends ChangeNotifier {
  static const _prefsKey = 'pendingSales';

  /// AUD-C1-031: where a copy of the raw queue blob is kept when corrupted
  /// rows are dropped during [load]. The next [_persist] rewrites
  /// [_prefsKey] from the surviving rows only, so this salvage copy is the
  /// only remaining trace of the dropped sales (money already collected).
  /// It is intentionally never cleared automatically.
  static const corruptSalvageKey = 'pendingSalesCorrupt';
  List<PendingSale> _items = [];

  /// AUD-C1-031: number of unreadable rows dropped by the most recent [load].
  /// Zero when every row parsed; at least one when the whole blob was
  /// unreadable. Drives the POS warning banner.
  int _corruptRowsDropped = 0;
  int get corruptRowsDropped => _corruptRowsDropped;
  bool get hasCorruptSalvage => _corruptRowsDropped > 0;
  bool _syncing = false;

  /// AUD-C4-021: number of dead-letter resolution dialogs currently open. The
  /// home-shell background sync timer pauses while any is open so a retry
  /// cannot commit the very sale the cashier is reviewing/editing underneath
  /// the dialog (that race used to turn a correction into a silent no-op).
  int _resolutionDialogs = 0;
  bool get resolutionDialogOpen => _resolutionDialogs > 0;

  void beginResolutionDialog() {
    _resolutionDialogs += 1;
    notifyListeners();
  }

  void endResolutionDialog() {
    if (_resolutionDialogs > 0) _resolutionDialogs -= 1;
    notifyListeners();
  }

  /// PERF-014: whether the most recent sync attempt reached the server at
  /// all (network-level failures = false). The home shell reads this after
  /// each syncNow() to walk its retry timer up/down the backoff ladder.
  bool lastAttemptReachedServer = true;

  List<PendingSale> get items => List.unmodifiable(
        _items.where((s) => s.tenantId == null || s.tenantId == api.tenantId),
      );
  int get pendingCount => items.where((s) => s.status == 'pending').length;
  int get failedCount => items.where((s) => s.status == 'failed').length;
  bool get syncing => _syncing;

  Future<void> load() async {
    _corruptRowsDropped = 0;
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(_prefsKey);
      if (raw == null || raw.isEmpty) {
        _items = [];
        notifyListeners();
        return;
      }
      dynamic decoded;
      try {
        decoded = jsonDecode(raw);
      } catch (_) {
        decoded = null;
      }
      if (decoded is! List) {
        // The blob is not even a JSON array. Salvage the raw string before
        // anything can overwrite it and keep the queue empty.
        await _salvage(prefs, raw);
        _items = [];
        _corruptRowsDropped = 1;
        notifyListeners();
        return;
      }
      // AUD-C1-031: parse rows one-by-one so malformed rows (an interrupted
      // prefs write, disk corruption, or schema drift after an app update)
      // cannot discard the whole queue. Valid sales survive; the raw blob is
      // copied to the salvage key before the next _persist can overwrite it.
      final valid = <PendingSale>[];
      var dropped = 0;
      for (final row in decoded) {
        try {
          valid.add(PendingSale.fromJson(
              Map<String, dynamic>.from(row as Map)));
        } catch (_) {
          dropped += 1;
        }
      }
      _items = valid;
      _corruptRowsDropped = dropped;
      if (dropped > 0) {
        await _salvage(prefs, raw);
      }
      notifyListeners();
    } catch (_) {
      // Never let a boot-time storage failure crash the app; keep whatever
      // was already loaded rather than silently emptying the queue.
    }
  }

  /// Copies the unreadable queue blob to [corruptSalvageKey] once. An existing
  /// salvage copy is preserved (never overwritten by a later boot) so the
  /// earliest unreviewed corruption is not lost.
  Future<void> _salvage(SharedPreferences prefs, String raw) async {
    try {
      final existing = prefs.getString(corruptSalvageKey);
      if (existing == null || existing.isEmpty) {
        await prefs.setString(corruptSalvageKey, raw);
      }
      await prefs.setInt(
        'pendingSalesCorruptAt',
        DateTime.now().millisecondsSinceEpoch,
      );
    } catch (_) {
      // Best-effort salvage; never block boot.
    }
  }

  Future<void> clear() async {
    _items = [];
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove(_prefsKey);
    notifyListeners();
  }

  Future<void> enqueue({
    required String id,
    required List<Map<String, dynamic>> items,
    required List<Map<String, dynamic>> payments,
    Map<String, dynamic>? discount,
    String? customerPhone,
    String? elevationToken,
    int? netPaidPaisa,
  }) async {
    _items.removeWhere((s) => s.id == id);
    _items.add(PendingSale(
      id: id,
      items: items,
      payments: payments,
      deviceId: 'flutter-pos',
      createdAt: DateTime.now().toIso8601String(),
      tenantId: api.tenantId,
      userId: api.userId,
      discount: discount,
      customerPhone: customerPhone,
      elevationToken: elevationToken,
      netPaidPaisa: netPaidPaisa,
      status: 'pending',
    ));
    await _persist();
    notifyListeners();
  }

  Future<void> discardSale(String id) async {
    _items.removeWhere((s) => s.id == id);
    await _persist();
    notifyListeners();
  }

  /// AUD-C4-021: returns false when the sale is no longer in the queue (a
  /// background sync committed it while the discard dialog was open) so the
  /// caller can surface an error instead of reporting a false success.
  Future<bool> discardSaleWithAudit(String id, {required String reason}) async {
    final idx = _items.indexWhere((s) => s.id == id);
    if (idx != -1) {
      final sale = _items[idx];
      try {
        final prefs = await SharedPreferences.getInstance();
        final raw = prefs.getString('offlineSaleAuditLog') ?? '[]';
        final list = (jsonDecode(raw) as List<dynamic>).cast<Map<String, dynamic>>();
        list.add({
          'saleId': sale.id,
          'reason': reason,
          'totalPaisa': sale.totalAmountPaisa,
          'paidPaisa': sale.paidAmountPaisa,
          'discardedAt': DateTime.now().toIso8601String(),
        });
        await prefs.setString('offlineSaleAuditLog', jsonEncode(list));
      } catch (_) {
        // Best-effort audit logging
      }
      _items.removeAt(idx);
      await _persist();
      notifyListeners();
      return true;
    }
    return false;
  }

  /// AUD-C4-021: returns false when the sale is no longer in the queue (a
  /// background sync committed it while the Modify Items dialog was open), so
  /// the caller keeps the dialog open and shows an error rather than claiming
  /// the edit was applied.
  Future<bool> updateSaleItems(
    String id, {
    required List<Map<String, dynamic>> items,
    required List<Map<String, dynamic>> payments,
    int? netPaidPaisa,
  }) async {
    final idx = _items.indexWhere((s) => s.id == id);
    if (idx != -1) {
      final old = _items[idx];
      // AUD-C2-020: the edited sale records a NEW net (what the cashier will
      // actually collect against the modified items), not the stale net from
      // the original charge. When the caller does not supply it, fall back to
      // the edited payment sum — never carry the old value forward (it would
      // make the same sale display one net but replay against another).
      final effectiveNetPaidPaisa = netPaidPaisa ??
          payments.fold<int>(
            0,
            (sum, p) => sum + (((p['amountPaisa'] ?? 0) as num).toInt()),
          );
      _items[idx] = PendingSale(
        id: old.id,
        items: items,
        payments: payments,
        deviceId: old.deviceId,
        createdAt: old.createdAt,
        tenantId: old.tenantId,
        userId: old.userId,
        discount: old.discount,
        customerPhone: old.customerPhone,
        elevationToken: old.elevationToken,
        netPaidPaisa: effectiveNetPaidPaisa,
        status: 'pending',
        lastError: null,
        attempts: 0,
      );
      await _persist();
      notifyListeners();
      return true;
    }
    return false;
  }

  Future<void> retrySale(String id, {String? elevationToken}) async {
    for (final s in _items) {
      if (s.id == id) {
        s.status = 'pending';
        s.lastError = null;
        if (elevationToken != null && elevationToken.isNotEmpty) {
          s.elevationToken = elevationToken;
        }
      }
    }
    await _persist();
    notifyListeners();
    await syncNow();
  }

  /// Replay queued sales that are in `pending` state for the active tenant.
  /// F-04: On `ApiException`, mark the sale as `failed` and record `lastError`
  /// instead of deleting the sale from storage!
  Future<int> syncNow() async {
    if (_syncing || _items.isEmpty) return items.length;
    _syncing = true;
    lastAttemptReachedServer = true;
    notifyListeners();
    try {
      // mob-04: 'Sync All' also retries business-failed sales — the idempotency
      // probe above makes retries safe (a committed sale is confirmed, never
      // double-submitted).
      final candidates = _items
          .where((s) =>
              (s.status == 'pending' || s.status == 'failed') &&
              (s.tenantId == null || s.tenantId == api.tenantId))
          .toList();
      for (final sale in candidates) {
        final extraAuth = <String, String>{};
        if (api.accessToken == null || api.accessToken!.isEmpty) {
          if (sale.tenantId != null) extraAuth['X-Dev-Tenant-Id'] = sale.tenantId!;
          if (sale.userId != null) extraAuth['X-Dev-User-Id'] = sale.userId!;
        }
        try {
          // mob-03 / 0.19: the previous attempt may have committed server-side
          // even though its response never reached this device. Probe the
          // stored idempotency record BEFORE rebuilding a new cart so a
          // committed sale is confirmed instead of re-submitted (which used
          // to fail forever with 409 IDEMPOTENCY_KEY_REUSED).
          try {
            final probe = await api.probeCheckoutIdempotency(sale.id, extra: extraAuth);
            if (probe.completed && probe.receipt != null) {
              // Already recorded server-side; confirm locally and drop.
              _items.removeWhere((s) => s.id == sale.id);
              continue;
            }
            if (probe.inProgress) {
              // Another checkout owns this key right now; retry next cycle.
              continue;
            }
          } on ApiException {
            // Probe endpoint rejected (old server / auth hiccup): fall through
            // to the normal attempt below.
          } catch (_) {
            // Probe unreachable: the network is down and the normal attempt
            // below would fail the same way. Keep pending and stop this cycle.
            lastAttemptReachedServer = false;
            break;
          }
          // PERF-014: replay through the atomic single-call checkout — one
          // request per sale instead of create-cart + N item POSTs, and no
          // abandoned 'open' cart row on a mid-sequence failure. Note: a
          // same-payload retry after a lost response may 409
          // IDEMPOTENCY_KEY_REUSED (the direct checkout hash differs from
          // the legacy cart-path hash), so the probe above and the fallback
          // below remain the committed-sale guarantee.
          await api.directCheckout(
            payload: {
              'device_id': sale.deviceId,
              'items': sale.items
                  .map((i) => {'variantId': i['variantId'], 'qty': i['qty']})
                  .toList(),
              if (sale.discount != null) 'discount': sale.discount,
              if (sale.customerPhone != null && sale.customerPhone!.isNotEmpty)
                'customer': {'phone': sale.customerPhone},
              'payments': sale.payments,
            },
            idempotencyKey: sale.id,
            extra: {
              ...extraAuth,
              if (sale.elevationToken != null && sale.elevationToken!.isNotEmpty)
                'X-Elevation-Token': sale.elevationToken!,
            },
          );
          _items.removeWhere((s) => s.id == sale.id);
        } on ApiException catch (e) {
          if (e.code == 'IDEMPOTENCY_KEY_REUSED') {
            // A replay stored before the cartId hash fix mismatches the new
            // hash. The probe is hash-agnostic: ask the server whether the
            // sale actually committed before failing it.
            try {
              final probe = await api.probeCheckoutIdempotency(sale.id, extra: extraAuth);
              if (probe.completed && probe.receipt != null) {
                _items.removeWhere((s) => s.id == sale.id);
                continue;
              }
            } catch (_) {
              // Probe failed: fall through and mark failed as before.
            }
          }
          // mob-04: transient server-side failures (5xx, auth, throttling)
          // keep the sale pending so the next sync cycle retries it; only
          // business 4xx conflicts become a permanent 'failed' sale for the
          // dead-letter resolution UI.
          // AUD-C4-022: PIN_REQUIRED is NOT transient. The elevation token the
          // sale carries was consumed by the discount apply before checkout
          // ran, so every replay fails the same 403 forever. Treat it as a
          // business conflict so it surfaces in the dead-letter dialog and the
          // cashier can re-verify the PIN.
          final pinRequired = e.code == 'PIN_REQUIRED';
          final transient = !pinRequired &&
              e.statusCode != null &&
              (e.statusCode! >= 500 ||
                  e.statusCode == 401 ||
                  e.statusCode == 403 ||
                  e.statusCode == 429);
          if (transient) {
            sale.status = 'pending';
            sale.lastError = e.code != null ? '${e.code}: ${e.message}' : e.message;
            sale.attempts += 1;
            continue;
          }
          // F-04: Preserve failed sale for staff review & resolution instead of dropping it!
          sale.status = 'failed';
          sale.lastError = e.code != null ? '${e.code}: ${e.message}' : e.message;
          sale.attempts += 1;
          // AUD-C4-022 + AUD-C5-005: drop the burned single-use token on ANY
          // business-conflict failure (not just PIN_REQUIRED). The server
          // may consume the elevation BEFORE a later conflict surfaces, so a
          // token preserved on a failed sale can never be trusted for a
          // retry; a fresh elevation is required either way.
          sale.elevationToken = null;
        } catch (_) {
          // Network-level failure: API still unreachable; keep as pending.
          lastAttemptReachedServer = false;
          break;
        }
      }
      await _persist();
    } finally {
      _syncing = false;
      notifyListeners();
    }
    return _items.length;
  }

  Future<void> _persist() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(
        _prefsKey,
        jsonEncode(_items.map((s) => s.toJson()).toList()),
      );
    } catch (_) {
      // Best effort
    }
  }
}

/// PERF-014: retry-delay ladder for the home-shell sync timer. Starts at 15s
/// and doubles per consecutive network failure, capped at 5 minutes.
Duration syncBackoff(int consecutiveFailures) {
  var seconds = 15;
  for (var i = 0; i < consecutiveFailures && seconds < 300; i++) {
    seconds *= 2;
  }
  return Duration(seconds: seconds > 300 ? 300 : seconds);
}

final PendingSalesStore pendingSales = PendingSalesStore();
