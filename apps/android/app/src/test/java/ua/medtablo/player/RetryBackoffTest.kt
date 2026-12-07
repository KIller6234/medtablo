package ua.medtablo.player

import org.junit.Assert.assertEquals
import org.junit.Test

class RetryBackoffTest {
    @Test fun doublesThenCaps() {
        assertEquals(listOf(10, 20, 40, 60, 60), (0..4).map { RetryBackoff.delaySeconds(it) })
    }

    @Test fun hugeAttemptDoesNotOverflow() {
        assertEquals(60, RetryBackoff.delaySeconds(10_000))
        assertEquals(10, RetryBackoff.delaySeconds(-1))
    }
}
