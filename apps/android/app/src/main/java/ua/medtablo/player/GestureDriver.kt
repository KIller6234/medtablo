package ua.medtablo.player

/**
 * Feeds key events to [SettingsGesture] and keeps its periodic check running. At most one tick is pending: key
 * repeats (every ~50 ms) must not postpone it, or a held key would never be noticed. Pure logic (unit-tested).
 */
class GestureDriver(
    private val scheduler: Scheduler,
    private val clock: () -> Long,
    private val gesture: SettingsGesture = SettingsGesture(),
    private val onOpen: (byHold: Boolean) -> Unit,
) {
    interface Scheduler {
        fun postDelayed(delayMs: Long, task: Runnable)

        fun remove(task: Runnable)
    }

    private var pending = false

    private val tick = object : Runnable {
        override fun run() {
            pending = false
            val now = clock()
            if (gesture.tick(now)) open(byHold = true) else if (gesture.isActive(now)) schedule()
        }
    }

    fun key(isUp: Boolean, repeatCount: Int) {
        val now = clock()
        if (isUp) {
            gesture.up(now)
        } else if (gesture.down(now, repeatCount)) {
            open(byHold = false)
        } else {
            schedule()
        }
    }

    fun cancel() {
        scheduler.remove(tick)
        pending = false
        gesture.reset()
    }

    private fun open(byHold: Boolean) {
        cancel()
        onOpen(byHold)
    }

    private fun schedule() {
        if (pending) return
        pending = true
        scheduler.postDelayed(SettingsGesture.TICK_MS, tick)
    }
}
