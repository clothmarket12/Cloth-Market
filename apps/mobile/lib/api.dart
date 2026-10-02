import 'dart:convert';

import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';

/// Dev-mode API client: the mobile app authenticates with the same dev
/// identity headers as the web apps (tenant middleware, development only).
/// Production swaps these for the OTP/JWT flow (FR-AUTH-001).
class ApiClient {
  String baseUrl = 'http://10.0.2.2:3000/api/v1'; // Android emulator → host
  String tenantId = '11111111-1111-4111-8111-111111111111';
  String userId = 'owner-1';

  Map<String, String> get _headers => {
        'Content-Type': 'application/json',
        'X-Dev-Tenant-Id': tenantId,
        'X-Dev-User-Id': userId,
      };

  Future<dynamic> get(String path) async {
    final res = await http.get(Uri.parse(baseUrl + path), headers: _headers);
    final body = jsonDecode(res.body);
    if (res.statusCode >= 400) throw ApiException(_message(body), code: _code(body));
    return body;
  }

  Future<dynamic> post(String path, Map<String, dynamic> payload,
      {Map<String, String> extra = const {}}) async {
    final res = await http.post(
      Uri.parse(baseUrl + path),
      headers: {..._headers, ...extra},
      body: jsonEncode(payload),
    );
    final body = jsonDecode(res.body);
    if (res.statusCode >= 400) throw ApiException(_message(body), code: _code(body));
    return body;
  }

  String _message(dynamic body) {
    if (body is Map && body['message'] != null) return body['message'].toString();
    if (body is Map && body['code'] != null) {
      final code = body['code'].toString();
      final msg = (body['message'] ?? '').toString();
      return code + ': ' + msg;
    }
    return body.toString();
  }

  String? _code(dynamic body) {
    if (body is Map && body['code'] != null) return body['code'].toString();
    return null;
  }
}

class ApiException implements Exception {
  ApiException(this.message, {this.code});
  final String message;
  final String? code;
  @override
  String toString() => message;
}

/// Money is integer paisa everywhere; format for display only.
String formatPaisa(num paisa) => 'Rs ' + (paisa / 100).toStringAsFixed(2);

/// Global client instance (dev identity configured on the login screen).
final ApiClient api = ApiClient();

/// Persist the dev connection settings so a relaunch keeps the same API URL
/// and identity (physical devices default to the emulator URL otherwise).
Future<void> saveConnection() async {
  final prefs = await SharedPreferences.getInstance();
  await prefs.setString('apiBaseUrl', api.baseUrl);
  await prefs.setString('apiTenantId', api.tenantId);
  await prefs.setString('apiUserId', api.userId);
}

/// Restore saved dev connection settings (called once at app startup).
Future<void> loadSavedConnection() async {
  final prefs = await SharedPreferences.getInstance();
  api.baseUrl = prefs.getString('apiBaseUrl') ?? api.baseUrl;
  api.tenantId = prefs.getString('apiTenantId') ?? api.tenantId;
  api.userId = prefs.getString('apiUserId') ?? api.userId;
}
