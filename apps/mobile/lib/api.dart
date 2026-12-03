import 'dart:convert';
import 'dart:math';

import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import 'models.dart';
import 'tax.dart';

/// API client supporting Bearer JWT authentication (with refresh token)
/// and optional dev identity headers when running against a local dev server.
class ApiClient {
  ApiClient({http.Client? client}) {
    _client = client;
  }

  static const Duration requestTimeout = Duration(seconds: 15);

  /// cs-08: upper bound for the offline catalog cache (browsed pages are
  /// unioned into it, so it must not grow without limit).
  static const int kMaxCachedCatalog = 200;

  /// SYS2-MOB-002: freshness window for the tenant tax classes that drive the
  /// displayed POS totals. Longer than [tabRefreshWindow]: tax config edits
  /// are rare and each refresh is a network hop, but an unbounded session
  /// cache let a mid-session rate edit drift the displayed total from the
  /// server's checkout re-price.
  static const Duration taxClassesRefreshWindow = Duration(minutes: 5);

  http.Client? _client;
  http.Client get client => _client ??= http.Client();
  set client(http.Client? c) => _client = c;

  // SYS5-MOB-001: the backend origin is embedded at BUILD time via
  // --dart-define=CLOTHHUB_API_BASE_URL=<origin>/api/v1 (the dev build command
  // passes the cloudflared quick tunnel). Without the define the app talks to
  // PRODUCTION. The persisted base-URL restore was removed — the app always
  // talks to the build-time origin; a saved session only restores the
  // tokens/identity.
  static const String defaultApiBaseUrl = String.fromEnvironment(
    'CLOTHHUB_API_BASE_URL',
    defaultValue: 'https://api.clothhub.pk/api/v1',
  );
  String baseUrl = defaultApiBaseUrl;
  // SYS5-MOB-002: no hardcoded dev/owner identity. These start EMPTY and are
  // only ever filled from a verified login response (or the debug-only dev
  // screen) — never a built-in owner fallback.
  String tenantId = '';
  String userId = '';
  String role = '';
  String? userPhone;
  String? accessToken;
  String? refreshToken;

  /// cs-01: tenant tax classes for POS display totals. Starts at the shared
  /// defaults; loadTaxClasses() replaces it with the tenant config (persisted
  /// per tenant so offline sales keep the same rates).
  List<TaxClassConfig> taxClasses = defaultTaxClasses;

  /// SYS2-MOB-002: when the last tax-class fetch succeeded/finished, and the
  /// tenant it belongs to (cleared implicitly on tenant switch by the tenant
  /// comparison). Throttles tab-activation refreshes to
  /// [taxClassesRefreshWindow].
  DateTime? _taxClassesRefreshedAt;
  String? _taxClassesRefreshedForTenant;

  /// mob-15: invoked once per dead session when a request hits a 401 that no
  /// refresh could rescue (the tokens are cleared by [tryRefreshToken]).
  /// The app root registers a handler that routes back to the login screen.
  /// The once-only latch is re-armed whenever a handler is (re)registered and
  /// whenever a fresh access token is persisted via [saveConnection].
  void Function()? _onSessionExpired;
  bool _sessionExpiredFired = false;
  void Function()? get onSessionExpired => _onSessionExpired;
  set onSessionExpired(void Function()? handler) {
    _onSessionExpired = handler;
    _sessionExpiredFired = false; // fresh app root: re-arm the redirect
  }

  void _notifySessionExpired() {
    if (_sessionExpiredFired) return;
    _sessionExpiredFired = true;
    _onSessionExpired?.call();
  }

  /// mob-15: re-arm the once-per-dead-session latch (called by the top-level
  /// [saveConnection] when a fresh access token makes the session live again).
  void rearmSessionExpired() {
    _sessionExpiredFired = false;
  }

  String get _catalogCacheKey => 'cachedCatalogProducts_$tenantId';
  String get _catalogSavedAtKey => 'cachedCatalogSavedAt_$tenantId';
  String get _taxClassesCacheKey => 'cachedTaxClasses_$tenantId';

  /// SYS-MOB-002: cleartext HTTP is allowed only where the platform's own
  /// network policy permits it — on a RELEASE Android build that is the strict
  /// main network security config whitelist (localhost + emulator host
  /// aliases); everywhere else loopback / RFC1918 / link-local. Plain http to
  /// any other host is rejected before a request leaves the device, so a
  /// release build can never silently send HTTP to a host the OS will block.
  void _assertCleartextAllowed() {
    final uri = Uri.tryParse(baseUrl);
    if (uri == null || uri.scheme.toLowerCase() != 'http') return;
    final host = uri.host;
    if (isCleartextAllowedForCurrentBuild(host)) return;
    final releaseAndroid = !kIsWeb &&
        kReleaseMode &&
        defaultTargetPlatform == TargetPlatform.android;
    throw ApiException(
      releaseAndroid
          ? 'CLEARTEXT_HOST_REJECTED: this release build only allows plain '
              'HTTP to ${kReleaseAndroidCleartextHosts.join(', ')}. Use an '
              'https address for $host, or add $host to '
              'android/app/src/main/res/xml/network_security_config.xml and '
              'rebuild.'
          : 'CLEARTEXT_HOST_REJECTED: plain HTTP is only allowed to localhost '
              'or private LAN addresses; use https for $host',
      code: 'CLEARTEXT_HOST_REJECTED',
    );
  }

