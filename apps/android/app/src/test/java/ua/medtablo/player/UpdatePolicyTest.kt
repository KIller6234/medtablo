package ua.medtablo.player

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class UpdatePolicyTest {
    private val sha = "a".repeat(64)
    private fun offer(
        code: Long = 200,
        sha256: String = sha,
        size: Long = 1000,
        path: String = "/api/android/apk/abc123",
        mandatory: Boolean = false,
    ) = UpdateOffer("1.2.3", code, sha256, size, mandatory, path)

    @Test fun acceptsNewerOffer() = assertTrue(UpdatePolicy.isAcceptable(offer(), 100))

    @Test fun ignoresSameOrOlderVersion() {
        assertFalse(UpdatePolicy.isAcceptable(offer(code = 100), 100))
        assertFalse(UpdatePolicy.isAcceptable(offer(code = 99), 100))
    }

    @Test fun rejectsBadSha() {
        assertFalse(UpdatePolicy.isAcceptable(offer(sha256 = "xyz"), 1))
        assertFalse(UpdatePolicy.isAcceptable(offer(sha256 = "A".repeat(64)), 1))
    }

    @Test fun rejectsBadSize() {
        assertFalse(UpdatePolicy.isAcceptable(offer(size = 0), 1))
        assertFalse(UpdatePolicy.isAcceptable(offer(size = UpdatePolicy.MAX_APK_BYTES + 1), 1))
    }

    @Test fun rejectsPathsOutsideTheApkRoute() {
        assertFalse(UpdatePolicy.isAcceptable(offer(path = "https://evil.example/a.apk"), 1))
        assertFalse(UpdatePolicy.isAcceptable(offer(path = "/api/android/apk/../../x"), 1))
        assertFalse(UpdatePolicy.isAcceptable(offer(path = "//evil.example/api/android/apk/x"), 1))
    }

    @Test fun downloadUrlUsesThePlayerOrigin() {
        assertEquals(
            "https://tablo.example.org/api/android/apk/abc123",
            UpdatePolicy.downloadUrl("https://tablo.example.org/some/page?x=1", offer()),
        )
        assertEquals(
            "http://10.0.2.2:5173/api/android/apk/abc123",
            UpdatePolicy.downloadUrl("http://10.0.2.2:5173/", offer(), allowHttp = true),
        )
        assertNull(UpdatePolicy.downloadUrl("https://tablo.example.org/", offer(path = "http://evil/x")))
        assertNull(UpdatePolicy.downloadUrl("http://10.0.2.2:5173/", offer()))
        assertNull(UpdatePolicy.downloadUrl("http://tablo.example.org/", offer(), allowHttp = false))
        assertNull(UpdatePolicy.downloadUrl("not a url", offer()))
        assertNull(UpdatePolicy.downloadUrl("file:///etc/passwd", offer()))
    }

    @Test fun alertDefersTheUpdate() {
        assertEquals(UpdatePolicy.Step.Defer, UpdatePolicy.decide(offer(), 1, alertActive = true))
        assertEquals(UpdatePolicy.Step.Download, UpdatePolicy.decide(offer(), 1, alertActive = false))
        assertEquals(UpdatePolicy.Step.Nothing, UpdatePolicy.decide(null, 1, alertActive = false))
        assertEquals(UpdatePolicy.Step.Nothing, UpdatePolicy.decide(offer(code = 1), 1, alertActive = true))
    }

    @Test fun backedOffVersionIsLeftAlone() {
        assertEquals(UpdatePolicy.Step.Nothing, UpdatePolicy.decide(offer(), 1, alertActive = false, backedOff = true))
    }

    @Test fun installOnlyWhenNoAlertWasSeen() {
        assertTrue(UpdatePolicy.mayInstallNow(false))
        assertFalse(UpdatePolicy.mayInstallNow(true))
        assertFalse(UpdatePolicy.mayInstallNow(null))
    }

    @Test fun backoffGrowsAndIsCapped() {
        val hour = 3_600_000L
        assertEquals(0L, UpdatePolicy.backoffMs(0))
        assertEquals(hour, UpdatePolicy.backoffMs(1))
        assertEquals(2 * hour, UpdatePolicy.backoffMs(2))
        assertEquals(4 * hour, UpdatePolicy.backoffMs(3))
        assertEquals(24 * hour, UpdatePolicy.backoffMs(6))
        assertEquals(24 * hour, UpdatePolicy.backoffMs(500))
    }

    @Test fun failuresCountPerVersion() {
        assertEquals(1, UpdatePolicy.nextFailureCount(0, 0, 200))
        assertEquals(3, UpdatePolicy.nextFailureCount(200, 2, 200))
        assertEquals(1, UpdatePolicy.nextFailureCount(200, 5, 201))
    }

    @Test fun backoffAppliesToTheFailedVersionOnly() {
        assertTrue(UpdatePolicy.inBackoff(200, 1_000, 200, 999))
        assertFalse(UpdatePolicy.inBackoff(200, 1_000, 200, 1_000))
        assertFalse(UpdatePolicy.inBackoff(200, 1_000_000, 201, 999))
        assertFalse(UpdatePolicy.inBackoff(0, 0, 200, 999))
    }

    @Test fun delays() {
        assertEquals(UpdatePolicy.ALERT_RETRY_MS, UpdatePolicy.nextDelayMs(UpdatePolicy.Step.Defer, true))
        assertEquals(UpdatePolicy.MANDATORY_INTERVAL_MS, UpdatePolicy.nextDelayMs(UpdatePolicy.Step.Download, true))
        assertEquals(UpdatePolicy.NORMAL_INTERVAL_MS, UpdatePolicy.nextDelayMs(UpdatePolicy.Step.Nothing, false))
    }

    @Test fun verifiesSha256AndSize() {
        val f = File.createTempFile("upd", ".apk")
        try {
            f.writeBytes("hello".toByteArray())
            val real = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"
            assertTrue(UpdatePolicy.verifyFile(f, offer(sha256 = real, size = 5)))
            assertFalse(UpdatePolicy.verifyFile(f, offer(sha256 = sha, size = 5)))
            assertFalse(UpdatePolicy.verifyFile(f, offer(sha256 = real, size = 6)))
            f.writeBytes("hellp".toByteArray())
            assertFalse(UpdatePolicy.verifyFile(f, offer(sha256 = real, size = 5)))
        } finally {
            f.delete()
        }
    }

    @Test fun missingFileFails() =
        assertFalse(UpdatePolicy.verifyFile(File("/nonexistent/x.apk"), offer()))
}
