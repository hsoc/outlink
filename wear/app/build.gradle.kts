import java.util.Properties
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
}

val versionProperties = Properties().apply {
    rootProject.file("version.properties").inputStream().use { load(it) }
}
val wearVersionName = versionProperties.getProperty("versionName")
val wearVersionCode = versionProperties.getProperty("versionCode").toInt()

val signingPropertiesFile = providers.gradleProperty("wearSigningProperties").orNull
val signingProperties = Properties().apply {
    signingPropertiesFile?.let { file(it) }?.takeIf { it.isFile }?.inputStream()?.use { load(it) }
}
val testingSignature = providers.gradleProperty("wearTesting").orNull == "true"

android {
    namespace = "io.github.hsoc.outlink.wear"
    compileSdk = 37

    defaultConfig {
        applicationId = "io.github.hsoc.outlink"
        minSdk = 30
        targetSdk = 37
        versionCode = wearVersionCode
        versionName = wearVersionName
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    signingConfigs {
        create("release") {
            if (signingProperties.isNotEmpty()) {
                storeFile = file(signingProperties.getProperty("storeFile"))
                storePassword = signingProperties.getProperty("storePassword")
                keyAlias = signingProperties.getProperty("keyAlias")
                keyPassword = signingProperties.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        getByName("release") {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            // A signed release uses the Play upload key. Without credentials a
            // testing build is signed by the generated debug key so the APK can
            // still be installed on a watch.
            signingConfig = when {
                signingProperties.isNotEmpty() -> signingConfigs.getByName("release")
                testingSignature -> signingConfigs.getByName("debug")
                else -> null
            }
        }
    }

    buildFeatures {
        compose = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    packaging {
        resources.excludes += setOf("/META-INF/{AL2.0,LGPL2.1}")
    }

    testOptions {
        unitTests.isIncludeAndroidResources = true
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
    }
}

dependencies {
    val wearCompose = "1.7.2"
    implementation("androidx.wear.compose:compose-material3:$wearCompose")
    implementation("androidx.wear.compose:compose-foundation:$wearCompose")
    implementation("androidx.activity:activity-compose:1.13.0")
    implementation("androidx.core:core-ktx:1.19.1")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.11.1")
    implementation("androidx.datastore:datastore-preferences:1.2.1")
    implementation("androidx.wear:wear-input:1.2.0")
    implementation("com.google.android.gms:play-services-wearable:20.0.1")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.11.0")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20250517")
}
