package ua.medtablo.player

/** What the boot receiver should do. Pure JVM so it can be unit-tested. */
object BootPolicy {
    enum class Decision { IGNORE, START, START_NEEDS_OVERLAY_GRANT }

    private val BOOT_ACTIONS = setOf(
        "android.intent.action.BOOT_COMPLETED",
        "android.intent.action.QUICKBOOT_POWERON",
        "com.htc.intent.action.QUICKBOOT_POWERON",
    )

    /**
     * Android 10+ blocks starting an activity from the background unless the app may draw over other apps.
     * We still try to start (some boxes allow it), but report the missing grant so the log and settings explain it.
     */
    fun decide(action: String?, sdkInt: Int, canDrawOverlays: Boolean): Decision = when {
        action !in BOOT_ACTIONS -> Decision.IGNORE
        sdkInt >= 29 && !canDrawOverlays -> Decision.START_NEEDS_OVERLAY_GRANT
        else -> Decision.START
    }
}