  Map<String, String> headersFor({String? overrideTenantId, String? overrideUserId}) {
    final headers = <String, String>{
      'Content-Type': 'application/json',
    };
    if (accessToken != null && accessToken!.isNotEmpty) {
      headers['Authorization'] = 'Bearer $accessToken';
    } else if (kDebugMode) {
      // SYS5-MOB-002: dev identity headers exist ONLY in debug builds, and
      // only carry values the dev screen supplied — never a hardcoded owner.
      final tenant = overrideTenantId ?? tenantId;
      final user = overrideUserId ?? userId;
      if (tenant.isNotEmpty) headers['X-Dev-Tenant-Id'] = tenant;
      if (user.isNotEmpty) headers['X-Dev-User-Id'] = user;
      if (role.isNotEmpty) headers['X-Dev-Role'] = role;
    }
    return headers;
  }

  // mob-05: single-flight refresh — concurrent 401s share ONE POST
  // /auth/refresh, so a single-use rotating refresh token can never be
  // replayed by a second request racing the first (the loser used to wipe
  // the freshly rotated session).
  Future<bool>? _refreshInFlight;

  Future<bool> tryRefreshToken() async {
    final inFlight = _refreshInFlight;
    if (inFlight != null) return inFlight;
    final attempt = _doRefreshToken();
    _refreshInFlight = attempt;
    try {
      return await attempt;
    } finally {
      if (identical(_refreshInFlight, attempt)) {
        _refreshInFlight = null;
      }
    }
  }

  Future<bool> _doRefreshToken() async {
    if (refreshToken == null || refreshToken!.isEmpty) return false;
    try {
      final res = await client
          .post(
            Uri.parse('$baseUrl/auth/refresh'),
            headers: const {'Content-Type': 'application/json'},
            body: jsonEncode({
              'refresh_token': refreshToken,
              if (tenantId.isNotEmpty) 'tenant_id': tenantId,
            }),
          )
          .timeout(requestTimeout);
      if (res.statusCode >= 200 && res.statusCode < 300 && res.body.isNotEmpty) {
        final body = jsonDecode(res.body) as Map<String, dynamic>;
        accessToken = body['access_token'] as String?;
        refreshToken = (body['refresh_token'] as String?) ?? refreshToken;
        final user = body['user'] as Map<String, dynamic>?;
        if (user != null) {
          userId = (user['id'] as String?) ?? userId;
          userPhone = (user['phone'] as String?) ?? userPhone;
          role = (user['role'] as String?) ?? role;
          if (user['tenant_id'] != null) {
            tenantId = user['tenant_id'].toString();
          }
        }
        await saveConnection();
        return accessToken != null && accessToken!.isNotEmpty;
      }
    } catch (_) {
      // Fall through to clear expired session
    }
    // mob-05: clear only when the refresh definitively failed (the shared
    // attempt has completed by now, so no concurrent writer can race us).
    accessToken = null;
    refreshToken = null;
    // mob-15: a wedged storage write must never wedge the whole refresh path
    // (and therefore the hard-401 redirect) — bound the persistence wait.
    await saveConnection().timeout(const Duration(seconds: 3), onTimeout: () {});
    return false;
  }

  Future<void> logout() async {
    try {
      if (refreshToken != null || accessToken != null) {
        await client
            .post(
              Uri.parse('$baseUrl/auth/logout'),
              headers: headersFor(),
              body: jsonEncode({
                if (refreshToken != null) 'refresh_token': refreshToken,
              }),
            )
            .timeout(const Duration(seconds: 5));
      }
    } catch (_) {
      // Best-effort server revoke
    }
    accessToken = null;
    refreshToken = null;
    await saveConnection();
  }

  Future<dynamic> get(String path, {Map<String, String> extra = const {}}) async {
    _assertCleartextAllowed();
    var res = await client
        .get(Uri.parse(baseUrl + path), headers: {...headersFor(), ...extra})
        .timeout(requestTimeout);
    if (res.statusCode == 401 && !path.startsWith('/auth/')) {
      // mob-15: capture whether a session existed BEFORE the refresh attempt
      // (a failed refresh clears the tokens). A 401 with no saved session is
      // a dev-mode/business failure and must not redirect.
      final hadSession = (accessToken?.isNotEmpty ?? false) ||
          (refreshToken?.isNotEmpty ?? false);
      // mob-15: a throwing refresh (e.g. storage writes failing) counts as a
      // failed refresh for redirect purposes — never let it skip the notify.
      var refreshed = false;
      try {
        refreshed = await tryRefreshToken();
      } catch (_) {
        refreshed = false;
      }
      if (refreshed) {
        res = await client
            .get(Uri.parse(baseUrl + path), headers: {...headersFor(), ...extra})
            .timeout(requestTimeout);
      } else if (hadSession) {
        _notifySessionExpired();
      }
    }
    final body = res.body.isEmpty ? <String, dynamic>{} : jsonDecode(res.body);
    if (res.statusCode >= 400) throw ApiException(_message(body), code: _code(body), statusCode: res.statusCode);
    return body;
  }

