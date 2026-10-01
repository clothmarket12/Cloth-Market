import 'package:flutter_test/flutter_test.dart';

import 'package:clothmarket_mobile/main.dart';

void main() {
  testWidgets('app boots to the dev login screen', (WidgetTester tester) async {
    await tester.pumpWidget(const ClothMarketApp());
    expect(find.text('ClothMarket POS'), findsOneWidget);
    expect(find.text('Continue'), findsOneWidget);
  });
}
