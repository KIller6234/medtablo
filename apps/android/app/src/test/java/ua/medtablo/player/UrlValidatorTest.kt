package ua.medtablo.player

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class UrlValidatorTest {
    @Test fun acceptsHttpsAndTrims() {
        assertEquals("https://a.example.org/", UrlValidator.normalize("  https://a.example.org/ "))
        assertEquals("https://a.example.org/p?x=1", UrlValidator.normalize("https://a.example.org/p?x=1"))
    }

    @Test fun addsEmptyPath() {
        assertEquals("https://a.example.org/", UrlValidator.normalize("https://a.example.org"))
        assertEquals("https://a.example.org/?x=1", UrlValidator.normalize("https://a.example.org?x=1"))
    }

    @Test fun rejectsHttpUnlessLocalDev() {
        assertNull(UrlValidator.normalize("http://a.example.org/"))
        assertNull(UrlValidator.normalize("http://a.example.org/", allowLocalHttp = true))
        assertNull(UrlValidator.normalize("http://10.0.2.2:5173/"))
        assertEquals("http://10.0.2.2:5173/", UrlValidator.normalize("http://10.0.2.2:5173/", allowLocalHttp = true))
    }

    @Test fun rejectsGarbage() {
        listOf(null, "", "  ", "a.example.org", "ftp://a.example.org/", "file:///x", "https://", "https://a b/", "https://u@a.example.org/", "javascript:alert(1)")
            .forEach { assertNull(it, UrlValidator.normalize(it)) }
    }

    @Test fun rejectsTrickyInput() {
        listOf(
            "https://a.example.org\\@evil.com/",
            "https://a%2eexample.org/",
            "https://a.example.org:0/",
            "https://a.example.org:99999/",
            "about:blank",
            "data:text/html,hi",
            "blob:https://a.example.org/1",
        ).forEach { assertNull(it, UrlValidator.normalize(it)) }
    }

    @Test fun acceptsExplicitPortAndUppercaseScheme() {
        assertEquals("https://a.example.org:8443/", UrlValidator.normalize("https://a.example.org:8443/"))
        assertEquals("HTTPS://a.example.org/", UrlValidator.normalize("HTTPS://a.example.org/"))
    }
}
