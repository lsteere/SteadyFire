// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

plugins {
    id("com.android.application")
}

// The signing key is an Actions secret (.github/workflows/helper.yml). Without it
// the build is unsigned and no phone will install it: a compile check.
val keystore: String? = System.getenv("HELPER_KEYSTORE_FILE")

android {
    namespace = "net.steadyfire.helper"
    // What it is compiled against, which OkHttp decides. targetSdk is the one that
    // changes how the app behaves: 37 asks for the local network permission.
    compileSdk = 37

    defaultConfig {
        applicationId = "net.steadyfire.helper"
        minSdk = 26
        targetSdk = 36
        versionName = providers.gradleProperty("helper.versionName").get()
        versionCode = providers.gradleProperty("helper.versionCode").get().toInt()
    }

    buildFeatures {
        buildConfig = true
    }

    signingConfigs {
        if (keystore != null) {
            create("release") {
                storeFile = file(keystore)
                storePassword = System.getenv("HELPER_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("HELPER_KEY_ALIAS")
                keyPassword = System.getenv("HELPER_KEYSTORE_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
            signingConfig = signingConfigs.findByName("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    lint {
        // Every string exists in English and Spanish, and stays that way.
        fatal += "MissingTranslation"
    }
}

dependencies {
    // The one dependency: Android has no WebSocket client of its own.
    implementation("com.squareup.okhttp3:okhttp:5.5.1")
}
