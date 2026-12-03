import 'dart:convert';
import 'dart:math';

import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'api.dart';

/// SYS5-MOB-005: per-install device id for pos_carts and offline replay
/// payloads. Generated once on first run (a random UUID) and persisted in
/// SharedPreferences, so every install reports its own id instead of the old
/// shared 'flutter-pos' sentinel. A device id is not itself a secret; prefs
/// (not secure storage) is sufficient and survives uninstall-restore flows.
const _deviceIdPrefsKey = 'posDeviceInstallId';
String? _cachedDeviceId;

String _newDeviceId() {
  final r = Random();
  final bytes = List<int>.generate(16, (_) => r.nextInt(256));
  bytes[6] = (bytes[6] & 0x0F) | 0x40;
  bytes[8] = (bytes[8] & 0x3F) | 0x80;
  final hex = bytes.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
  return '${hex.substring(0, 8)}-${hex.substring(8, 12)}-'
      '${hex.substring(12, 16)}-${hex.substring(16, 20)}-${hex.substring(20)}';
}

/// The install's stable device id: the persisted value, or a fresh UUID
/// generated and persisted on first run.
Future<String> resolveDeviceId() async {
  final cached = _cachedDeviceId;
  if (cached != null) return cached;
  final prefs = await SharedPreferences.getInstance();
  var id = prefs.getString(_deviceIdPrefsKey);
  if (id == null || id.isEmpty) {
    id = _newDeviceId();
    await prefs.setString(_deviceIdPrefsKey, id);
  }
  _cachedDeviceId = id;
  return id;
}

/// Test hook: drop the cached id so [resolveDeviceId] re-reads storage.
@visibleForTesting
void resetDeviceIdCache() {
  _cachedDeviceId = null;
}

enum ConflictType {
  stockInsufficient,
  pinRequired,
  productUnavailable,
  priceChanged,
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
    // SYS-MOB-001 / SYS-MOB-007: a server-side price/tax change between queue
    // time and replay. INVALID_PAYMENT (tendered < new total) and the explicit
    // PRICE_CHANGED mismatch marker both map here so the cashier gets a
    // price-change diagnosis instead of a generic "server error".
    if (error.contains('PRICE_CHANGED') ||
        error.contains('INVALID_PAYMENT') ||
        error.toLowerCase().contains('price changed')) {
      return ConflictType.priceChanged;
    }
    return ConflictType.serverError;
  }
}

/// SYS-TST-011: the exact POST /pos/checkout replay payload the API's
/// SingleCheckoutDto expects. Extracted so the golden contract test
/// (test/offline_checkout_payload_golden_test.dart) pins the serialized shape
/// on the mobile side. The server deliberately re-resolves price/tax/stock
/// from variantId+qty — unitPricePaisa must NOT be sent.
Map<String, dynamic> buildCheckoutReplayPayload(PendingSale sale) => {
      'device_id': sale.deviceId,
      'items': sale.items
          .map((i) => {'variantId': i['variantId'], 'qty': i['qty']})
          .toList(),
      if (sale.discount != null) 'discount': sale.discount,
      if (sale.customerPhone != null && sale.customerPhone!.isNotEmpty)
        'customer': {'phone': sale.customerPhone},
      'payments': sale.payments,
    };

/// SYS4-MOB-003: derive the offline discount payload (the DiscountDto
/// `{type, value}` shape) from the EXACT integer amount-discount paisa, not
/// `percentValue * 100`. A comma-formatted amount discount (e.g. '1,500')
/// double-parses to 0, so deriving from the double would silently drop a
/// discount the display and online charge both applied.
Map<String, dynamic>? buildOfflineDiscount(
  String type,
  double percentValue,
  int amountPaisa,
) {
  if (type == 'percent') {
    return percentValue > 0 ? {'type': type, 'value': percentValue.round()} : null;
  }
  return amountPaisa > 0 ? {'type': type, 'value': amountPaisa} : null;
}

