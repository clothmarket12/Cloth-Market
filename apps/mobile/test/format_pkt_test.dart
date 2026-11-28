import 'package:clothmarket_mobile/api.dart';
import 'package:flutter_test/flutter_test.dart';

/// cs-05: PKT timestamp parity — golden vectors mirrored from
/// packages/shared/golden-vectors.json "pkt".
void main() {
  test('formatPktDateTime renders Asia/Karachi times', () {
    expect(formatPktDateTime('2026-11-21T18:59:59.999Z'), '21 Nov 2026, 11:59 pm PKT');
    expect(formatPktDateTime('2026-11-21T19:00:00.000Z'), '22 Nov 2026, 12:00 am PKT');
    expect(formatPktDateTime('2026-11-21T21:30:00.000Z'), '22 Nov 2026, 02:30 am PKT');
    expect(formatPktDateTime('2026-11-21T23:59:59.999Z'), '22 Nov 2026, 04:59 am PKT');
    expect(formatPktDateTime('2026-11-22T00:00:00.000Z'), '22 Nov 2026, 05:00 am PKT');
    expect(formatPktDateTime(''), '');
    expect(formatPktDateTime('not-a-date'), '');
  });
}
