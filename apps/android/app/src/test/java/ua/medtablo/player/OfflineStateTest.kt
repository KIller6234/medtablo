package ua.medtablo.player

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class OfflineStateTest {
    @Test fun firstFailureReturnsDelayAndDuplicatesAreIgnored() {
        val s = OfflineState()
        assertEquals(10, s.onMainFrameFailed())
        assertNull(s.onMainFrameFailed()) // e.g. SSL error followed by onReceivedError
        assertTrue(s.failed)
    }

    @Test fun backoffGrowsAcrossReloadsAndResetsOnSuccess() {
        val s = OfflineState()
        assertEquals(10, s.onMainFrameFailed())
        s.onReloadRequested()
        assertEquals(20, s.onMainFrameFailed())
        s.onReloadRequested()
        assertTrue(s.onPageFinished())
        s.onReloadRequested()
        assertEquals(10, s.onMainFrameFailed())
    }

    @Test fun pageFinishedAfterFailureDoesNotHideOverlay() {
        val s = OfflineState()
        s.onMainFrameFailed()
        assertFalse(s.onPageFinished())
        assertTrue(s.failed)
    }

    @Test fun blockedNavigationFailsOnlyBeforePageLoaded() {
        val s = OfflineState()
        assertTrue(s.shouldFailOnBlockedNavigation())
        s.onReloadRequested()
        assertTrue(s.onPageFinished())
        assertFalse(s.shouldFailOnBlockedNavigation())
    }

    @Test fun errorClassification() {
        assertTrue(OfflineState.isIgnorableError(-3, ""))
        assertTrue(OfflineState.isIgnorableError(-1, "net::ERR_ABORTED"))
        assertFalse(OfflineState.isIgnorableError(-2, "net::ERR_NAME_NOT_RESOLVED"))
        assertTrue(OfflineState.isFailureStatus(400))
        assertTrue(OfflineState.isFailureStatus(503))
        assertFalse(OfflineState.isFailureStatus(304))
        assertFalse(OfflineState.isFailureStatus(200))
    }

    @Test fun rendererRestartsImmediatelyThenBacksOff() {
        val s = OfflineState()
        assertEquals(0, s.onRendererGone())
        assertEquals(10, s.onRendererGone())
        assertEquals(20, s.onRendererGone())
        s.onReloadRequested()
        s.onPageFinished()
        assertEquals(0, s.onRendererGone())
    }
}
