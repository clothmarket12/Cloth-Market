# SYS-MOB-003: release minification (R8) keep rules.
#
# Flutter's engine and plugin registration are reachable only through JNI /
# reflection, so R8 must not strip them. Plugin entry points
# (flutter_secure_storage, mobile_scanner, share_plus, app_links,
# connectivity_plus, sentry_flutter, path_provider) are referenced by the
# generated PluginRegistrant and kept by the wildcard rules below.
-keep class io.flutter.app.** { *; }
-keep class io.flutter.embedding.** { *; }
-keep class io.flutter.plugin.** { *; }
-keep class io.flutter.util.** { *; }
-keep class io.flutter.view.** { *; }
-keep class io.flutter.** { *; }
-keep class io.flutter.plugins.** { *; }

# Keep any Dart-callable channel names/classes registered by plugins.
-keepclassmembers class * {
    @io.flutter.plugin.common.PluginRegistry.Registrar <fields>;
}

# Flutter's deferred-components support references the optional Play Core
# libraries; this app does not use deferred components, so those references
# are absent at R8 time (the standard Flutter recommendation).
-dontwarn com.google.android.play.core.**
-dontwarn io.flutter.embedding.engine.deferredcomponents.**