  /// mob-25: authenticated raw-byte fetch (invoice PDF). Mirrors [get]'s
  /// 401 single-flight refresh retry (mob-05) so a stale access token is
  /// rotated exactly once before re-fetching. Throws ApiException with the
  /// server's parsed code/message on HTTP errors; returns the body bytes on
  /// 2xx.
  Future<Uint8List> getBytes(String path, {Map<String, String> extra = const {}}) async {
    _assertCleartextAllowed();
    var res = await client
        .get(Uri.parse(baseUrl + path), headers: {...headersFor(), ...extra})
        .timeout(requestTimeout);
    if (res.statusCode == 401 && !path.startsWith('/auth/')) {
      // mob-15 parity with get()/post(): capture whether a session existed
      // BEFORE the refresh attempt (a failed refresh clears the tokens), so a
      // dead session still bounces the user to login instead of leaving every
      // screen stuck on 401. A 401 with no saved session is a business/dev
      // failure and must not redirect.
      final hadSession = (accessToken?.isNotEmpty ?? false) ||
          (refreshToken?.isNotEmpty ?? false);
      var refreshed = false;
      try {
        refreshed = await tryRefreshToken();
      } catch (_) {
        refreshed = false;
      }
      if (refreshed) {
        res = await client
            .get(Uri.parse(baseUrl + path), headers: {...headersFor(), ...extra})
            .timeout(requestTimeout);
      } else if (hadSession) {
        _notifySessionExpired();
      }
    }
    if (res.statusCode >= 400) {
      var body = <String, dynamic>{};
      try {
        final decoded = jsonDecode(res.body);
        if (decoded is Map) body = Map<String, dynamic>.from(decoded);
      } catch (_) {
        // Non-JSON error body (e.g. a proxy HTML page).
      }
      throw ApiException(_message(body), code: _code(body), statusCode: res.statusCode);
    }
    return res.bodyBytes;
  }

  Future<dynamic> post(
    String path,
    Map<String, dynamic> payload, {
    Map<String, String> extra = const {},
  }) async {
    _assertCleartextAllowed();
    var res = await client
        .post(
          Uri.parse(baseUrl + path),
          headers: {...headersFor(), ...extra},
          body: jsonEncode(payload),
        )
        .timeout(requestTimeout);
    if (res.statusCode == 401 && !path.startsWith('/auth/')) {
      // mob-15: see get() — hard 401 with a previously saved session means
      // the session is dead; redirect to the login screen.
      final hadSession = (accessToken?.isNotEmpty ?? false) ||
          (refreshToken?.isNotEmpty ?? false);
      // mob-15: a throwing refresh counts as failed — never skip the notify.
      var refreshed = false;
      try {
        refreshed = await tryRefreshToken();
      } catch (_) {
        refreshed = false;
      }
      if (refreshed) {
        res = await client
            .post(
              Uri.parse(baseUrl + path),
              headers: {...headersFor(), ...extra},
              body: jsonEncode(payload),
            )
            .timeout(requestTimeout);
      } else if (hadSession) {
        _notifySessionExpired();
      }
    }
    final body = res.body.isEmpty ? <String, dynamic>{} : jsonDecode(res.body);
    if (res.statusCode >= 400) throw ApiException(_message(body), code: _code(body), statusCode: res.statusCode);
    return body;
  }

  /// F-38 / NFR-013 (mob-03 recovery): probe the stored checkout idempotency
  /// record for [key] before re-submitting a sale whose previous checkout
  /// response was lost (15s timeout / dropped connection). The endpoint is
  /// hash-agnostic, so it confirms a committed sale even when the stored
  /// request hash no longer matches (e.g. replays stored before the cartId
  /// hash fix). Throws ApiException on HTTP errors and rethrows network
  /// errors so callers can decide whether to fall through or stop.
  Future<CheckoutIdempotencyProbe> probeCheckoutIdempotency(
    String key, {
    Map<String, String> extra = const {},
  }) async {
    final res = await get(
      '/pos/checkout/idempotency/${Uri.encodeComponent(key)}',
      extra: extra,
    );
    final status = res is Map && res['status'] is String
        ? res['status'] as String
        : 'not_found';
    final receipt = res is Map && res['receipt'] is Map
        ? Map<String, dynamic>.from(res['receipt'] as Map)
        : null;
    return CheckoutIdempotencyProbe(status, receipt);
  }

  /// F-007 / PERF-014: atomic single-call checkout used by the offline replay
  /// path (POST /pos/checkout). The server resolves current prices, tax,
  /// stock and PIN from the payload and honours Idempotency-Key — one request
  /// replaces the old create-cart + per-item POST + discount/customer/checkout
  /// sequence, so a queued sale costs 1 request instead of N+1 and can never
  /// leave a half-built cart behind. Note: a same-payload retry whose first
  /// response was lost may 409 IDEMPOTENCY_KEY_REUSED (the direct-checkout
  /// request hash differs from the stored cart-path hash) — the caller probes
  /// first and falls back to the stored receipt on that code.
  Future<dynamic> directCheckout({
    required Map<String, dynamic> payload,
    required String idempotencyKey,
    Map<String, String> extra = const {},
  }) {
    return post('/pos/checkout', payload,
        extra: {...extra, 'Idempotency-Key': idempotencyKey});
  }

