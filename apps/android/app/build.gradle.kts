import java.text.SimpleDateFormat
import java.util.Date
import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Player URL is supplied at build time: ./gradlew assembleDebug -PplayerUrl=https://tablo.example.org/
val allowUrlEdit: Boolean = (project.findProperty("allowUrlEdit") as String?) == "true"
val playerUrl: String = (project.findProperty("playerUrl") as String?) ?: "https://medtablo.example.com/"

// Release signing: keystore.properties (git-ignored) or MEDTABLO_* env vars. Never commit secrets.
//   storeFile, storePassword, keyAlias, keyPassword  <->  MEDTABLO_KEYSTORE, MEDTABLO_KEYSTORE_PASSWORD,
//   MEDTABLO_KEY_ALIAS, MEDTABLO_KEY_PASSWORD
val keystoreProps = Properties().apply {
    val f = rootProject.file("keystore.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}
fun signingValue(prop: String, env: String): String? =
    (keystoreProps.getProperty(prop) ?: System.getenv(env))?.takeIf { it.isNotBlank() }
val storeFilePath = signingValue("storeFile", "MEDTABLO_KEYSTORE")
val storePass = signingValue("storePassword", "MEDTABLO_KEYSTORE_PASSWORD")
val keyAliasValue = signingValue("keyAlias", "MEDTABLO_KEY_ALIAS")
val keyPass = signingValue("keyPassword", "MEDTABLO_KEY_PASSWORD")
val signingConfigured = listOf(storeFilePath, storePass, keyAliasValue, keyPass).all { it != null } &&
    file(storeFilePath!!).exists()

android {
    namespace = "ua.medtablo.player"
    compileSdk = 34

    defaultConfig {
        applicationId = "ua.medtablo.player"
        // Android 9 (API 28): modern updatable WebView with Service Worker + IndexedDB, per android-tv skill.
        minSdk = 28
        targetSdk = 34
        // versionCode = yyMMddHH of the build (monotonic), override with -PversionCode=N
        versionCode = (project.findProperty("versionCode") as String?)?.toInt()
            ?: SimpleDateFormat("yyMMddHH").format(Date()).toInt()
        // Raise with every release: the cabinet shows it per screen (docs/ANDROID.md).
        versionName = "0.2.0"
        buildConfigField("String", "PLAYER_URL", "\"$playerUrl\"")
        buildConfigField("boolean", "ALLOW_URL_EDIT", allowUrlEdit.toString())
    }

    signingConfigs {
        if (signingConfigured) {
            create("release") {
                storeFile = file(storeFilePath!!)
                storePassword = storePass
                keyAlias = keyAliasValue
                keyPassword = keyPass
                enableV1Signing = true
                enableV2Signing = true
                enableV3Signing = true
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            vcsInfo { include = false }
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            if (signingConfigured) signingConfig = signingConfigs.getByName("release")
        }
    }

    buildFeatures { buildConfig = true }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }

    lint { abortOnError = true }
}

dependencies {
    testImplementation("junit:junit:4.13.2")
}

// Fail early and clearly when a release build is requested without signing or with a non-https URL.
gradle.taskGraph.whenReady {
    val releaseRequested = allTasks.any { it.project == project && (it.name == "assembleRelease" || it.name == "packageRelease") }
    if (releaseRequested) {
        if (!playerUrl.startsWith("https://")) {
            throw GradleException("playerUrl must be https:// for release builds, got: $playerUrl")
        }
        if (!signingConfigured) {
            throw GradleException(
                "Release signing is not configured. Create apps/android/keystore.properties " +
                    "(storeFile, storePassword, keyAlias, keyPassword) or set MEDTABLO_KEYSTORE, " +
                    "MEDTABLO_KEYSTORE_PASSWORD, MEDTABLO_KEY_ALIAS, MEDTABLO_KEY_PASSWORD. See README.md.",
            )
        }
    }
}
