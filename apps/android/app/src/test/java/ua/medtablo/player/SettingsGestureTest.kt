package ua.medtablo.player

import android.view.KeyEvent
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SettingsGestureTest {
    /** Real remote: one DOWN, repeats with repeatCount > 0, one UP. */
    @Test fun holdWithRepeatCountOpensAfterFiveSeconds() {
        val g = SettingsGesture()
        assertFalse(g.down(0, 0))
        var opened = false
        var t = 0L
        var rc = 1
        while (t < 5200 && !opened) {
            t += 50
            g.down(t, rc++)
            if (t % 250 == 0L) opened = g.tick(t)
        }
        assertTrue(opened)
        assertTrue("not before 5 s", t >= 5000)
    }

    /** Keyboard that sends DOWN, nothing, UP: only the tick sees time pass. */
    @Test fun holdWithoutAnyRepeatEventsOpens() {
        val g = SettingsGesture()
        g.down(1000, 0)
        assertFalse(g.tick(5999))
        assertTrue(g.tick(6000))
    }

    /** Host auto-repeat delivered as UP followed at once by DOWN (repeatCount 0 each time). */
    @Test fun holdAsUpDownPairsOpensAndDoesNotCountTaps() {
        val g = SettingsGesture()
        var t = 0L
        var opened = false
        var tapOpened = false
        g.down(0, 0)
        while (t < 5100) {
            t += 30
            g.up(t)
            tapOpened = tapOpened || g.down(t + 2, 0)
            if (!opened) opened = g.tick(t + 2)
        }
        assertFalse("a held key must not fake 7 taps", tapOpened)
        assertTrue(opened)
    }

    @Test fun releaseBeforeFiveSecondsCancels() {
        val g = SettingsGesture()
        g.down(0, 0)
        g.up(4000)
        assertFalse(g.tick(4050))
        assertFalse(g.tick(9000))
        assertFalse(g.isActive(9000))
    }

    @Test fun releaseThenNewPressDoesNotInheritTime() {
        val g = SettingsGesture()
        g.down(0, 0)
        g.up(4000)
        g.down(4500, 0) // human re-press, 500 ms later
        assertFalse(g.tick(5000))
        assertFalse(g.tick(9400))
        assertTrue(g.tick(9500))
    }

    @Test fun sevenQuickPressesOpen() {
        val g = SettingsGesture()
        var t = 0L
        repeat(6) {
            assertFalse(g.down(t, 0))
            g.up(t + 80)
            t += 400
        }
        assertTrue(g.down(t, 0))
    }

    @Test fun slowPressesDoNotOpen() {
        val g = SettingsGesture()
        var t = 0L
        repeat(20) {
            assertFalse(g.down(t, 0))
            g.up(t + 80)
            t += 1500 // 7 presses would span 9 s > window
        }
    }

    @Test fun sixPressesAreNotEnough() {
        val g = SettingsGesture()
        repeat(6) { assertFalse(g.down(it * 300L, 0)); g.up(it * 300L + 80) }
    }

    /** Some hosts repeat DOWN with repeatCount 0 and no UP: that is one press, not many taps. */
    @Test fun repeatedDownWithoutUpIsNotCountedAsTaps() {
        val g = SettingsGesture()
        repeat(20) { assertFalse(g.down(it * 300L, 0)) }
    }

    @Test fun sequenceCanBeRepeatedAfterOpening() {
        val g = SettingsGesture()
        var t = 0L
        repeat(2) {
            repeat(6) { g.down(t, 0); g.up(t + 80); t += 300 }
            assertTrue(g.down(t, 0))
            g.up(t + 80)
            t += 10_000
        }
    }

    @Test fun allConfirmKeysAccepted() {
        listOf(
            KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER,
            KeyEvent.KEYCODE_BUTTON_A, KeyEvent.KEYCODE_BUTTON_SELECT,
        ).forEach { assertTrue(it.toString(), SettingsGesture.isConfirmKey(it)) }
    }

    @Test fun navigationAndBackKeysIgnored() {
        listOf(KeyEvent.KEYCODE_BACK, KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_DPAD_DOWN, KeyEvent.KEYCODE_MENU, KeyEvent.KEYCODE_SPACE)
            .forEach { assertFalse(it.toString(), SettingsGesture.isConfirmKey(it)) }
    }
}
