import java.util.Properties

plugins {
    id("com.android.application")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

// SYS-MOB-003: release signing. The upload keystore and its passwords live
// OUTSIDE version control in android/key.properties (gitignored); the keystore
// file itself lives at android/app/clothmarket-release.jks (also gitignored).
// Generate/restore it per apps/mobile/README.md. CI supplies the same values
// from repository secrets.
val keystorePropertiesFile = rootProject.file("key.properties")
val keystoreProperties = Properties()
val hasReleaseKeystore = keystorePropertiesFile.exists()
if (hasReleaseKeystore) {
    keystorePropertiesFile.inputStream().use { keystoreProperties.load(it) }
}

android {
    namespace = "com.clothmarket.clothmarket_mobile"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = "28.2.13676358"

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    defaultConfig {
        // TODO: Specify your own unique Application ID (https://developer.android.com/studio/build/application-id.html).
        applicationId = "com.clothmarket.clothmarket_mobile"
        // You can update the following values to match your application needs.
        // For more information, see: https://flutter.dev/to/review-gradle-config.
        minSdk = flutter.minSdkVersion
        targetSdk = flutter.targetSdkVersion
        // Uses the version code from pubspec.yaml. When using split APKs, 1000 * ABI_VERSION
        // is added automatically by Flutter. (https://developer.android.com/studio/build/configure-apk-splits#configure-APK-versions)
        // You can force using the value of versionCode by specifying the `-P force-version-code-ignoring-abi=true`
        // flag during build.
        versionCode = flutter.versionCode
        versionName = flutter.versionName
    }

    signingConfigs {
        if (hasReleaseKeystore) {
            create("release") {
                keyAlias = keystoreProperties["keyAlias"] as String
                keyPassword = keystoreProperties["keyPassword"] as String
                storeFile = file(keystoreProperties["storeFile"] as String)
                storePassword = keystoreProperties["storePassword"] as String
            }
        }
    }

    buildTypes {
        release {
            // SYS-MOB-003: never fall back to the debug keystore. Without
            // key.properties the release config is null AND the task-graph
            // guard below fails the build loudly.
            signingConfig =
                if (hasReleaseKeystore) signingConfigs.getByName("release") else null
            // SYS-MOB-003: enable R8 minify + resource shrinking for release.
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
        }
    }
}

// SYS-MOB-003: a release build without a configured keystore must FAIL, not
// silently ship debug-signed (attack-replaceable) or unsigned. Checked at the
// task graph so ordinary debug/profile builds keep working on machines that
// have no keystore.
gradle.taskGraph.whenReady {
    val releaseRequested = allTasks.any {
        it.project == project && it.name.contains("Release")
    }
    if (releaseRequested && !hasReleaseKeystore) {
        throw GradleException(
            "Release build requires android/key.properties " +
                "(storeFile, storePassword, keyAlias, keyPassword). " +
                "See apps/mobile/README.md §Release signing (SYS-MOB-003). " +
                "Refusing to build a release without a real signing key."
        )
    }
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    }
}

flutter {
    source = "../.."
}
