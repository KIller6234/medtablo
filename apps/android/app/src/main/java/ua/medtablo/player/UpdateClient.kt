package ua.medtablo.player

import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import org.json.JSONObject

/**
 * HTTP side of the OTA update (ADR 0025). The screen token goes only in the Authorization header,
 * never in a URL or a log line. Every call runs on a background thread.
 */
class UpdateClient(
    private val playerUrl: String,
    private val token: String,
    private val allowHttp: Boolean = false,
) {
    private fun open(url: String): HttpURLConnection =
        (URL(url).openConnection() as HttpURLConnection).apply {
            connectTimeout = 15_000
            readTimeout = 30_000
            instanceFollowRedirects = false
            setRequestProperty("Authorization", "Bearer $token")
            setRequestProperty("Accept", "application/json")
        }

    /** The newest offer for this screen, or null (no update, a bad answer or any network error). */
    fun fetchOffer(currentVersionCode: Long): UpdateOffer? {
        val probe = UpdateOffer("", 0, "", 0, false, "/api/android/apk/x")
        val base = UpdatePolicy.downloadUrl(playerUrl, probe, allowHttp)?.removeSuffix("/api/android/apk/x") ?: return null
        val conn = open("$base/api/android/update?versionCode=$currentVersionCode")
        return try {
            if (conn.responseCode != 200) return null
            val json = JSONObject(conn.inputStream.use { it.readBytes().toString(Charsets.UTF_8) })
            if (!json.optBoolean("available", false)) return null
            UpdateOffer(
                versionName = json.getString("versionName"),
                versionCode = json.getLong("versionCode"),
                sha256 = json.getString("sha256"),
                sizeBytes = json.getLong("sizeBytes"),
                mandatory = json.optBoolean("mandatory", false),
                path = json.getString("url"),
            )
        } catch (_: Exception) {
            null
        } finally {
            conn.disconnect()
        }
    }

    /** Downloads into [dest] and returns true only when size and SHA-256 match the offer. */
    fun download(offer: UpdateOffer, dest: File): Boolean {
        val url = UpdatePolicy.downloadUrl(playerUrl, offer, allowHttp) ?: return false
        val conn = open(url)
        return try {
            if (conn.responseCode != 200) return false
            dest.parentFile?.mkdirs()
            var total = 0L
            conn.inputStream.use { input ->
                dest.outputStream().use { out ->
                    val buf = ByteArray(64 * 1024)
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        total += n
                        // A lying server cannot fill the disk past what it announced.
                        if (total > offer.sizeBytes) return false.also { dest.delete() }
                        out.write(buf, 0, n)
                    }
                }
            }
            val ok = UpdatePolicy.verifyFile(dest, offer)
            if (!ok) dest.delete()
            ok
        } catch (_: Exception) {
            dest.delete()
            false
        } finally {
            conn.disconnect()
        }
    }
}