  /// mob-10: read-only server-side totals preview (tax + discount aware) for
  /// the dead-letter Modify Items flow. The server resolves CURRENT variant
  /// prices and tenant tax classes, so the returned total is exactly what
  /// checkout will require as tendered. Throws ApiException on HTTP errors.
  Future<PosQuote> quoteCart({
    required List<Map<String, dynamic>> items,
    Map<String, dynamic>? discount,
  }) async {
    final res = await post('/pos/quote', {
      'items': items,
      'discount': ?discount,
    });
    return PosQuote(
      subtotalPaisa: (res['subtotalPaisa'] as num?)?.toInt() ?? 0,
      discountPaisa: (res['discountPaisa'] as num?)?.toInt() ?? 0,
      taxPaisa: (res['taxPaisa'] as num?)?.toInt() ?? 0,
      totalPaisa: (res['totalPaisa'] as num?)?.toInt() ?? 0,
    );
  }

  Future<String> verifyManagerPin({
    required String phone,
    required String pin,
    String purpose = 'pos_sensitive',
  }) async {
    final res = await post('/auth/pin/verify', {
      'phone': phone,
      'pin': pin,
      'purpose': purpose,
      'tenant_id': tenantId,
    });
    return (res is Map && res['elevation_token'] != null)
        ? res['elevation_token'].toString()
        : '';
  }

  /// mob-25: void a sale invoice (POST /invoices/:invoiceId/void). The
  /// server requires a PIN-verified elevation token and replays idempotent
  /// voids (APIDB-003, 'void:' namespace), so [idempotencyKey] must stay
  /// stable across retries of the same submission.
  Future<dynamic> voidInvoice({
    required String invoiceId,
    required String reason,
    required String elevationToken,
    String? idempotencyKey,
  }) {
    return post(
      '/invoices/${Uri.encodeComponent(invoiceId.trim())}/void',
      {'reason': reason},
      extra: {
        'X-Elevation-Token': elevationToken,
        if (idempotencyKey != null && idempotencyKey.isNotEmpty)
          'Idempotency-Key': idempotencyKey,
      },
    );
  }

  /// SYS3-MOB-003: one page of return requests plus the server meta.total so
  /// the Returns tab can page through every request (the server default was a
  /// silent 50, stranding the 51st+ pending return).
  Future<ReturnsPage> getReturns({
    String? status,
    int page = 1,
    int pageSize = 20,
  }) async {
    final params = <String>[
      'page=$page',
      'page_size=$pageSize',
      if (status != null && status.isNotEmpty && status.toLowerCase() != 'all')
        'status=${Uri.encodeComponent(status.toLowerCase())}',
    ];
    final res = await get('/returns?${params.join('&')}');
    if (res is Map && res['data'] is List) {
      final list = (res['data'] as List<dynamic>)
          .map((e) => ReturnRequest.fromJson(Map<String, dynamic>.from(e as Map)))
          .toList();
      final meta = res['meta'];
      final total = meta is Map && meta['total'] is num
          ? (meta['total'] as num).toInt()
          : list.length;
      return ReturnsPage(items: list, total: total);
    }
    if (res is List) {
      final list = res
          .map((e) => ReturnRequest.fromJson(Map<String, dynamic>.from(e as Map)))
          .toList();
      return ReturnsPage(items: list, total: list.length);
    }
    return const ReturnsPage(items: [], total: 0);
  }

  Future<dynamic> approveReturn(
    String id, {
    bool restock = false,
    String resolution = 'refund',
    String? elevationToken,
  }) async {
    return await post(
      '/returns/$id/approve',
      {
        'restock': restock,
        'resolution': resolution,
      },
      extra: elevationToken != null && elevationToken.isNotEmpty
          ? {'X-Elevation-Token': elevationToken}
          : const {},
    );
  }

  Future<dynamic> rejectReturn(
    String id, {
    String? note,
    String? elevationToken,
  }) async {
    return await post(
      '/returns/$id/reject',
      {
        if (note != null && note.trim().isNotEmpty) 'note': note.trim(),
      },
      extra: elevationToken != null && elevationToken.isNotEmpty
          ? {'X-Elevation-Token': elevationToken}
          : const {},
    );
  }

  Future<dynamic> adjustStock({
    required String productId,
    required String variantId,
    required int delta,
    required String reason,
    String? note,
    bool allowNegative = false,
    String? elevationToken,
    String? idempotencyKey,
  }) async {
    return await post(
      '/products/$productId/variants/$variantId/stock/adjust',
      {
        'delta': delta,
        'reason': reason,
        if (note != null && note.isNotEmpty) 'note': note,
        if (allowNegative) 'allow_negative': true,
      },
      extra: {
        if (elevationToken != null && elevationToken.isNotEmpty)
          'X-Elevation-Token': elevationToken,
        // AUD-C2-023: a stable key lets the server replay the adjustment
        // ('adjust:' namespace) instead of re-applying the delta after a lost
        // response. Must stay stable across retries of the same submission.
        if (idempotencyKey != null && idempotencyKey.isNotEmpty)
          'Idempotency-Key': idempotencyKey,
      },
    );
  }

  /// In-store POS return (POST /pos/returns). The server replays idempotent
  /// returns (APIDB-003, 'return:' namespace) only when a key is supplied, so
  /// [idempotencyKey] must stay stable across retries of the same submission
  /// (a lost 15s response followed by a staff retry would otherwise double
  /// restock and double refund a PARTIAL return).
  Future<dynamic> posReturn({
    required String invoiceId,
    required List<Map<String, dynamic>> items,
    String refundMethod = 'cash',
    String? elevationToken,
    String? idempotencyKey,
  }) async {
    return await post(
      '/pos/returns',
      {
        'invoiceId': invoiceId,
        'items': items,
        'refundMethod': refundMethod,
      },
      extra: {
        if (elevationToken != null && elevationToken.isNotEmpty)
          'X-Elevation-Token': elevationToken,
        if (idempotencyKey != null && idempotencyKey.isNotEmpty)
          'Idempotency-Key': idempotencyKey,
      },
    );
  }

