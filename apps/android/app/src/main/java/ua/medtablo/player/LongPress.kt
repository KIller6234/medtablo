package ua.medtablo.player

/**
 * Tracks one held key. Time is passed in so it can be unit-tested.
 * The activity calls [down] on key down, [up] on key up and [isHeldLongEnough] when its timer fires.
 */
class LongPress(private val thresholdMs: Long = DEFAULT_MS) {
    private var downAt: Long = NONE

    fun down(now: Long) {
        if (downAt == NONE) downAt = now // ignore auto-repeat
    }

    fun up() {
        downAt = NONE
    }

    fun isHeldLongEnough(now: Long): Boolean = downAt != NONE && now - downAt >= thresholdMs

    companion object {
        const val DEFAULT_MS = 5000L
        private const val NONE = -1L
    }
}
