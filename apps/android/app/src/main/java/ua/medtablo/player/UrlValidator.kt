package ua.medtablo.player

import java.net.URI

/** Validates a player URL typed on the settings screen. Pure JVM. */
object UrlValidator {
    private val localDevHosts = setOf("10.0.2.2", "localhost")

    /**
     * Returns the normalized URL (trimmed, with a path) or null if invalid.
     * Only https is accepted; plain http to local dev hosts only when [allowLocalHttp] (debug builds).
     */
    fun normalize(input: String?, allowLocalHttp: Boolean = false): String? {
        val text = input?.trim().orEmpty()
        if (text.isEmpty() || text.any { it.isWhitespace() }) return null
        val uri = try {
            URI(text)
        } catch (_: Exception) {
            return null
        }
        val scheme = uri.scheme?.lowercase() ?: return null
        val host = uri.host?.lowercase() ?: return null
        if (uri.userInfo != null) return null
        if (uri.port != -1 && uri.port !in 1..65535) return null
        val ok = scheme == "https" || (scheme == "http" && allowLocalHttp && host in localDevHosts)
        if (!ok) return null
        return if (uri.rawPath.isNullOrEmpty()) fixEmptyPath(text) else text
    }

    private fun fixEmptyPath(text: String): String {
        val cut = text.indexOfAny(charArrayOf('?', '#')).let { if (it < 0) text.length else it }
        return text.substring(0, cut) + "/" + text.substring(cut)
    }
}
