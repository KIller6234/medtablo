package ua.medtablo.player

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LongPressTest {
    @Test fun notHeldBeforeThreshold() {
        val lp = LongPress(5000)
        lp.down(1000)
        assertFalse(lp.isHeldLongEnough(5999))
        assertTrue(lp.isHeldLongEnough(6000))
    }

    @Test fun releaseCancels() {
        val lp = LongPress(5000)
        lp.down(0)
        lp.up()
        assertFalse(lp.isHeldLongEnough(10_000))
    }

    @Test fun autoRepeatDoesNotRestartTimer() {
        val lp = LongPress(5000)
        lp.down(0)
        lp.down(4000)
        assertTrue(lp.isHeldLongEnough(5000))
    }

    @Test fun neverPressed() = assertFalse(LongPress().isHeldLongEnough(99_999))
}
