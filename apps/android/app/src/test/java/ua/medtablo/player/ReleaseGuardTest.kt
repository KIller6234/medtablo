package ua.medtablo.player

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ReleaseGuardTest {
    @Test fun swallowsRepeatsWhileHeld() {
        val g = ReleaseGuard(0)
        assertTrue(g.shouldSwallow(100, isUp = false, repeatCount = 1))
        assertTrue(g.shouldSwallow(3000, isUp = false, repeatCount = 50))
    }

    @Test fun swallowsReleaseThenLetsLaterPressThrough() {
        val g = ReleaseGuard(0)
        assertTrue(g.shouldSwallow(5000, isUp = true, repeatCount = 0))
        assertTrue(g.shouldSwallow(5200, isUp = false, repeatCount = 0)) // host auto-repeat pair after the up
        assertTrue(g.shouldSwallow(5230, isUp = true, repeatCount = 0))
        assertFalse(g.shouldSwallow(6300, isUp = false, repeatCount = 0)) // a deliberate press later
        assertFalse(g.shouldSwallow(6350, isUp = true, repeatCount = 0))
    }

    /** Opened by 7 taps and the user keeps pressing OK: nothing gets through until a 1 s pause. */
    @Test fun extraTapsAfterOpeningAreSwallowed() {
        val g = ReleaseGuard(0)
        var t = 0L
        repeat(10) {
            t += 400
            assertTrue(g.shouldSwallow(t, isUp = false, repeatCount = 0))
            assertTrue(g.shouldSwallow(t + 80, isUp = true, repeatCount = 0))
        }
        assertFalse(g.shouldSwallow(t + 1100, isUp = false, repeatCount = 0))
    }

    /** A swallowed press held for long must not leak its release. */
    @Test fun releaseOfASwallowedPressIsSwallowed() {
        val g = ReleaseGuard(0)
        assertTrue(g.shouldSwallow(500, isUp = false, repeatCount = 0))
        assertTrue(g.shouldSwallow(4000, isUp = true, repeatCount = 0))
    }

    @Test fun firstPressAfterAQuietSecondPasses() {
        assertFalse(ReleaseGuard(0).shouldSwallow(1000, isUp = false, repeatCount = 0))
    }
}
