package ua.medtablo.player

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NavigationPolicyTest {
    private val policy = NavigationPolicy("https://tablo.example.org/")

    @Test fun allowsSameOriginPaths() {
        assertTrue(policy.isAllowed("https://tablo.example.org/"))
        assertTrue(policy.isAllowed("https://TABLO.example.org/player?x=1#a"))
        assertTrue(policy.isAllowed("https://tablo.example.org:443/p"))
    }

    @Test fun blocksOtherHostsAndSubdomains() {
        assertFalse(policy.isAllowed("https://evil.example.com/"))
        assertFalse(policy.isAllowed("https://sub.tablo.example.org/"))
        assertFalse(policy.isAllowed("https://tablo.example.org.evil.com/"))
    }

    @Test fun blocksDowngradeAndOtherPorts() {
        assertFalse(policy.isAllowed("http://tablo.example.org/"))
        assertFalse(policy.isAllowed("https://tablo.example.org:8443/"))
    }

    @Test fun blocksNonWebSchemesAndGarbage() {
        assertFalse(policy.isAllowed("file:///sdcard/x.html"))
        assertFalse(policy.isAllowed("intent://x#Intent;end"))
        assertFalse(policy.isAllowed("javascript:alert(1)"))
        assertFalse(policy.isAllowed("https://tablo.example.org@evil.com/"))
        assertFalse(policy.isAllowed("not a url"))
        assertFalse(policy.isAllowed(null))
    }

    @Test fun blocksTrickyHostsAndSchemes() {
        assertFalse(policy.isAllowed("https://tablo.example.org\\@evil.com/"))
        assertFalse(policy.isAllowed("https://tablo.example.org./"))
        assertFalse(policy.isAllowed("https://tablo%2eexample.org/"))
        assertFalse(policy.isAllowed("https://t\u0430blo.example.org/")) // Cyrillic "a"
        assertFalse(policy.isAllowed("about:blank"))
        assertFalse(policy.isAllowed("data:text/html,hi"))
        assertFalse(policy.isAllowed("blob:https://tablo.example.org/1"))
        assertFalse(policy.isAllowed("https://tablo.example.org:0/"))
        assertFalse(policy.isAllowed("https://tablo.example.org:99999/"))
    }

    @Test fun schemeCaseIsIgnored() {
        assertTrue(policy.isAllowed("HTTPS://tablo.example.org/x"))
    }
}
