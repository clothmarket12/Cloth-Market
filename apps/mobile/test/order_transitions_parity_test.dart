import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

import 'package:clothmarket_mobile/screens/orders_screen.dart';

void main() {
  test('direct order transitions match the shared golden vector (ARCH-012)', () {
    // flutter test runs with CWD = apps/mobile (CI working-directory matches);
    // fall back to the repo-root-relative path for other invocations.
    var file = File('../../packages/shared/golden-vectors.json');
    if (!file.existsSync()) {
      file = File('packages/shared/golden-vectors.json');
    }
    expect(file.existsSync(), isTrue,
        reason: 'run flutter test from apps/mobile so the shared fixture resolves');
    final json = jsonDecode(file.readAsStringSync()) as Map<String, dynamic>;
    final vectorsJson = json['directOrderTransitions'];
    expect(vectorsJson, isNotNull,
        reason: 'golden-vectors.json is missing the directOrderTransitions section');
    final vectors = (vectorsJson as Map<String, dynamic>)
        .map((k, v) => MapEntry(k, List<String>.from(v as List)));
    expect(directOrderTransitions, equals(vectors));
  });
}
