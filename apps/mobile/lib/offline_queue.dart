import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'api.dart';

/// One offline POS sale waiting to be synced. `id` doubles as the checkout
/// idempotency key, so retries that actually reached the server return the
/// SAME order instead of double-selling (NFR-013).
class PendingSale {
  PendingSale({
    required this.id,
    required this.items,
    required this.payments,
    required this.deviceId,
    required this.createdAt,
    this.discount,
    this.customerPhone,
  });

  final String id;
  final List<Map<String, dynamic>> items; // {variantId, qty}
  final List<Map<String, dynamic>> payments;
  final String deviceId;
  final String createdAt;
  final Map<String, dynamic>? discount; // {type, value}
  final String? customerPhone;

  Map<String, dynamic> toJson() => {
        'id': id,
        'items': items,
        'payments': payments,
        'deviceId': deviceId,
        'createdAt': createdAt,
        'discount': discount,
        'customerPhone': customerPhone,
      };

  factory PendingSale.fromJson(Map<String, dynamic> j) => PendingSale(
        id: j['id'] as String,
        items: (j['items'] as List<dynamic>).map((e) => Map<String, dynamic>.from(e as Map)).toList(),
        payments: (j['payments'] as List<dynamic>).map((e) => Map<String, dynamic>.from(e as Map)).toList(),
        deviceId: j['deviceId'] as String,
        createdAt: j['createdAt'] as String,
        discount: j['discount'] == null ? null : Map<String, dynamic>.from(j['discount'] as Map),
        customerPhone: j['customerPhone'] as String?,
      );
}

/// Local queue for sales made while the API is unreachable. Sales replay with
/// their original idempotency key once the API is back (auto-retried every
/// 15 s and on app start). Backed by shared_preferences, so queued sales
/// survive force-stops and relaunches.
class PendingSalesStore extends ChangeNotifier {
  static const _prefsKey = 'pendingSales';
  List<PendingSale> _items = [];
  bool _syncing = false;

  List<PendingSale> get items => List.unmodifiable(_items);
  bool get syncing => _syncing;

  Future<void> load() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(_prefsKey);
      if (raw != null) {
        _items = (jsonDecode(raw) as List<dynamic>)
            .map((e) => PendingSale.fromJson(Map<String, dynamic>.from(e as Map)))
            .toList();
        notifyListeners();
      }
    } catch (_) {
      // Corrupt queue is better dropped than crash-looping.
    }
  }

  Future<void> enqueue({
    required String id,
    required List<Map<String, dynamic>> items,
    required List<Map<String, dynamic>> payments,
    Map<String, dynamic>? discount,
    String? customerPhone,
  }) async {
    _items.add(PendingSale(
      id: id,
      items: items,
      payments: payments,
      deviceId: 'flutter-pos',
      createdAt: DateTime.now().toIso8601String(),
      discount: discount,
      customerPhone: customerPhone,
    ));
    await _persist();
    notifyListeners();
  }

  /// Replay queued sales; returns how many remain. Stops at the first
  /// network-level failure (API still down). Sales the API rejects as bad
  /// requests are dropped so they can't wedge the queue.
  Future<int> syncNow() async {
    if (_syncing || _items.isEmpty) return _items.length;
    _syncing = true;
    notifyListeners();
    try {
      final pending = List<PendingSale>.from(_items);
      for (final sale in pending) {
        try {
          final cartRes = await api.post('/pos/carts', {'device_id': sale.deviceId});
          final cartId = cartRes['id'] as String;
          for (final item in sale.items) {
            await api.post('/pos/carts/$cartId/items', item);
          }
          if (sale.discount != null) {
            await api.post('/pos/carts/$cartId/discount', sale.discount!);
          }
          if (sale.customerPhone != null && sale.customerPhone!.isNotEmpty) {
            await api.post('/pos/carts/$cartId/customer', {'phone': sale.customerPhone});
          }
          await api.post(
            '/pos/carts/$cartId/checkout',
            {'payments': sale.payments},
            extra: {'Idempotency-Key': sale.id},
          );
          _items.removeWhere((s) => s.id == sale.id);
        } on ApiException {
          // Server understands the request but rejects it (e.g. out of
          // stock, PIN required) — drop it rather than wedge the queue.
          _items.removeWhere((s) => s.id == sale.id);
        } catch (_) {
          // Network-level failure: the API is still unreachable.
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
      await prefs.setString(_prefsKey, jsonEncode(_items.map((s) => s.toJson()).toList()));
    } catch (_) {
      // Best effort — queue still lives in memory for this session.
    }
  }
}

final PendingSalesStore pendingSales = PendingSalesStore();
