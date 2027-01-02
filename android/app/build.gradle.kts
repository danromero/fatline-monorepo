plugins {
    id("com.android.application")
    kotlin("android")
    id("org.jetbrains.kotlin.plugin.compose")
}

val passkeyHost = providers.gradleProperty("fatlinePasskeyHost").orElse("").get()
require(passkeyHost.matches(Regex("[a-z0-9.-]*")))
val association = if (passkeyHost.isEmpty()) "[]" else
    """[{\"include\":\"https://$passkeyHost/.well-known/assetlinks.json\"}]"""

android {
    namespace = "tech.fatline.android"
    compileSdk = 36
    defaultConfig {
        applicationId = "tech.fatline.android"
        minSdk = 28
        targetSdk = 36
        versionCode = 13
        versionName = "0.1.12"
        buildConfigField("String", "PASSKEY_HOST", "\"$passkeyHost\"")
        resValue("string", "asset_statements", association)
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }
    buildTypes {
        debug { applicationIdSuffix = ".debug" }
        // For phones: what debug is, signed the same, but small and not debuggable, so Android compiles it ahead of time.
        create("optimized") {
            initWith(getByName("release"))
            applicationIdSuffix = ".debug"
            signingConfig = signingConfigs.getByName("debug")
            matchingFallbacks += "release"
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "optimized.pro")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures {
        compose = true
        buildConfig = true
        resValues = true
    }
    testOptions.unitTests.isIncludeAndroidResources = true
    packaging.resources.excludes += setOf("META-INF/versions/9/OSGI-INF/MANIFEST.MF")
}

dependencies {
    implementation(project(":core"))
    val compose = platform("androidx.compose:compose-bom:2025.10.01")
    implementation(compose)
    implementation("androidx.activity:activity-compose:1.11.0")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-core")
    implementation("androidx.lifecycle:lifecycle-viewmodel-ktx:2.9.4")
    implementation("androidx.credentials:credentials:1.5.0")
    testImplementation(compose)
    testImplementation("androidx.test.ext:junit:1.3.0")
    testImplementation("androidx.compose.ui:ui-test-junit4")
    testImplementation("org.robolectric:robolectric:4.16.1")
    androidTestImplementation(compose)
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
    androidTestImplementation("androidx.compose.ui:ui-test-junit4")
}

// Robolectric’s Android 16 needs JDK 21. Only the unit tests run on it.
tasks.withType<Test>().configureEach {
    javaLauncher = project.extensions.getByType<JavaToolchainService>().launcherFor { languageVersion = JavaLanguageVersion.of(21) }
}
