plugins {
  id("com.android.application")
  id("org.jetbrains.kotlin.android")
}

android {
  namespace = "com.azeem.maestroattendance"
  compileSdk = 35

  defaultConfig {
    applicationId = "com.azeem.maestroattendance"
    minSdk = 24
    targetSdk = 35
    versionCode = (System.getenv("MAESTRO_BUILD_NUMBER")?.toIntOrNull() ?: 11)
    versionName = "1.0.10"

    val appUrl = (project.findProperty("APP_URL") as String?)
      ?: "https://appassets.androidplatform.net/assets/web/index.html"

    buildConfigField("String", "APP_URL", "\"$appUrl\"")
    buildConfigField("String", "GITHUB_REPO", "\"Mhd-Azeem/iOS-team-maestro\"")
  }

  buildFeatures {
    buildConfig = true
  }

  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
  }

  kotlinOptions {
    jvmTarget = "17"
  }

  val keystorePath = System.getenv("KEYSTORE_FILE")
  val permanentReleaseSigning = if (!keystorePath.isNullOrBlank()) {
    signingConfigs.create("permanentRelease") {
      storeFile = file(keystorePath)
      storePassword = System.getenv("KEYSTORE_PASSWORD")
      keyAlias = System.getenv("KEY_ALIAS")
      keyPassword = System.getenv("KEY_PASSWORD")
    }
  } else null

  buildTypes {
    release {
      isMinifyEnabled = true
      isShrinkResources = true
      proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
      if (permanentReleaseSigning != null) {
        signingConfig = permanentReleaseSigning
      }
    }
  }
}

dependencies {
  testImplementation("junit:junit:4.13.2")
  implementation("androidx.core:core-ktx:1.15.0")
  implementation("androidx.appcompat:appcompat:1.7.0")
  implementation("com.google.android.material:material:1.12.0")
  implementation("androidx.webkit:webkit:1.12.1")
}
