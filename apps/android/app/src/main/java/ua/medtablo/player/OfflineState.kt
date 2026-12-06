package ua.medtablo.player

/** Main-frame failure / retry / renderer-crash bookkeeping, free of Android types for unit tests. */
class OfflineState {
    var failed = false
        private set
    private var loaded = false
    private var attempt = 0
    private var crashes = 0

    /** Call right before every (re)load of the player URL. */
    fun onReloadRequested() {
        failed = false
        loaded = false
    }

    /** Returns the retry delay in seconds, or null if this load already failed (duplicate callback). */
    fun onMainFrameFailed(): Int? {
        if (failed) return null
        failed = true
        return RetryBackoff.delaySeconds(attempt++)
    }

    /** Returns true if the page loaded fine and the offline overlay can go away. */
    fun onPageFinished(): Boolean {
        if (failed) return false
        loaded = true
        attempt = 0
        crashes = 0
        return true
    }

    /** A blocked main-frame navigation is a failure only while the player has not loaded yet (e.g. bad redirect). */
    fun shouldFailOnBlockedNavigation(): Boolean = !loaded

    /** Seconds to wait before recreating the WebView: 0 for the first crash, then backoff. */
    fun onRendererGone(): Int = if (crashes++ == 0) 0 else RetryBackoff.delaySeconds(crashes - 2)

    companion object {
        private const val ERROR_ABORTED = -3

        fun isIgnorableError(code: Int, description: CharSequence?): Boolean =
            code == ERROR_ABORTED || description?.contains("ERR_ABORTED") == true

        fun isFailureStatus(status: Int): Boolean = status >= 400
    }
}
