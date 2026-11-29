import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:clothmarket_mobile/api.dart';
import 'package:clothmarket_mobile/deep_links.dart';
import 'package:clothmarket_mobile/screens/notifications_screen.dart';

import 'localized_app.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() {
    SharedPreferences.setMockInitialValues({});
  });

  Map<String, dynamic> notif({
    required String id,
    required String template,
    required Map<String, dynamic> payload,
    String? readAt,
    String createdAt = '2026-11-24T10:00:00Z',
  }) =>
      {
        'id': id,
        'channel': 'in_app',
        'template': template,
        'payload': payload,
        'status': 'sent',
        'readAt': readAt,
        'createdAt': createdAt,
      };

  testWidgets('renders list with unread styling for readAt: null items',
      (WidgetTester tester) async {
    api.client = MockClient((request) async {
      if (request.url.path.endsWith('/notifications')) {
        return http.Response(
          jsonEncode([
            notif(
              id: 'n1',
              template: 'sale_completed',
              payload: {'order': 'ORD-2026-00010', 'total': 275000},
            ),
            notif(
              id: 'n2',
              template: 'low_stock',
              payload: {'sku': 'KAM-01', 'stock': 3},
              readAt: '2026-11-24T09:30:00Z',
            ),
          ]),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{"error":"not found"}', 404);
    });

    await tester.pumpWidget(localizedApp(const NotificationsScreen()));
    await tester.pumpAndSettle();

    // Client-side message rendering: payload values (numbers/codes via
    // LtrText) are visible inside the localized template sentences.
    expect(find.text('ORD-2026-00010'), findsOneWidget);
    expect(find.text('Rs 2,750.00'), findsOneWidget);
    expect(find.text('KAM-01'), findsOneWidget);
    expect(find.text('3'), findsOneWidget);

    // Unread item has a colored leading dot; read item's dot is transparent.
    final unreadDot =
        tester.widget<Container>(find.byKey(const ValueKey('dot-n1')));
    final readDot =
        tester.widget<Container>(find.byKey(const ValueKey('dot-n2')));
    expect((unreadDot.decoration! as BoxDecoration).color,
        isNot(Colors.transparent));
    expect((readDot.decoration! as BoxDecoration).color, Colors.transparent);

    // Unread title is bolder than the read title.
    final unreadTitle =
        tester.widget<Text>(find.byKey(const ValueKey('msg-n1')));
    final readTitle =
        tester.widget<Text>(find.byKey(const ValueKey('msg-n2')));
    expect(unreadTitle.textSpan!.style!.fontWeight, FontWeight.w700);
    expect(readTitle.textSpan!.style!.fontWeight, isNot(FontWeight.w700));
  });

  testWidgets('tapping an unread item POSTs /:id/read and clears unread style',
      (WidgetTester tester) async {
    var readPosted = false;
    api.client = MockClient((request) async {
      if (request.url.path.endsWith('/notifications')) {
        return http.Response(
          jsonEncode([
            notif(
              id: 'n1',
              template: 'order_placed',
              payload: {'order': 'ORD-2026-00011', 'total': 4900},
            ),
          ]),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      if (request.url.path.endsWith('/notifications/n1/read')) {
        expect(request.method, 'POST');
        readPosted = true;
        return http.Response(
          jsonEncode({'id': 'n1', 'readAt': '2026-11-24T10:05:00Z'}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{"error":"not found"}', 404);
    });

    await tester.pumpWidget(localizedApp(const NotificationsScreen()));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const ValueKey('msg-n1')));
    await tester.pumpAndSettle();

    expect(readPosted, isTrue);
    // Optimistic update cleared the unread dot.
    final dot = tester.widget<Container>(find.byKey(const ValueKey('dot-n1')));
    expect((dot.decoration! as BoxDecoration).color, Colors.transparent);
  });

  testWidgets('mark-all-read action POSTs /read-all', (WidgetTester tester) async {
    var readAllPosted = false;
    api.client = MockClient((request) async {
      if (request.url.path.endsWith('/notifications')) {
        return http.Response(
          jsonEncode([
            notif(
              id: 'n1',
              template: 'order_cancelled',
              payload: {'order': 'ORD-2026-00012'},
            ),
          ]),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      if (request.url.path.endsWith('/notifications/read-all')) {
        expect(request.method, 'POST');
        readAllPosted = true;
        return http.Response(
          jsonEncode({'count': 1}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{"error":"not found"}', 404);
    });

    await tester.pumpWidget(localizedApp(const NotificationsScreen()));
    await tester.pumpAndSettle();

    await tester.tap(find.byIcon(Icons.done_all));
    await tester.pumpAndSettle();

    expect(readAllPosted, isTrue);
  });

  testWidgets('shows empty state message when the list is empty',
      (WidgetTester tester) async {
    api.client = MockClient((request) async {
      if (request.url.path.endsWith('/notifications')) {
        return http.Response(
          jsonEncode([]),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{"error":"not found"}', 404);
    });

    await tester.pumpWidget(localizedApp(const NotificationsScreen()));
    await tester.pumpAndSettle();

    expect(find.text('No notifications yet.'), findsOneWidget);
  });

  testWidgets('mob-24: tapping a tile fires onOpen with the template+payload AND still marks it read',
      (WidgetTester tester) async {
    var readPosted = false;
    String? openedTemplate;
    Map<String, dynamic>? openedPayload;
    api.client = MockClient((request) async {
      if (request.url.path.endsWith('/notifications')) {
        return http.Response(
          jsonEncode([
            notif(
              id: 'n1',
              template: 'order_placed',
              payload: {'order': 'ORD-2026-00042', 'total': 4900},
            ),
          ]),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      if (request.url.path.endsWith('/notifications/n1/read')) {
        readPosted = true;
        return http.Response(jsonEncode({'id': 'n1'}), 200,
            headers: {'content-type': 'application/json'});
      }
      return http.Response('{"error":"not found"}', 404);
    });

    await tester.pumpWidget(
      localizedApp(
        NotificationsScreen(
          onOpen: (template, payload) {
            openedTemplate = template;
            openedPayload = payload;
          },
        ),
      ),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const ValueKey('msg-n1')));
    await tester.pumpAndSettle();

    expect(readPosted, isTrue);
    expect(openedTemplate, 'order_placed');
    expect(openedPayload, {'order': 'ORD-2026-00042', 'total': 4900});
  });

  test('mob-24: notificationTarget maps templates to tab+search seeds', () {
    expect(
      notificationTarget('low_stock', {'sku': 'KUR-1'})?.tab,
      1,
    );
    expect(
      notificationTarget('low_stock', {'sku': 'KUR-1'})?.search,
      'KUR-1',
    );
    expect(notificationTarget('low_stock', {}), isNull);
    for (final template in [
      'order_placed',
      'order_shipped',
      'order_delivered',
      'order_cancelled',
      'pickup_code_issued',
      'return_approved',
      'return_rejected',
    ]) {
      final target = notificationTarget(template, {'order': 'ORD-9'});
      expect(target, isNotNull, reason: template);
      expect(target!.tab, 2, reason: template);
      expect(target.search, 'ORD-9', reason: template);
    }
    expect(notificationTarget('order_placed', {}), isNull);
    expect(notificationTarget('unknown_template', {'order': 'ORD-9'}), isNull);
    // sale_completed carries {order, total} but deliberately maps to null.
    expect(
      notificationTarget('sale_completed', {'order': 'ORD-9', 'total': 100}),
      isNull,
    );
  });

  test('mob-24: parseDeepLink accepts clothmarket://open/orders|stock and rejects everything else', () {
    final orders = parseDeepLink(Uri.parse('clothmarket://open/orders/ORD-2026-1'));
    expect(orders?.tab, 2);
    expect(orders?.search, 'ORD-2026-1');
    final stock = parseDeepLink(Uri.parse('clothmarket://open/stock/KUR-1'));
    expect(stock?.tab, 1);
    expect(stock?.search, 'KUR-1');
    expect(parseDeepLink(Uri.parse('https://clothmarket.pk/open/orders/x')), isNull);
    expect(parseDeepLink(Uri.parse('clothmarket://other/orders/x')), isNull);
    expect(parseDeepLink(Uri.parse('clothmarket://open/orders')), isNull);
  });
}