/// SYS-MOB-001: the committed total from a checkout response/receipt.
/// Prefers the explicit top-level `total_paisa` the API adds for offline
/// reconciliation, falling back to the canonical nested `order.totalPaisa`
/// (older servers, stored cart-path receipts). Null when absent.
int? committedCheckoutTotal(dynamic co) {
  if (co is! Map) return null;
  if (co['total_paisa'] is num) return (co['total_paisa'] as num).toInt();
  final order = co['order'];
  if (order is Map && order['totalPaisa'] is num) {
    return (order['totalPaisa'] as num).toInt();
  }
  return null;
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
  /// SYS5-MOB-004: mutable so [_applySecrets] can restore the value from
  /// secure storage after a load.
  String? userId;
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

  /// SYS5-MOB-004: the persisted row carries only non-secret sale data.
  /// `userId`/`customerPhone` live in platform secure storage (Keystore/
  /// Keychain, see PendingSalesStore._persistSecrets) and `elevationToken` is
  /// a single-use credential that is NEVER persisted — a replay after restart
  /// re-prompts the Manager PIN. fromJson still reads a legacy row's plaintext
  /// userId/customerPhone so an upgrade migrates them on the next persist.
  Map<String, dynamic> toJson() => {
        'id': id,
        'items': items,
        'payments': payments,
        'deviceId': deviceId,
        'createdAt': createdAt,
        'tenantId': tenantId,
        'discount': discount,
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
        // SYS5-MOB-004: read a legacy row's plaintext secrets so they migrate
        // to secure storage on the next persist; a persisted elevation token
        // is deliberately ignored (single-use — replay re-prompts the PIN).
        customerPhone: j['customerPhone'] as String?,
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

  /// SYS5-MOB-004: sale secrets (customer phone, user id) live in platform
  /// secure storage under this key as a JSON map {saleId: {phone/userId}}.
  /// The plaintext SharedPreferences blob under [_prefsKey] carries only the
  /// non-secret rows; the single-use manager elevation token is never
  /// persisted at all (kept in memory, re-prompted on replay after restart).
  static const _secretsKey = 'pendingSalesSecrets';
  static const _secureStorage = FlutterSecureStorage();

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
      await _applySecrets(valid);
      notifyListeners();
    } catch (_) {
      // Never let a boot-time storage failure crash the app; keep whatever
      // was already loaded rather than silently emptying the queue.
    }
  }

  /// Copies the unreadable queue blob to [corruptSalvageKey] once. An existing
  /// salvage copy is preserved (never overwritten by a later boot) so the
  /// earliest unreviewed corruption is not lost. SYS5-MOB-004: sensitive
  /// fields (customer phone, user id, elevation token) are stripped from the
  /// copy first — the plaintext prefs audit trail keeps the money trail but
  /// never the PII. A blob that cannot even be parsed stays verbatim.
  Future<void> _salvage(SharedPreferences prefs, String raw) async {
    try {
      final existing = prefs.getString(corruptSalvageKey);
      if (existing == null || existing.isEmpty) {
        await prefs.setString(corruptSalvageKey, _stripSensitiveFields(raw));
      }
      await prefs.setInt(
        'pendingSalesCorruptAt',
        DateTime.now().millisecondsSinceEpoch,
      );
    } catch (_) {
      // Best-effort salvage; never block boot.
    }
  }

  /// Removes customerPhone/userId/elevationToken from every row of a
  /// parseable queue blob. Returns the input unchanged when it is not a JSON
  /// list (nothing identifiable to strip).
  static String _stripSensitiveFields(String raw) {
    try {
      final decoded = jsonDecode(raw);
      if (decoded is! List) return raw;
      return jsonEncode(decoded.map((row) {
        if (row is! Map) return row;
        final copy = Map<String, dynamic>.from(row);
        copy.remove('customerPhone');
        copy.remove('userId');
        copy.remove('elevationToken');
        return copy;
      }).toList());
    } catch (_) {
      return raw;
    }
  }

  /// SYS5-MOB-004: merge secure-storage secrets back into loaded rows. Only
  /// fills fields the row does not already carry (a legacy plaintext value
  /// survives until the next persist migrates it into secure storage).
  Future<void> _applySecrets(List<PendingSale> rows) async {
    String? raw;
    try {
      raw = await _secureStorage.read(key: _secretsKey);
    } catch (_) {
      return; // secure storage unavailable — rows load without their secrets
    }
    if (raw == null || raw.isEmpty) return;
    try {
      final decoded = jsonDecode(raw);
      if (decoded is! Map) return;
      for (final row in rows) {
        final entry = decoded[row.id];
        if (entry is! Map) continue;
        final phone = entry['customerPhone'];
        if (row.customerPhone == null && phone is String) {
          row.customerPhone = phone;
        }
        final userId = entry['userId'];
        if (row.userId == null && userId is String) {
          row.userId = userId;
        }
      }
    } catch (_) {
      // Unreadable secrets map: rows still load (phone/userId absent).
    }
  }

  /// SYS5-MOB-004: write the current rows' secrets (customer phone, user id)
  /// to platform secure storage. An empty map removes the key so discarded or
  /// synced sales leave no orphaned PII behind. Failures keep the secret in
  /// memory only — the prefs blob already omits it, so nothing leaks.
  Future<void> _persistSecrets() async {
    final secrets = <String, Map<String, String>>{};
    for (final s in _items) {
      final entry = <String, String>{};
      if (s.userId != null) entry['userId'] = s.userId!;
      if (s.customerPhone != null) entry['customerPhone'] = s.customerPhone!;
      if (entry.isNotEmpty) secrets[s.id] = entry;
    }
    try {
      if (secrets.isEmpty) {
        await _secureStorage.delete(key: _secretsKey);
      } else {
        await _secureStorage.write(
            key: _secretsKey, value: jsonEncode(secrets));
      }
    } catch (_) {
      // Best effort; see above.
    }
  }

  Future<void> clear() async {
    _items = [];
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove(_prefsKey);
    try {
      await _secureStorage.delete(key: _secretsKey);
    } catch (_) {
      // Best effort; never block clearing the in-memory queue.
    }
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
      // SYS5-MOB-005: the per-install device id, not the shared sentinel.
      deviceId: await resolveDeviceId(),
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
  ///
  /// SYS4-MOB-001: [customerPhone] corrects a stranded phone that the API
  /// would reject at replay time. `null` keeps the existing value; a
  /// (possibly empty) string replaces it — an empty string clears the phone.
  Future<bool> updateSaleItems(
    String id, {
    required List<Map<String, dynamic>> items,
    required List<Map<String, dynamic>> payments,
    int? netPaidPaisa,
    String? customerPhone,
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
      final effectivePhone = customerPhone == null
          ? old.customerPhone
          : (customerPhone.trim().isEmpty ? null : customerPhone.trim());
      _items[idx] = PendingSale(
        id: old.id,
        items: items,
        payments: payments,
        deviceId: old.deviceId,
        createdAt: old.createdAt,
        tenantId: old.tenantId,
        userId: old.userId,
        discount: old.discount,
        customerPhone: effectivePhone,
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

  /// SYS-MOB-001: compare the total the server committed against the cash
  /// actually collected. Returns true when the sale was flagged as a
  /// priceChanged conflict (the caller must keep it in the queue for staff
  /// reconciliation); false when the totals agree or no total was reported
  /// (an older server).
  bool _reconcileCommittedTotal(PendingSale sale, dynamic checkoutResult) {
    // Legacy rows (queued before netPaidPaisa existed) only store the TENDERED
    // sum, which includes change already handed back — comparing it would flag
    // every normal change sale as a price change. Only reconcile sales whose
    // true net applied amount was recorded at charge time.
    final collected = sale.netPaidPaisa;
    if (collected == null) return false;
    final committed = committedCheckoutTotal(checkoutResult);
    if (committed == null || committed == collected) return false;
    sale.status = 'failed';
    sale.lastError =
        'PRICE_CHANGED: committed $committed paisa vs collected $collected paisa';
    sale.attempts += 1;
    sale.elevationToken = null;
    return true;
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
      // SYS-MOB-001: a priceChanged entry was already COMMITTED server-side at
      // a total different from the cash collected. Replaying it would either
      // re-submit a committed key (the probe would silently drop it) or price
      // it again; it must stay visible for staff reconciliation/discard, so it
      // is excluded from the automatic sync candidates.
      final candidates = _items
          .where((s) =>
              (s.status == 'pending' || s.status == 'failed') &&
              s.conflictType != ConflictType.priceChanged &&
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
              // Already recorded server-side; reconcile the committed total
              // before confirming (SYS-MOB-001) — a response-lost checkout is
              // held to the same price-drift rule as a fresh replay.
              if (_reconcileCommittedTotal(sale, probe.receipt)) continue;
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
          final co = await api.directCheckout(
            payload: buildCheckoutReplayPayload(sale),
            idempotencyKey: sale.id,
            extra: {
              ...extraAuth,
              if (sale.elevationToken != null && sale.elevationToken!.isNotEmpty)
                'X-Elevation-Token': sale.elevationToken!,
            },
          );
          // SYS-MOB-001: reconcile the cash actually applied against the total
          // the server COMMITTED. The server re-prices from current data, so a
          // price/tax change during the offline window can commit at a
          // different total: a price drop silently books the difference as
          // change the customer never received, and a price rise is rejected
          // earlier with INVALID_PAYMENT. Never drop such a sale silently —
          // flag it for staff reconciliation instead.
          if (_reconcileCommittedTotal(sale, co)) continue;
          _items.removeWhere((s) => s.id == sale.id);
        } on ApiException catch (e) {
          if (e.code == 'IDEMPOTENCY_KEY_REUSED') {
            // A replay stored before the cartId hash fix mismatches the new
            // hash. The probe is hash-agnostic: ask the server whether the
            // sale actually committed before failing it.
            try {
              final probe = await api.probeCheckoutIdempotency(sale.id, extra: extraAuth);
              if (probe.completed && probe.receipt != null) {
                if (_reconcileCommittedTotal(sale, probe.receipt)) continue;
                _items.removeWhere((s) => s.id == sale.id);
                continue;
              }
            } catch (_) {
              // Probe failed: fall through and mark failed as before.
            }
          }
          // mob-04 + SYS-MOB-007: classify by error semantics, not HTTP status
          // alone. Only 5xx (degraded API), 401 (re-auth-able session) and 429
          // (throttling) are transient and stay pending for the next cycle.
          // A 403 is a PERMANENT business rejection: PIN_REQUIRED (the token
          // was consumed before checkout), TENANT_UNAVAILABLE (tenant
          // suspended/deleted), FORBIDDEN, ... Replaying it forever leaves the
          // sale invisible as a generic queued row; marking it failed surfaces
          // the reason and the resolution UI.
          final transient = e.statusCode != null &&
              (e.statusCode! >= 500 ||
                  e.statusCode == 401 ||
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
      // SYS5-MOB-004: toJson() emits only non-secret fields; the secrets
      // (customer phone, user id) go to secure storage separately.
      await prefs.setString(
        _prefsKey,
        jsonEncode(_items.map((s) => s.toJson()).toList()),
      );
      await _persistSecrets();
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
