package tech.fatline.core

import org.json.JSONObject
import java.io.File
import kotlin.test.*

class ProtocolTest {
    @Test fun acceptsOnlyExplicitHosts() {
        listOf(
            "http://www.example.org", "https://u:p@example.org", "127.0.0.1", "evil.local",
            "a.example#ok", "a.example:0", "a.example:65536", "a.example.", "//bad.host",
            "https://a.example/%2e%2e", "a.example:0443", "a.example\nb", "https://a.example/i/..",
            "fatline://join?network=a.example&invite=x&invite=y", "https://a.example/i/abc?x=3",
            "https://a.example\\@b.example/i/x", "https://a.example/i/a%2fb",
        ).forEach { assertFails(it) { Destination.parse(it) } }
        assertEquals("chat.example", Destination.parse("https://CHAT.example:443/").network.host)
        assertEquals("chat.example:8443", Destination.parse("abc@chat.example:8443").network.host)
        assertEquals("x", Destination.parse("fatline://join?network=a.example&invite=x").invite)
    }

    @Test fun sameImageAndOrigin() {
        val network = Network.parse("chat.example")
        val id = "a".repeat(22)
        val url = "https://chat.example/media/$id/display?e=1234567890&s=" + "s".repeat(43)
        assertEquals(url, network.media(url, id))
        assertFails { network.media(url, "b".repeat(22)) }
        assertFails { network.media(url.replace("chat.example", "chat.example.bad")) }
        assertFails { network.media("$url#fragment") }
        assertFails { network.media(url.replace("display", "../display")) }
    }

    @Test fun upstreamKeys() {
        val cases = JSONObject(File("../../network/test/pq-vectors.json").readText()).rows("cases")
        assertTrue(cases.isNotEmpty())
        cases.forEach {
            val key = Signing(randomBytes(32), it.getString("seed").unhex(32))
            assertEquals(it.getString("publicKey"), key.pqKey)
            assertEquals(it.getString("hash"), key.pqHash)
            assertEquals(3309, key.signPQ(it.getString("text")).unhex(3309).size)
        }
    }
}
