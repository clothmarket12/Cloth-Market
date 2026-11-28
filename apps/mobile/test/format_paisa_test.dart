import 'dart:convert';
import 'dart:io';

import 'package:clothmarket_mobile/api.dart';
import 'package:flutter_test/flutter_test.dart';

/// cs-04: golden-vector parity with packages/shared/golden-vectors.json —
/// the single source of truth the TS formatter tests consume too.
void main() {
  test('formatPaisa matches every shared golden vector', () {
    // flutter test runs with CWD = apps/mobile (CI working-directory matches).
    var file = File('../../packages/shared/golden-vectors.json');
    if (!file.existsSync()) {
      file = File('packages/shared/golden-vectors.json');
    }
    expect(file.existsSync(), isTrue,
        reason: 'the shared golden-vectors fixture could not be resolved');
    final json = jsonDecode(file.readAsStringSync()) as Map<String, dynamic>;
    final vectors = (json['formatPaisa'] as List<dynamic>)
        .cast<Map<String, dynamic>>();

    for (final v in vectors) {
      // Review fix: pass the raw num so fractional vectors test the same
      // input the TS suite does (no silent toInt truncation).
      expect(
        formatPaisa(v['input'] as num),
        v['expected'],
        reason: 'golden vector input=${v['input']}',
      );
    }
  });

  // JSON cannot encode NaN/Infinity, so the non-finite guard is unit-tested.
  test('formatPaisa guards non-finite input like the shared formatter', () {
    expect(formatPaisa(double.nan), 'Rs 0.00');
    expect(formatPaisa(double.infinity), 'Rs 0.00');
    expect(formatPaisa(double.negativeInfinity), 'Rs 0.00');
  });

  test('fractional paisa rounds with JS Math.round parity', () {
    expect(formatPaisa(150.5), 'Rs 1.51');
    expect(formatPaisa(-150.5), '-Rs 1.50'); // JS: Math.round(-150.5) === -150
  });
}
