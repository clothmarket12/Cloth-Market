/// ARCH-013 Dart port of packages/shared/src/contracts.ts PHONE_PATTERN: the
/// single raw-input phone gate shared by every API DTO (auth, customers, POS,
/// storefront, staff). Accepts +92, 0092, 03XX with optional spaces/hyphens.
///
/// The POS captures an optional customer phone at charge time; it must reject
/// here exactly what the server's @Matches(PHONE_PATTERN) would reject at
/// replay time, otherwise an offline-queued sale strands permanently with no
/// way to fix the phone (SYS4-MOB-001).
final RegExp customerPhonePattern = RegExp(r'^\+?[0-9\s-]{10,18}$');

/// True when [phone] is empty (the POS customer phone is optional) or matches
/// the server's PHONE_PATTERN. The value is trimmed exactly like the capture
/// path already trims it before enqueue/replay.
bool isValidCustomerPhone(String? phone) {
  final trimmed = phone?.trim() ?? '';
  return trimmed.isEmpty || customerPhonePattern.hasMatch(trimmed);
}