  /// cs-08: one page of the shop catalog plus the server meta.total so
  /// browsing surfaces can page through every product (server default was a
  /// silent 20).
  Future<ProductPage> getProductsPage({
    String? search,
    String? status,
    int page = 1,
    int pageSize = 20,
  }) async {
    final hasSearch = search != null && search.trim().isNotEmpty;
    final hasStatusFilter =
        status != null && status.trim().isNotEmpty && status.toLowerCase() != 'all';
    final params = <String>[
      'page=$page',
      'page_size=$pageSize',
      if (hasSearch) 'search=${Uri.encodeComponent(search.trim())}',
      if (hasStatusFilter) 'status=${Uri.encodeComponent(status.trim())}',
    ];
    final res = await get('/products?${params.join('&')}');
    if (res is Map && res['data'] is List) {
      final list = (res['data'] as List<dynamic>)
          .map((e) => Product.fromJson(Map<String, dynamic>.from(e as Map)))
          .toList();
      final meta = res['meta'];
      final total = meta is Map && meta['total'] is num
          ? (meta['total'] as num).toInt()
          : list.length;
      // Only unfiltered browses seed the offline catalog: search lookups
      // (dead-letter SKU resolution) and status-filtered fetches must not
      // pollute it. Browsed pages are unioned (deduped by id, capped at
      // [kMaxCachedCatalog]) so loadCachedCatalog still sees the whole
      // browsed catalog offline.
      if (!hasSearch && !hasStatusFilter) {
        final cached = await loadCachedCatalog();
        final seen = cached.map((p) => p.id).toSet();
        final newOnes = list.where((p) => !seen.contains(p.id)).toList();
        // PERF-011: only rewrite the persisted blob when the union actually
        // changed. The old code re-decoded, re-encoded and re-wrote the whole
        // cached catalog on every page fetch (~10 rewrites per screenful).
        // Existing rows are compared in-memory (no JSON encoding) so a price,
        // stock or status change still refreshes the cache.
        var changed = newOnes.isNotEmpty;
        if (!changed && list.isNotEmpty) {
          final byId = {for (final p in cached) p.id: p};
          for (final p in list) {
            final old = byId[p.id];
            if (old == null || old.toJson().toString() != p.toJson().toString()) {
              changed = true;
              break;
            }
          }
        }
        if (changed) {
          // Replace cached rows with the fresher page version (price/stock/
          // status may have moved) and append the newly seen products.
          final pageById = {for (final p in list) p.id: p};
          final union = <Product>[
            for (final p in cached) pageById[p.id] ?? p,
            ...newOnes,
          ];
          await cacheCatalog(
            union.length > kMaxCachedCatalog
                ? union.sublist(union.length - kMaxCachedCatalog)
                : union,
          );
        }
      }
      return ProductPage(items: list, total: total);
    }
    return const ProductPage(items: [], total: 0);
  }

  /// First-page lookup convenience (e.g. dead-letter SKU resolution);
  /// browsing surfaces use [getProductsPage] for full paging (cs-08).
  Future<List<Product>> getProducts({String? search, String? status}) async {
    return (await getProductsPage(search: search, status: status)).items;
  }

