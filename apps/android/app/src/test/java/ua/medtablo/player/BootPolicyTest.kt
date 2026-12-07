package ua.medtablo.player

import org.junit.Assert.assertEquals
import org.junit.Test
import ua.medtablo.player.BootPolicy.Decision

class BootPolicyTest {
    private val boot = "android.intent.action.BOOT_COMPLETED"

    @Test fun ignoresOtherBroadcasts() = assertEquals(Decision.IGNORE, BootPolicy.decide("android.intent.action.USER_PRESENT", 34, true))

    @Test fun nullActionIgnored() = assertEquals(Decision.IGNORE, BootPolicy.decide(null, 34, true))

    @Test fun startsWhenOverlayGranted() = assertEquals(Decision.START, BootPolicy.decide(boot, 34, true))

    @Test fun flagsMissingOverlayOnAndroid10Plus() =
        assertEquals(Decision.START_NEEDS_OVERLAY_GRANT, BootPolicy.decide(boot, 29, false))

    @Test fun android9NeedsNoGrant() = assertEquals(Decision.START, BootPolicy.decide(boot, 28, false))

    @Test fun quickbootAccepted() =
        assertEquals(Decision.START, BootPolicy.decide("android.intent.action.QUICKBOOT_POWERON", 28, false))
}
