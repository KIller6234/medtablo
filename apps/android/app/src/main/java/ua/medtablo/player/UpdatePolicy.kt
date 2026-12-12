package ua.medtablo.player

import java.io.File
import java.io.InputStream
import java.security.MessageDigest
import java.net.URI

/** What the server offers (`GET /api/android/update`). Already parsed, not yet trusted. */
data class UpdateOffer(
    val versionName: String,
    val versionCode: Long,
    val sha256: String,
    val sizeBytes: Long,
    val mandatory: Boolean,
    val path: String,
)

/**
 * Pure rules of the OTA update (ADR 0025), unit-tested. Nothing here touches Android classes, so
 * every decision can be checked on the JVM.
 */
object UpdatePolicy {
    const val MAX_APK_BYTES = 150L * 1024 * 1024
    const val NORMAL_INTERVAL_MS = 6L * 60 * 60 * 1000
    const val MANDATORY_INTERVAL_MS = 30L * 60 * 1000
    const val START_DELAY_MS = 60_000L
    /** While an alert (or its "all clear" screen) is shown, ask again soon instead of waiting hours. */
    const val ALERT_RETRY_MS = 5L * 60 * 1000

    private val SHA256_RE = Regex("^[0-9a-f]{64}$")
    private val PATH_RE = Regex("^/api/android/apk/[A-Za-z0-9_-]{1,40}$")

    /** Is the offer sane and newer than what runs? Anything odd is ignored, never installed. */
    fun isAcceptable(offer: UpdateOffer, currentVersionCode: Long): Boolean =
        offer.versionCode > currentVersionCode &&
            offer.sizeBytes in 1..MAX_APK_BYTES &&
            SHA256_RE.matches(offer.sha256) &&
            PATH_RE.matches(offer.path)

    /**
     * The download URL: the offer's path on the player's own origin. A server answer can never
     * point the app at another host (the path is a fixed shape, the origin comes from our config).
     */
    fun downloadUrl(playerUrl: String, offer: UpdateOffer, allowHttp: Boolean = false): String? {
        if (!PATH_RE.matches(offer.path)) return null
        val u = try { URI(playerUrl) } catch (_: Exception) { return null }
        val scheme = u.scheme ?: return null
        val host = u.host ?: return null
        // Plain http only for a debug build (emulator, local server); a release build never downloads over it.
        if (scheme != "https" && !(allowHttp && scheme == "http")) return null
        val port = if (u.port == -1) "" else ":${u.port}"
        return "$scheme://$host$port${offer.path}"
    }

    sealed interface Step {
        object Nothing : Step
        object Download : Step
        /** An alert is on: leave the screen alone and look again soon. */
        object Defer : Step
    }

    fun decide(
        offer: UpdateOffer?,
        currentVersionCode: Long,
        alertActive: Boolean,
        backedOff: Boolean = false,
    ): Step = when {
        offer == null || !isAcceptable(offer, currentVersionCode) -> Step.Nothing
        backedOff -> Step.Nothing
        alertActive -> Step.Defer
        else -> Step.Download
    }

    /**
     * The last moment before the install: the alert marker must have been read and be absent. An
     * unreadable page (null) counts as "unknown", which is not safe to interrupt.
     */
    fun mayInstallNow(alertOnScreen: Boolean?): Boolean = alertOnScreen == false

    private const val BACKOFF_BASE_MS = 60L * 60 * 1000
    private const val BACKOFF_MAX_MS = 24L * 60 * 60 * 1000

    /** Wait after the n-th failure of the same version: 1 h, 2 h, 4 h ... at most 24 h. */
    fun backoffMs(failures: Int): Long {
        if (failures <= 0) return 0
        val shift = minOf(failures - 1, 5)
        return minOf(BACKOFF_BASE_MS shl shift, BACKOFF_MAX_MS)
    }

    /** Failures in a row of one version: another version starts again from one. */
    fun nextFailureCount(previousCode: Long, previousCount: Int, code: Long): Int =
        if (previousCode == code) previousCount + 1 else 1

    /** True while this very version is still inside its wait (a newer version is tried at once). */
    fun inBackoff(failedCode: Long, retryAtMs: Long, offerCode: Long, nowMs: Long): Boolean =
        offerCode == failedCode && nowMs < retryAtMs

    fun nextDelayMs(step: Step, mandatoryPending: Boolean): Long = when {
        step is Step.Defer -> ALERT_RETRY_MS
        mandatoryPending -> MANDATORY_INTERVAL_MS
        else -> NORMAL_INTERVAL_MS
    }

    fun hexSha256(input: InputStream): String {
        val digest = MessageDigest.getInstance("SHA-256")
        val buf = ByteArray(64 * 1024)
        while (true) {
            val n = input.read(buf)
            if (n < 0) break
            digest.update(buf, 0, n)
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    /** The file matches the size and the SHA-256 the server announced (compared in lower case). */
    fun verifyFile(file: File, offer: UpdateOffer): Boolean {
        if (!file.isFile || file.length() != offer.sizeBytes) return false
        val actual = file.inputStream().use { hexSha256(it) }
        return MessageDigest.isEqual(actual.toByteArray(), offer.sha256.lowercase().toByteArray())
    }
}
