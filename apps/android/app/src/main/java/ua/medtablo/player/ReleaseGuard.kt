package ua.medtablo.player

/**
 * Settings opens while the user is still holding or tapping OK. Without a guard the release, an auto-repeat or an
 * extra tap would "click" a button there (e.g. reset pairing). Confirm-key events are swallowed until a new press
 * (repeatCount 0) starts after [quietMs] without any confirm-key event. Pure logic, time is passed in.
 */
class ReleaseGuard(startedAt: Long, private val quietMs: Long = 1_000L) {
    private var lastAt = startedAt
    private var done = false

    /** Returns true when the confirm-key event must be swallowed. [isUp] = ACTION_UP. */
    fun shouldSwallow(now: Long, isUp: Boolean, repeatCount: Int): Boolean {
        if (!done && !isUp && repeatCount == 0 && now - lastAt >= quietMs) done = true
        if (done) return false
        lastAt = now
        return true
    }
}