  Future<void> cacheCatalog(List<Product> products) async {
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(
        _catalogCacheKey,
        jsonEncode(products.map((p) => p.toJson()).toList()),
      );
      // mob-18: stamp the cache so the offline banner can say HOW old the
      // fallback catalog is.
      await prefs.setInt(
        _catalogSavedAtKey,
        DateTime.now().millisecondsSinceEpoch,
      );
    } catch (_) {
      // Ignore cache persistence errors
    }
  }

  /// mob-18: when the cached catalog was last refreshed, or null when the
  /// timestamp is missing/unreadable.
  Future<DateTime?> cachedCatalogSavedAt() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final ms = prefs.getInt(_catalogSavedAtKey);
      return ms == null ? null : DateTime.fromMillisecondsSinceEpoch(ms);
    } catch (_) {
      return null;
    }
  }

  /// SYS-MOB-004: the shared catalog cache is seeded by unfiltered Stock
  /// browses (all statuses), but the POS may only sell ACTIVE products (the
  /// server rejects draft/archived at replay with PRODUCT_UNAVAILABLE). POS
  /// offline consumers therefore pass [onlyActive] so a draft/archived item
  /// can never be offered and charged offline.
  Future<List<Product>> loadCachedCatalog({
    String query = '',
    bool onlyActive = false,
  }) async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(_catalogCacheKey);
      if (raw == null || raw.isEmpty) return [];
      final all = (jsonDecode(raw) as List<dynamic>)
          .map((e) => Product.fromJson(Map<String, dynamic>.from(e as Map)))
          .toList();
      final q = query.trim().toLowerCase();
      return all.where((p) {
        if (onlyActive && p.status != 'active') return false;
        if (q.isEmpty) return true;
        if (p.name.toLowerCase().contains(q)) return true;
        return p.variants.any(
          (v) =>
              v.sku.toLowerCase().contains(q) ||
              (v.barcode != null && v.barcode!.toLowerCase().contains(q)),
        );
      }).toList();
    } catch (_) {
      return [];
    }
  }

  /// cs-01: fetch + cache the tenant tax classes for POS display totals.
  /// Mirrors the cacheCatalog/loadCachedCatalog pattern. An EMPTY list from
  /// the server is a successful answer (tenant cleared its config — the server
  /// falls back to the shared defaults), so the stale persisted classes are
  /// cleared and the shared defaults restored; the persisted cache is only
  /// consulted when the fetch FAILS (offline).
  Future<void> loadTaxClasses({bool force = false}) async {
    // SYS2-MOB-002: honor a per-tenant freshness window so POS tab activation
    // refreshes stale rates without hammering the API on every switch. `force`
    // bypasses it (tests / explicit refresh).
    final refreshedAt = _taxClassesRefreshedAt;
    if (!force &&
        refreshedAt != null &&
        _taxClassesRefreshedForTenant == tenantId &&
        DateTime.now().difference(refreshedAt) < taxClassesRefreshWindow) {
      return;
    }
    var fetched = false;
    try {
      final data = await get('/pos/tax-classes');
      final list = data['tax_classes'];
      if (list is List) {
        fetched = true;
        final classes = list
            .whereType<Map>()
            .map((c) => TaxClassConfig.fromJson(Map<String, dynamic>.from(c)))
            .where((c) => c.code.isNotEmpty)
            .toList();
        if (classes.isNotEmpty) {
          taxClasses = classes;
          await cacheTaxClasses(classes);
          return;
        }
        // Empty-list success: shared defaults + no persisted config.
        taxClasses = defaultTaxClasses;
        await clearCachedTaxClasses();
        return;
      }
    } catch (_) {
      // fall through to the persisted cache (offline)
    } finally {
      // Stamp on every completed attempt (success, empty answer, or offline
      // fallback) so a tab-switch storm cannot thrash the endpoint. The tenant
      // tag makes a switch ignore the previous tenant's stamp.
      _taxClassesRefreshedAt = DateTime.now();
      _taxClassesRefreshedForTenant = tenantId;
    }
    if (fetched) return; // non-array body — keep the defaults
    final cached = await loadCachedTaxClasses();
    if (cached != null) taxClasses = cached;
  }

  Future<void> cacheTaxClasses(List<TaxClassConfig> classes) async {
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(
        _taxClassesCacheKey,
        jsonEncode(classes
            .map((c) => {
                  'code': c.code,
                  'rate_bps': c.rateBps,
                  if (c.label != null) 'label': c.label,
                })
            .toList()),
      );
    } catch (_) {
      // Ignore cache persistence errors
    }
  }

  Future<void> clearCachedTaxClasses() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.remove(_taxClassesCacheKey);
    } catch (_) {
      // Ignore cache persistence errors
    }
  }

  Future<List<TaxClassConfig>?> loadCachedTaxClasses() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(_taxClassesCacheKey);
      if (raw == null || raw.isEmpty) return null;
      final classes = (jsonDecode(raw) as List<dynamic>)
          .whereType<Map>()
          .map((c) => TaxClassConfig.fromJson(Map<String, dynamic>.from(c)))
          .where((c) => c.code.isNotEmpty)
          .toList();
      return classes.isEmpty ? null : classes;
    } catch (_) {
      return null;
    }
  }

  String _message(dynamic body) {
    if (body is Map && body['message'] != null) return body['message'].toString();
    if (body is Map && body['detail'] != null) return body['detail'].toString();
    if (body is Map && body['code'] != null) {
      final code = body['code'].toString();
      final msg = (body['message'] ?? '').toString();
      return '$code: $msg';
    }
    return body.toString();
  }

  String? _code(dynamic body) {
    if (body is Map && body['code'] != null) return body['code'].toString();
    return null;
  }
}

class ApiException implements Exception {
  ApiException(this.message, {this.code, this.statusCode});
  final String message;
  final String? code;

  /// HTTP status, when the failure was an HTTP error (null for network errors).
  final int? statusCode;
  @override
  String toString() => message;
}

/// Result of probing a checkout idempotency key
/// (GET /pos/checkout/idempotency/:key).
class CheckoutIdempotencyProbe {
  const CheckoutIdempotencyProbe(this.status, [this.receipt]);

  /// One of 'completed', 'in_progress', 'not_found'.
  final String status;

  /// The stored checkout result when [status] is 'completed'.
  final Map<String, dynamic>? receipt;

  bool get completed => status == 'completed';
  bool get inProgress => status == 'in_progress';
}

/// cs-08: one page of the shop catalog plus the server meta.total so
/// browsing surfaces can page through every product (server default was 20).
class ProductPage {
  const ProductPage({required this.items, required this.total});
  final List<Product> items;
  final int total;
}

/// SYS3-MOB-003: one page of return requests plus the server meta.total so
/// the Returns tab can page through every request (server default was 50).
class ReturnsPage {
  const ReturnsPage({required this.items, required this.total});
  final List<ReturnRequest> items;
  final int total;
}

/// mob-10: server-computed totals for a POS quote (POST /pos/quote).
class PosQuote {
  const PosQuote({
    required this.subtotalPaisa,
    required this.discountPaisa,
    required this.taxPaisa,
    required this.totalPaisa,
  });

