import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:clothmarket_mobile/api.dart';
import 'package:clothmarket_mobile/main.dart';
import 'package:clothmarket_mobile/offline_queue.dart';
import 'package:clothmarket_mobile/screens/dev_login.dart';
import 'package:clothmarket_mobile/screens/home_shell.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    await pendingSales.load();
  });

  tearDown(() {
    api.accessToken = null;
    api.refreshToken = null;
    api.onSessionExpired = null;
    api.client = null;
  });

  // mob-15 review fix: every screen fetch returns its real response shape —
  // TodayScreen needs the kpis map, OrdersScreen needs {data: []}, the
  // catalog tab needs {data: [], total: 0}. A bare {'count':0} crashes or
  // error-states the screens.
  MockClient healthyMock() => MockClient((request) async {
        if (request.url.path.endsWith('/products')) {
          return http.Response(jsonEncode({'data': [], 'total': 0}), 200,
              headers: {'content-type': 'application/json'});
        }
        if (request.url.path.endsWith('/orders')) {
          return http.Response(jsonEncode({'data': []}), 200,
              headers: {'content-type': 'application/json'});
        }
        if (request.url.path.endsWith('/returns')) {
          return http.Response(jsonEncode({'data': []}), 200,
              headers: {'content-type': 'application/json'});
        }
        if (request.url.path.endsWith('/dashboard/kpis')) {
          return http.Response(
              jsonEncode({
                'salesPaisa': 1000000,
                'orders': 5,
                'avgOrderPaisa': 200000,
                'lowStockCount': 1,
                'refundsPaisa': 50000,
                'paymentMix': {'cash': 1000000},
                'lowStockItems': [],
              }),
              200,
              headers: {'content-type': 'application/json'});
        }
        return http.Response('{}', 200);
      });

  testWidgets('boots straight to the home shell when a session is saved (mob-15)',
      (tester) async {
    api.accessToken = 'saved-access-token';
    api.refreshToken = 'saved-refresh-token';
    api.client = healthyMock();
    await tester.pumpWidget(const ClothMarketApp(signedIn: true));
    await tester.pumpAndSettle();
    expect(find.byType(HomeShell), findsOneWidget);
    expect(find.byType(DevLoginScreen), findsNothing);
  });

  testWidgets('boots to the login screen when no session is saved', (tester) async {
    await tester.pumpWidget(const ClothMarketApp());
    await tester.pumpAndSettle();
    expect(find.byType(DevLoginScreen), findsOneWidget);
    expect(find.byType(HomeShell), findsNothing);
    // Tests run in debug mode, so the dev Continue action stays visible.
    expect(find.text('Continue'), findsOneWidget);
  });

  testWidgets('a hard 401 after a failed refresh redirects to the login screen (mob-15)',
      (tester) async {
    api.accessToken = 'expired-access-token';
    api.refreshToken = 'expired-refresh-token';
    api.client = MockClient((request) async {
      return http.Response('{"message":"Invalid or expired token"}', 401,
          headers: {'content-type': 'application/json'});
    });
    await tester.pumpWidget(const ClothMarketApp(signedIn: true));
    // HomeShell's background timers never settle under a dead session — pump
    // bounded frames instead of pumpAndSettle. The 3s saveConnection timeout
    // fires around pump 12, so keep pumping a few frames past it for the
    // route push to build.
    for (var i = 0; i < 20; i += 1) {
      await tester.pump(const Duration(milliseconds: 250));
    }
    expect(find.byType(DevLoginScreen), findsOneWidget);
    expect(find.byType(HomeShell), findsNothing);
    expect(find.text('Your session has expired. Please sign in again.'),
        findsOneWidget);
    // The failed refresh cleared the dead tokens.
    expect(api.accessToken, isNull);
    expect(api.refreshToken, isNull);
  });

  testWidgets('a refreshable 401 recovers without leaving the home shell (mob-15)',
      (tester) async {
    api.accessToken = 'expired-access-token';
    api.refreshToken = 'valid-refresh-token';
    api.client = MockClient((request) async {
      if (request.url.path.endsWith('/auth/refresh')) {
        return http.Response(
            jsonEncode({
              'access_token': 'rotated-access',
              'refresh_token': 'rotated-refresh',
              'user': {
                'id': 'u-1',
                'phone': '+923001234567',
                'role': 'owner',
              },
            }),
            200,
            headers: {'content-type': 'application/json'});
      }
      if (request.headers['Authorization'] == 'Bearer rotated-access') {
        // Review fix: retried requests get the same healthy shapes so the
        // home shell's screens render instead of crashing.
        if (request.url.path.endsWith('/dashboard/kpis')) {
          return http.Response(
              jsonEncode({
                'salesPaisa': 1000000,
                'orders': 5,
                'avgOrderPaisa': 200000,
                'lowStockCount': 0,
                'refundsPaisa': 0,
                'paymentMix': {'cash': 1000000},
                'lowStockItems': [],
              }),
              200,
              headers: {'content-type': 'application/json'});
        }
        if (request.url.path.endsWith('/products')) {
          return http.Response(jsonEncode({'data': [], 'total': 0}), 200,
              headers: {'content-type': 'application/json'});
        }
        if (request.url.path.endsWith('/orders')) {
          return http.Response(jsonEncode({'data': []}), 200,
              headers: {'content-type': 'application/json'});
        }
        if (request.url.path.endsWith('/returns')) {
          return http.Response(jsonEncode({'data': []}), 200,
              headers: {'content-type': 'application/json'});
        }
        return http.Response('{}', 200);
      }
      return http.Response('{"message":"Invalid or expired token"}', 401,
          headers: {'content-type': 'application/json'});
    });
    await tester.pumpWidget(const ClothMarketApp(signedIn: true));
    // Bounded pumps: HomeShell's periodic timers never settle in tests.
    for (var i = 0; i < 12; i += 1) {
      await tester.pump(const Duration(milliseconds: 250));
    }
    expect(find.byType(HomeShell), findsOneWidget);
    expect(find.byType(DevLoginScreen), findsNothing);
    expect(api.accessToken, 'rotated-access');
  });

  testWidgets('SYS3-MOB-005: a hard 401 shows the pending-sales banner on the login screen',
      (tester) async {
    api.accessToken = 'expired-access-token';
    api.refreshToken = 'expired-refresh-token';
    await pendingSales.enqueue(
      id: 'sale-1',
      items: [
        {'variantId': 'v-1', 'qty': 1, 'unitPricePaisa': 10000, 'name': 'x', 'sku': 'S-1'},
      ],
      payments: [
        {'method': 'cash', 'amountPaisa': 10000},
      ],
    );
    api.client = MockClient((request) async {
      return http.Response('{"message":"Invalid or expired token"}', 401,
          headers: {'content-type': 'application/json'});
    });
    await tester.pumpWidget(const ClothMarketApp(signedIn: true));
    for (var i = 0; i < 20; i += 1) {
      await tester.pump(const Duration(milliseconds: 250));
    }
    expect(find.byType(DevLoginScreen), findsOneWidget);
    expect(find.byType(HomeShell), findsNothing);
    // The session-expired redirect surfaces the unsynced-sale count so the
    // operator re-enters the SAME shop instead of stranding the sale.
    expect(find.textContaining('1 unsynced sale(s)'), findsOneWidget);
  });
}
