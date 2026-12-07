package ua.medtablo.player

import org.junit.Assert.assertEquals
import org.junit.Test

class GestureDriverTest {
    /** Mimics Handler: tasks run only when the fake time reaches their due moment; remove() really cancels. */
    private class FakeScheduler : GestureDriver.Scheduler {
        var now = 0L
        private val queue = mutableListOf<Pair<Long, Runnable>>()
        override fun postDelayed(delayMs: Long, task: Runnable) { queue.add(now + delayMs to task) }
        override fun remove(task: Runnable) { queue.removeAll { it.second === task } }
        fun advanceTo(t: Long) {
            while (true) {
                val next = queue.filter { it.first <= t }.minByOrNull { it.first } ?: break
                queue.remove(next)
                now = next.first
                next.second.run()
            }
            now = t
        }
    }

    private val s = FakeScheduler()
    private val opened = mutableListOf<Long>()
    private val driver = GestureDriver(s, { s.now }) { opened.add(s.now) }

    @Test fun holdWithFiftyMsRepeatsOpens() {
        driver.key(isUp = false, repeatCount = 0)
        for (i in 1..120) {
            s.advanceTo(i * 50L)
            if (opened.isEmpty()) driver.key(isUp = false, repeatCount = i)
        }
        assertEquals(listOf(5000L), opened)
    }

    @Test fun holdAsUpDownPairsAtFiftyMsOpens() {
        driver.key(isUp = false, repeatCount = 0)
        for (i in 1..120) {
            s.advanceTo(i * 50L)
            if (opened.isEmpty()) {
                driver.key(isUp = true, repeatCount = 0)
                driver.key(isUp = false, repeatCount = 0)
            }
        }
        assertEquals(listOf(5000L), opened)
    }

    @Test fun releaseStopsTheHold() {
        driver.key(isUp = false, repeatCount = 0)
        s.advanceTo(3000)
        driver.key(isUp = true, repeatCount = 0)
        s.advanceTo(20_000)
        assertEquals(emptyList<Long>(), opened)
    }

    @Test fun cancelDropsThePendingTickAndANewHoldStillWorks() {
        driver.key(isUp = false, repeatCount = 0)
        s.advanceTo(1000)
        driver.cancel()
        s.advanceTo(10_000)
        assertEquals(emptyList<Long>(), opened)
        driver.key(isUp = false, repeatCount = 0)
        s.advanceTo(20_000)
        assertEquals(listOf(15_000L), opened)
    }

    @Test fun sevenQuickPressesOpen() {
        repeat(7) {
            s.advanceTo(it * 300L)
            driver.key(isUp = false, repeatCount = 0)
            s.advanceTo(it * 300L + 80)
            driver.key(isUp = true, repeatCount = 0)
        }
        assertEquals(listOf(1800L), opened)
    }
}
