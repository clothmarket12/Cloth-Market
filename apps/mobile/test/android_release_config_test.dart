// SYS-MOB-002 / SYS-MOB-003: static guards for the Android release wiring.
// These files are configuration (not Dart), so a golden-style source assertion
// is what keeps a regression from silently deleting the hard-won release
// protections.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

import 'package:clothmarket_mobile/api.dart';

void main() {
  test('SYS-MOB-002: the MAIN manifest points at the network security config',
      () {
    final manifest =
        File('android/app/src/main/AndroidManifest.xml').readAsStringSync();
    expect(manifest,
        contains('android:networkSecurityConfig="@xml/network_security_config"'));
    expect(manifest, contains('android:usesCleartextTraffic="false"'));
  });

  test('SYS-MOB-002: cleartext is permitted only for local endpoints', () {
    final config = File(
            'android/app/src/main/res/xml/network_security_config.xml')
        .readAsStringSync();
    expect(config, contains('<base-config cleartextTrafficPermitted="false" />'));
    expect(config, contains('<domain-config cleartextTrafficPermitted="true">'));
    expect(config, contains('>localhost<'));
    expect(config, contains('>10.0.2.2<'));
  });

  test('SYS-MOB-002: the Dart release allow-list mirrors the NSC domain-config 1:1',
      () {
    final config = File(
            'android/app/src/main/res/xml/network_security_config.xml')
        .readAsStringSync();
    final domains = RegExp(r'<domain[^>]*>([^<]+)</domain>')
        .allMatches(config)
        .map((m) => m.group(1)!.trim())
        .toList();
    expect(domains, isNotEmpty);
    expect(
        domains.toSet(), kReleaseAndroidCleartextHosts,
        reason: 'lib/api.dart kReleaseAndroidCleartextHosts must be the exact '
            'domain-config host set the release build will actually permit');
    // A drift that emptied BOTH sides would still satisfy set equality, so pin
    // the concrete literal hosts too.
    expect(kReleaseAndroidCleartextHosts,
        {'localhost', '127.0.0.1', '10.0.2.2', '10.0.3.2'});
  });

  test('SYS-MOB-003: release is never debug-signed and fails without a keystore',
      () {
    final gradle =
        File('android/app/build.gradle.kts').readAsStringSync();
    expect(gradle, isNot(contains('signingConfigs.getByName("debug")')));
    expect(gradle, contains('signingConfigs'));
    expect(gradle, contains('create("release")'));
    expect(gradle, contains('GradleException'));
    expect(gradle, contains('isMinifyEnabled = true'));
    expect(gradle, contains('isShrinkResources = true'));
  });

  test('SYS-MOB-003: signing material is gitignored', () {
    final ignore = File('.gitignore').readAsStringSync();
    expect(ignore, contains('android/key.properties'));
    expect(ignore, contains('android/app/*.jks'));
  });
}
