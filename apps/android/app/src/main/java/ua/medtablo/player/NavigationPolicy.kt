package ua.medtablo.player

import java.net.URI

/**
 * Allows navigation only inside the player origin (scheme + host + port).
 * Plain Kotlin/JVM so it can be unit-tested without Android.
 */
class NavigationPolicy(playerUrl: String) {
    private val allowed: Origin = requireNotNull(originOf(playerUrl)) { "Invalid player URL: $playerUrl" }

    fun isAllowed(url: String?): Boolean = originOf(url) == allowed

    private data class Origin(val scheme: String, val host: String, val port: Int)

    private fun originOf(url: String?): Origin? {
        val uri = try {
            URI(url ?: return null)
        } catch (_: Exception) {
            return null
        }
        val scheme = uri.scheme?.lowercase() ?: return null
        if (scheme != "https" && scheme != "http") return null
        // userInfo ("https://good@evil/") never matches because host is parsed separately; reject anyway.
        if (uri.userInfo != null) return null
        val host = uri.host?.lowercase() ?: return null
        val port = if (uri.port != -1) uri.port else if (scheme == "https") 443 else 80
        return Origin(scheme, host, port)
    }
}
