package ua.medtablo.player

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SettingsPolicyTest {
    @Test fun debugAlwaysEditable() {
        assertTrue(SettingsPolicy.canEditUrl(isDebug = true, allowUrlEdit = false))
    }

    @Test fun releaseLockedByDefault() {
        assertFalse(SettingsPolicy.canEditUrl(isDebug = false, allowUrlEdit = false))
    }

    @Test fun releaseEditableOnlyWithFlag() {
        assertTrue(SettingsPolicy.canEditUrl(isDebug = false, allowUrlEdit = true))
    }
}