  final int subtotalPaisa;
  final int discountPaisa;
  final int taxPaisa;
  final int totalPaisa;
}

/// mob-25: RFC-4122 v4 UUID for per-submission idempotency keys (same shape
/// as PosScreen._uuid, shared so invoice-void retries reuse one key).
String uuidV4() {
  final r = Random();
  final bytes = List<int>.generate(16, (_) => r.nextInt(256));
  bytes[6] = (bytes[6] & 0x0F) | 0x40;
  bytes[8] = (bytes[8] & 0x3F) | 0x80;
  final hex = bytes.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
  return '${hex.substring(0, 8)}-${hex.substring(8, 12)}-${hex.substring(12, 16)}-${hex.substring(16, 20)}-${hex.substring(20)}';
}

/// SYS-MOB-002: true when [host] is a loopback / RFC1918 / link-local address
/// (the only endpoints the app may speak plain HTTP to). Hostnames other than
/// localhost are not verifiable here and therefore require https.
bool isPrivateLanHost(String host) {
  final h = host.trim().toLowerCase();
  if (h == 'localhost' || h == '::1' || h == '[::1]') return true;
  final parts = h.split('.');
  if (parts.length != 4) return false;
  final nums = <int>[];
  for (final part in parts) {
    final n = int.tryParse(part);
    if (n == null || n < 0 || n > 255) return false;
    nums.add(n);
  }
  final a = nums[0];
  final b = nums[1];
  if (a == 127) return true; // loopback
  if (a == 10) return true; // 10.0.0.0/8
  if (a == 192 && b == 168) return true; // 192.168.0.0/16
  if (a == 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a == 169 && b == 254) return true; // link-local
  return false;
}

/// SYS-MOB-002: the exact hosts the RELEASE Android network security config
/// permits cleartext to (android/app/src/main/res/xml/network_security_config.xml).
/// The config format has no CIDR/subnet syntax, so only these literals are
/// allowed — a self-hosted shop on a specific LAN IP must be added to that file
/// (or served over https) before a release build can reach it. A regression
/// test asserts this set never drifts from the XML file.
const Set<String> kReleaseAndroidCleartextHosts = {
  'localhost',
  '127.0.0.1',
  '10.0.2.2', // Android emulator -> host
  '10.0.3.2', // Genymotion -> host
};

/// SYS-MOB-002: true when [host] is one of the RELEASE Android cleartext
/// allow-list hosts.
bool isReleaseAndroidCleartextHost(String host) =>
    kReleaseAndroidCleartextHosts.contains(host.trim().toLowerCase());

/// SYS-MOB-002: whether cleartext HTTP to [host] is permitted by the
/// platform's own network policy for the current build.
///
/// A RELEASE Android build carries the strict main network security config
/// (cleartext only to [kReleaseAndroidCleartextHosts]); advertising or
/// accepting any other host there would fail at the OS layer before the
/// request leaves the device, so the client rejects it up front with an
/// actionable message. Everywhere else — debug/profile Android (which ship a
/// cleartext-any overlay) and all iOS builds (ATS NSAllowsLocalNetworking) —
/// the broader loopback / RFC1918 / link-local rule applies.
bool isCleartextAllowedForCurrentBuild(String host) {
  if (!kIsWeb && kReleaseMode && defaultTargetPlatform == TargetPlatform.android) {
    return isReleaseAndroidCleartextHost(host);
  }
  return isPrivateLanHost(host);
}

/// SYS-UX-013: exact decimal-rupee -> paisa parsing. Avoids double math, so
/// Rs 1,500.50 (150050 paisa) round-trips exactly instead of becoming 150100.
/// Accepts an optional leading minus and at most two decimal digits; returns
/// null for anything else (empty, malformed, >2 decimals).
int? parsePaisaFromDecimalString(String input) {
  final t = input.trim().replaceAll(',', '');
  final match = RegExp(r'^(-)?(\d+)(?:\.(\d{1,2}))?$').firstMatch(t);
  if (match == null) return null;
  final sign = match.group(1) == '-' ? -1 : 1;
  final whole = int.parse(match.group(2)!);
  final frac = (match.group(3) ?? '').padRight(2, '0');
  return sign * (whole * 100 + int.parse(frac));
}

/// Money is integer paisa everywhere; format for display only.
/// cs-04: exact port of packages/shared/src/format.ts formatPaisa — integer
/// math, JS-Math.round parity via (x + 0.5).floor(), sign before "Rs",
/// manual comma grouping; non-finite input renders 'Rs 0.00'.
String formatPaisa(num paisa) {
  if (!paisa.isFinite) return 'Rs 0.00';
  final rounded = (paisa + 0.5).floor(); // Math.round parity: Dart .round() is half-away-from-zero
  final sign = rounded < 0 ? '-' : '';
  final abs = rounded.abs();
  final whole = abs ~/ 100;
  final frac = (abs % 100).toString().padLeft(2, '0');
  final wholeStr = whole.toString().replaceAllMapped(
    RegExp(r'\B(?=(\d{3})+(?!\d))'),
    (_) => ',',
  );
  return '${sign}Rs $wholeStr.$frac';
}

