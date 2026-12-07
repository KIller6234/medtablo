package ua.medtablo.player

import android.view.KeyEvent

/**
 * Decides when the on-TV settings screen should open. Pure logic, time is passed in (unit-tested with a fake clock).
 *
 * Two independent ways, both on the "confirm" keys ([isConfirmKey]):
 *  1. Hold for [holdMs] (5 s). A hold is a chain of key events where each DOWN follows the previous event within
 *     [repeatGapMs]. That covers real remotes (one DOWN, then DOWN with repeatCount > 0, UP at the end), keyboards
 *     that send nothing between DOWN and UP, and hosts (emulator on X11) whose auto-repeat arrives as UP+DOWN pairs.
 *  2. [tapCount] separate presses, each at most [tapWindowMs] after the first one (for the emulator and for
 *     remotes whose key repeat is swallowed). A press only counts when it comes at least [repeatGapMs] after the
 *     previous release, so a held key can never fake taps.
 */
class SettingsGesture(
    private val holdMs: Long = HOLD_MS,
    private val tapCount: Int = TAP_COUNT,
    private val tapWindowMs: Long = TAP_WINDOW_MS,
    private val repeatGapMs: Long = REPEAT_GAP_MS,
) {
    private var holdStart = NONE
    private var pressed = false
    private var upAt = NONE
    private val taps = ArrayDeque<Long>()

    /** True while a key is considered held or a tap sequence is in progress (the host keeps ticking). */
    fun isActive(now: Long): Boolean = holdStart != NONE || taps.any { now - it <= tapWindowMs }

    /** A confirm key went down. Returns true when the tap sequence is complete. */
    fun down(now: Long, repeatCount: Int): Boolean {
        val isRepeat = repeatCount > 0 || pressed || (upAt != NONE && now - upAt < repeatGapMs)
        if (holdStart != NONE && upAt != NONE && now - upAt >= repeatGapMs) holdStart = NONE // a new press, not a repeat
        if (holdStart == NONE) holdStart = now
        upAt = NONE
        pressed = true
        if (isRepeat) return false
        while (taps.isNotEmpty() && now - taps.first() > tapWindowMs) taps.removeFirst()
        taps.addLast(now)
        if (taps.size >= tapCount) {
            reset()
            return true
        }
        return false
    }

    /** The key went up (may be followed at once by a DOWN when the host emulates auto-repeat). */
    fun up(now: Long) {
        pressed = false
        if (holdStart != NONE) upAt = now
    }

    /** Periodic check. Returns true once the key has been held for [holdMs]. */
    fun tick(now: Long): Boolean {
        if (holdStart == NONE) return false
        if (upAt != NONE && now - upAt >= repeatGapMs) {
            holdStart = NONE
            upAt = NONE
            return false
        }
        if (now - holdStart >= holdMs) {
            reset()
            return true
        }
        return false
    }

    fun reset() {
        pressed = false
        holdStart = NONE
        upAt = NONE
        taps.clear()
    }

    companion object {
        const val HOLD_MS = 5000L
        const val TAP_COUNT = 7
        const val TAP_WINDOW_MS = 4000L
        const val REPEAT_GAP_MS = 100L
        const val TICK_MS = 250L
        private const val NONE = -1L

        fun isConfirmKey(keyCode: Int): Boolean = keyCode in CONFIRM_KEYS

        private val CONFIRM_KEYS = setOf(
            KeyEvent.KEYCODE_DPAD_CENTER,
            KeyEvent.KEYCODE_ENTER,
            KeyEvent.KEYCODE_NUMPAD_ENTER,
            KeyEvent.KEYCODE_BUTTON_A,
            KeyEvent.KEYCODE_BUTTON_SELECT,
        )
    }
}
