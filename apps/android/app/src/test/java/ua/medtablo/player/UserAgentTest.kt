package ua.medtablo.player

import org.junit.Assert.assertEquals
import org.junit.Test

class UserAgentTest {
    @Test
    fun appendsMarkerOnce() {
        val ua = UserAgent.withMarker("Mozilla/5.0 (Linux; Android 9)")
        assertEquals("Mozilla/5.0 (Linux; Android 9) MedTabloTV/1", ua)
        assertEquals(ua, UserAgent.withMarker(ua))
    }

    @Test
    fun emptyBaseGivesMarkerOnly() {
        assertEquals("MedTabloTV/1", UserAgent.withMarker(""))
    }
}