// cs-05: shop timestamps render in Asia/Karachi (UTC+5, no DST) — exact port
// of packages/shared/src/format.ts formatPktDateTime; golden vectors live in
// packages/shared/golden-vectors.json. Empty/invalid input renders as ''.
// Strings-only signature is deliberate: both call sites pass ISO strings.
const _pktOffset = Duration(hours: 5);
const _pktMonths = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

String formatPktDateTime(String iso) {
  if (iso.isEmpty) return '';
  final parsed = DateTime.tryParse(iso);
  if (parsed == null) return '';
  // toUtc() normalises the instant (mirrors JS Date epoch shift + UTC getters).
  final p = parsed.toUtc().add(_pktOffset);
  final h24 = p.hour;
  final ampm = h24 >= 12 ? 'pm' : 'am';
  final h12 = h24 % 12 == 0 ? 12 : h24 % 12;
  return '${p.day.toString().padLeft(2, '0')} ${_pktMonths[p.month - 1]} ${p.year}, '
      '${h12.toString().padLeft(2, '0')}:${p.minute.toString().padLeft(2, '0')} $ampm PKT';
}

/// Global client instance.
final ApiClient api = ApiClient();

// Cycle-3 hardening: JWT access/refresh tokens live in the platform secure
// storage (Keystore/Keychain) via flutter_secure_storage; non-secret settings
// stay in SharedPreferences. Secure storage may be unavailable in tests or on
// desktop — the plaintext prefs fallback is allowed THERE ONLY.
//
// SYS-SEC-003: on a real Android/iOS RELEASE build the fallback is disabled.
// If Keystore/Keychain is unavailable or corrupted we keep the token in
// memory only (no plaintext JWT written to SharedPreferences, which is
// extractable via rooted access / adb backup) and surface the degradation
// through [api.secureStorageUnavailable] (the home shell shows a banner).
const _secureStorage = FlutterSecureStorage();

/// True when persisting a token to plaintext SharedPreferences is acceptable
/// (web, desktop, debug/profile/test builds). False on mobile release builds
/// where the token MUST live in Keystore/Keychain or nowhere.
bool get _plaintextSecretFallbackAllowed {
  if (kIsWeb || !kReleaseMode) return true;
  return defaultTargetPlatform != TargetPlatform.android &&
      defaultTargetPlatform != TargetPlatform.iOS;
}

/// Set once secure storage has failed on a mobile release build. Drives the
/// one-time warning banner in HomeShell.
bool secureStorageUnavailable = false;

void _markSecureStorageUnavailable(String operation) {
  secureStorageUnavailable = true;
  debugPrint(
    'SECURITY: secure storage $operation failed — token will NOT be persisted '
    'to plaintext storage on this platform.',
  );
}

Future<void> _writeSecret(String key, String value) async {
  try {
    await _secureStorage.write(key: key, value: value);
  } catch (_) {
    _markSecureStorageUnavailable('write');
    if (!_plaintextSecretFallbackAllowed) return; // memory only
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(key, value);
  }
}

Future<String?> _readSecret(String key) async {
  try {
    final v = await _secureStorage.read(key: key);
    if (v != null && v.isNotEmpty) return v;
  } catch (_) {
    _markSecureStorageUnavailable('read');
  }
  if (!_plaintextSecretFallbackAllowed) return null;
  final prefs = await SharedPreferences.getInstance();
  return prefs.getString(key);
}

Future<void> _deleteSecret(String key) async {
  try {
    await _secureStorage.delete(key: key);
  } catch (_) {
    // ignore
  }
  final prefs = await SharedPreferences.getInstance();
  await prefs.remove(key);
}

Future<void> saveConnection() async {
  final prefs = await SharedPreferences.getInstance();
  // SYS5-MOB-007: the base URL is build-time only and is NOT persisted
  // (loadSavedConnection never restores it, so the write was dead weight).
  await prefs.setString('apiTenantId', api.tenantId);
  await prefs.setString('apiUserId', api.userId);
  await prefs.setString('apiRole', api.role);
  if (api.userPhone != null) {
    await prefs.setString('apiUserPhone', api.userPhone!);
  } else {
    await prefs.remove('apiUserPhone');
  }
  if (api.accessToken != null) {
    // mob-15: a fresh token means a live session again — re-arm the
    // hard-401 redirect for the next time the session dies.
    api.rearmSessionExpired();
    await _writeSecret('apiAccessToken', api.accessToken!);
  } else {
    await _deleteSecret('apiAccessToken');
  }
  if (api.refreshToken != null) {
    await _writeSecret('apiRefreshToken', api.refreshToken!);
  } else {
    await _deleteSecret('apiRefreshToken');
  }
}

Future<void> loadSavedConnection() async {
  final prefs = await SharedPreferences.getInstance();
  // SYS5-MOB-007: purge the stale 'apiBaseUrl' pref older builds persisted so
  // the read/write paths align, then restore the build-time default — the
  // build-time origin is authoritative (no per-device override).
  await prefs.remove('apiBaseUrl');
  api.baseUrl = ApiClient.defaultApiBaseUrl;
  api.tenantId = prefs.getString('apiTenantId') ?? api.tenantId;
  api.userId = prefs.getString('apiUserId') ?? api.userId;
  api.role = prefs.getString('apiRole') ?? api.role;
  api.userPhone = prefs.getString('apiUserPhone');
  api.accessToken = await _readSecret('apiAccessToken');
  api.refreshToken = await _readSecret('apiRefreshToken');
}
