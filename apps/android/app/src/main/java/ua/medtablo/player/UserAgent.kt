package ua.medtablo.player

/** Builds the WebView user agent with the marker the player looks for (hides fullscreen button and sound hint). */
object UserAgent {
    const val MARKER = "MedTabloTV/1"

    /** The server accepts this alphabet and at most 32 characters; anything else is not sent. */
    private val VERSION = Regex("[A-Za-z0-9._+-]{1,32}")

    /**
     * Idempotent: a UA that already carries the marker is returned unchanged. [versionName] lets the
     * cabinet show which APK runs on the screen.
     */
    fun withMarker(base: String, versionName: String = ""): String {
        if (base.contains(MARKER)) return base
        val version = if (VERSION.matches(versionName)) " MedTabloApp/$versionName" else ""
        return "$base $MARKER$version".trim()
    }
}
