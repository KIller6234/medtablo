package ua.medtablo.player

/** Builds the WebView user agent with the marker the player looks for (hides fullscreen button and sound hint). */
object UserAgent {
    const val MARKER = "MedTabloTV/1"

    /** Idempotent: a UA that already carries the marker is returned unchanged. */
    fun withMarker(base: String): String =
        if (base.contains(MARKER)) base else "$base $MARKER".trim()
}
