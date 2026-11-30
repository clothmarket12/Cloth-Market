import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:clothmarket_mobile/api.dart';
import 'package:clothmarket_mobile/offline_queue.dart';
import 'package:clothmarket_mobile/screens/home_shell.dart';
import 'package:clothmarket_mobile/screens/notifications_screen.dart';
import 'package:clothmarket_mobile/widgets/notif_bell.dart';

import 'localized_app.dart';

// PERF-014: every request touching a /pos/ path during a widget test lands
// here, so the empty-queue test can assert zero sync traffic.
final List<String> posRequestLog = <String>[];

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    await pendingSales.clear();
    await pendingSales.load();
    posRequestLog.clear();
    // mob-16/24: the shared globals are module state — reset them so no test
    // inherits another test's badge count or pending deep link.
    unreadBadge.count.value = 0;
    pendingNavTarget.value = null;
    // PERF-014 review fix (CRITICAL): HomeShell subscribes to the
    // connectivity stream in initState; without this mock the EventChannel's
    // 'listen' call reports a MissingPluginException asynchronously and
    // FAILS every widget test that pumps HomeShell. 'check' answers the
    // checkConnectivity() probe with wifi.
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(
      const MethodChannel('dev.fluttercommunity.plus/connectivity'),
      (call) async => call.method == 'check' ? <String>['wifi'] : null,
    );
    // mob-24: app_links has no test implementation — stub both channels.
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(
      const MethodChannel('com.llfbandit.app_links/messages'),
      (call) async => null,
    );
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockStreamHandler(
      const EventChannel('com.llfbandit.app_links/events'),
      MockStreamHandler.inline(onListen: (args, sink) {}, onCancel: (args) {}),
    );

    api.client = MockClient((request) async {
      if (request.url.path.contains('/pos/')) {
        posRequestLog.add(request.method + ' ' + request.url.path);
      }
      if (request.url.path.endsWith('/notifications/unread-count')) {
        return http.Response(jsonEncode({'count': 0}), 200,
            headers: {'content-type': 'application/json'});
      }
      if (request.url.path.endsWith('/notifications')) {
        return http.Response(jsonEncode([]), 200,
            headers: {'content-type': 'application/json'});
      }
      if (request.url.path.endsWith('/products')) {
        return http.Response(jsonEncode({'data': [], 'total': 0}), 200, headers: {'content-type': 'application/json'});
      }
      if (request.url.path.endsWith('/orders')) {
        return http.Response(jsonEncode({'data': []}), 200, headers: {'content-type': 'application/json'});
      }
      if (request.url.path.endsWith('/returns')) {
        return http.Response(jsonEncode({'data': []}), 200, headers: {'content-type': 'application/json'});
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
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{}', 200);
    });
  });

  tearDown(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(
      const MethodChannel('dev.fluttercommunity.plus/connectivity'),
      null,
    );
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(
      const MethodChannel('com.llfbandit.app_links/messages'),
      null,
    );
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockStreamHandler(
      const EventChannel('com.llfbandit.app_links/events'),
      null,
    );
    unreadBadge.count.value = 0;
    pendingNavTarget.value = null;
  });

  testWidgets('HomeShell renders 5 navigation destinations and navigates smoothly', (WidgetTester tester) async {
    await tester.pumpWidget(
      localizedApp(const HomeShell()),
    );
    await tester.pumpAndSettle();

    // Verify 5 NavigationBar destinations
    expect(find.byType(NavigationBar), findsOneWidget);
    expect(find.text('POS'), findsOneWidget);
    expect(find.text('Inventory'), findsOneWidget);
    expect(find.text('Orders'), findsOneWidget);
    expect(find.text('Returns'), findsOneWidget);
    expect(find.text('Today'), findsOneWidget);

    // Initial screen is POS
    expect(find.text('Scan & Sell'), findsOneWidget);

    // Navigate to Inventory tab (index 1)
    await tester.tap(find.text('Inventory'));
    await tester.pumpAndSettle();
    expect(find.text('Inventory & Stock'), findsOneWidget);

    // Navigate to Returns tab (index 3)
    await tester.tap(find.text('Returns'));
    await tester.pumpAndSettle();
    expect(find.text('Return Requests'), findsOneWidget);

    // Navigate to Today tab (index 4)
    await tester.tap(find.widgetWithText(NavigationDestination, 'Today'));
    await tester.pumpAndSettle();
    expect(find.text('Sales today'), findsOneWidget);

    // Tap Low stock card -> routes to Inventory (tab 1)
    await tester.tap(find.text('Low stock'));
    await tester.pumpAndSettle();
    expect(find.text('Inventory & Stock'), findsOneWidget);

    // Return to Today tab
    await tester.tap(find.widgetWithText(NavigationDestination, 'Today'));
    await tester.pumpAndSettle();

    // Scroll until Refunds card is visible, then tap -> routes to Returns (tab 3)
    await tester.ensureVisible(find.text('Refunds'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Refunds'));
    await tester.pumpAndSettle();
    expect(find.text('Return Requests'), findsOneWidget);
  });

  testWidgets('HomeShell makes no sync requests while the queue is empty', (WidgetTester tester) async {
    await tester.pumpWidget(
      localizedApp(const HomeShell()),
    );
    await tester.pumpAndSettle();
    await tester.pump(const Duration(seconds:45)); // > 2 old poll ticks
    // Only the sync endpoints count — the POS tab itself legitimately loads
    // /pos/tax-classes on mount.
    bool isSyncPath(String e) =>
        e.contains('/pos/checkout') || e.contains('/pos/carts') || e.contains('/pos/quote');
    expect(posRequestLog.where(isSyncPath), isEmpty);
  });

  testWidgets('mob-16: each tab renders exactly one AppBar (the active screen only)', (WidgetTester tester) async {
    await tester.pumpWidget(localizedApp(const HomeShell()));
    await tester.pumpAndSettle();
    // IndexedStack keeps every child mounted, but only the ACTIVE tab's
    // AppBar is onstage (finders skip offstage by default).
    expect(find.byType(AppBar), findsOneWidget);
    for (final label in ['Inventory', 'Orders', 'Returns', 'Today']) {
      await tester.tap(find.text(label));
      await tester.pumpAndSettle();
      expect(find.byType(AppBar), findsOneWidget, reason: 'after tapping $label');
    }
  });

  testWidgets('mob-16: the bell badge renders the unread count', (WidgetTester tester) async {
    api.client = MockClient((request) async {
      // Every IndexedStack tab mounts and fetches — keep the shell shapes
      // renderable while only the unread count changes.
      if (request.url.path.endsWith('/notifications/unread-count')) {
        return http.Response(jsonEncode({'count': 3}), 200,
            headers: {'content-type': 'application/json'});
      }
      if (request.url.path.endsWith('/notifications')) {
        return http.Response(jsonEncode([]), 200,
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
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{}', 200);
    });
    await tester.pumpWidget(localizedApp(const HomeShell()));
    await tester.pumpAndSettle();
    expect(find.byType(Badge), findsOneWidget);
    expect(find.text('3'), findsOneWidget);
  });

  testWidgets('mob-16: tapping the bell pushes the notifications inbox', (WidgetTester tester) async {
    await tester.pumpWidget(localizedApp(const HomeShell()));
    await tester.pumpAndSettle();
    await tester.tap(find.byType(NotifBell));
    await tester.pumpAndSettle();
    expect(find.byType(NotificationsScreen), findsOneWidget);
    expect(find.text('No notifications yet.'), findsOneWidget);
  });

  testWidgets('mob-24: a pending nav target switches to the Orders tab with the search prefilled', (WidgetTester tester) async {
    await tester.pumpWidget(localizedApp(const HomeShell()));
    await tester.pumpAndSettle();
    pendingNavTarget.value = const NotificationTarget(tab: 2, search: 'ORD-2026-00077');
    await tester.pumpAndSettle();
    final navBar = tester.widget<NavigationBar>(find.byType(NavigationBar));
    expect(navBar.selectedIndex, 2);
    final field = tester.widget<TextField>(find.byType(TextField).first);
    expect(field.controller?.text, 'ORD-2026-00077');
  });

  testWidgets('AUD-C1-034: a deep link buffered BEFORE the shell mounts (signed-out cold start) is applied after sign-in', (WidgetTester tester) async {
    // Simulate the app-root capture (startDeepLinkCapture) having buffered the
    // cold-start link while the app was on DevLoginScreen: the target is set
    // BEFORE HomeShell mounts, and the shell must drain it on mount.
    pendingNavTarget.value = const NotificationTarget(tab: 1, search: 'SKU-COLD');
    await tester.pumpWidget(localizedApp(const HomeShell()));
    await tester.pumpAndSettle();
    final navBar = tester.widget<NavigationBar>(find.byType(NavigationBar));
    expect(navBar.selectedIndex, 1, reason: 'buffered target applied on mount');
    final field = tester.widget<TextField>(find.byType(TextField).first);
    expect(field.controller?.text, 'SKU-COLD', reason: 'search seed from the buffered link');
    expect(pendingNavTarget.value, isNull, reason: 'buffer drained exactly once');
  });

  testWidgets('AUD-C4-021: the sync timer pauses while a dead-letter dialog is open', (WidgetTester tester) async {
    // A failed (dead-letter) sale plus a pending one: the pending sale arms
    // the home-shell timer, whose syncNow() would also retry the failed sale.
    await pendingSales.enqueue(
      id: 'failed-dead-letter',
      items: [
        {'variantId': 'var-f', 'qty': 1, 'unitPricePaisa': 100000},
      ],
      payments: [
        {'method': 'cash', 'amountPaisa': 100000},
      ],
    );
    pendingSales.items.first.status = 'failed';
    pendingSales.items.first.lastError = 'ApiException(409): STOCK_INSUFFICIENT';
    await pendingSales.enqueue(
      id: 'pending-one',
      items: [
        {'variantId': 'var-p', 'qty': 1, 'unitPricePaisa': 100000},
      ],
      payments: [
        {'method': 'cash', 'amountPaisa': 100000},
      ],
    );

    // The dead-letter dialog is open for the duration.
    pendingSales.beginResolutionDialog();
    addTearDown(pendingSales.endResolutionDialog);

    await tester.pumpWidget(localizedApp(const HomeShell()));
    await tester.pumpAndSettle();
    await tester.pump(const Duration(seconds: 45)); // > the 15s backoff tick

    bool isSyncPath(String e) =>
        e.contains('/pos/checkout') ||
        e.contains('/pos/carts') ||
        e.contains('/pos/quote');
    expect(posRequestLog.where(isSyncPath), isEmpty,
        reason: 'no retry may run while the resolution dialog is open');

    // Closing the dialog re-arms the timer; the next tick syncs the queue.
    pendingSales.endResolutionDialog();
    await tester.pump();
    await tester.pump(const Duration(seconds: 16));
    await tester.pumpAndSettle();
    expect(posRequestLog.where(isSyncPath), isNotEmpty,
        reason: 'sync resumes once the dialog closes');
  });
}
