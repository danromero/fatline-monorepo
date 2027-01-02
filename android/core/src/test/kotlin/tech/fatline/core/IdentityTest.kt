package tech.fatline.core

import java.util.Base64
import org.json.JSONObject
import kotlin.test.*

class IdentityTest {
    @Test fun profileKeepsPictureSeparate() {
        val update = profileFields(" Fern ", " First\nSecond ")
        assertEquals("Fern", update.getString("displayName"))
        assertEquals("First\nSecond", update.getString("bio"))
        assertFalse(update.has("avatar"))
        assertFails { profileFields("line\nbreak", "") }
        assertFails { profileFields("", "a".repeat(1001)) }
    }

    @Test fun adminLoginIsExact() {
        val host = Network.parse("friends.example")
        val path = "/admin/login?token=" + "A".repeat(43)
        val good = host.origin + path
        assertEquals(good, host.checkedAdminUrl(good))
        listOf(good + "#", good + "&next=evil", good.dropLast(1), "https://friends.example.evil$path",
            "https://friends.example@evil.example$path", "http://friends.example$path",
            host.origin + "/x/.." + path).forEach { assertFails { host.checkedAdminUrl(it) } }
    }

    @Test fun onlyTrustedRolesCanCapture() {
        for (rule in listOf("names", "posts", "unknown", null)) {
            assertTrue(canCapture("admin", rule))
            assertFalse(canCapture("member", rule))
        }
        assertTrue(canCapture("member", "allowed"))
        for (role in listOf(null, "Admin", "unknown", true)) assertFalse(canCapture(role, "allowed"))
    }

    @Test fun callbackBindsOriginHostAndChallenge() {
        val network = Network.parse("friends.example")
        fun callback(origin: String = network.origin, challenge: String = "abc", cross: Boolean = false): String {
            val data = json("challenge" to challenge, "origin" to origin, "crossOrigin" to cross, "type" to "webauthn.get")
            val text = Base64.getUrlEncoder().withoutPadding().encodeToString(data.toString().encodeToByteArray())
            return "fatline://signedin?network=friends.example&id=YQ&clientDataJSON=$text&authenticatorData=Yg&signature=Yw"
        }
        assertEquals("YQ", browserAnswer(callback(), network, "abc").getString("id"))
        for (bad in listOf(
            callback("https://other.example"), callback(challenge = "other"), callback(cross = true),
            callback() + "&network=friends.example", callback() + "#wrong", callback().replace("id=YQ", "id="),
            callback().replace("signedin?", "signedin/path?"), callback().replace("network=friends", "network=other"),
        )) assertFails { browserAnswer(bad, network, "abc") }
    }

    @Test fun freshKeysAndPersistence() {
        val network = Network.parse("friends.example")
        val first = Account.fresh(network).admitted(JSONObject().put("fid", 1000000000000L).put("pq", true))
        val second = Account.fresh(network)
        assertNotEquals(first.device.key, second.device.key)
        assertNotEquals(first.device.key, first.signer.key)
        assertNotEquals(first.device.pqKey, first.signer.pqKey)
        val restored = Account.restore(first.encode())
        assertEquals(first.network.host, restored.network.host)
        assertEquals(first.fid, restored.fid)
        assertEquals(first.signer.key, restored.signer.key)
        assertEquals(first.device.pqHash, restored.device.pqHash)
        assertFails { Account.restore(first.encode().copyOf(32)) }
        assertFails { second.admitted(json("fid" to 1, "pq" to false)) }
    }

    @Test fun strictInviteCompletion() {
        val network = Network.parse("friends.example:8443")
        val good = "fatline://joined?network=friends.example%3A8443"
        assertSame(network, joinedNetwork(good, network))
        listOf(
            "$good#other", "$good&network=friends.example", "$good&next=elsewhere",
            "fatline://joined?network=friends.example", "fatline://joined?network=elsewhere.example",
            "fatline://joined@another.example?network=friends.example%3A8443",
            good.replace("joined?", "joined/next?"), good.replace("joined?", "signedin?"),
        ).forEach { assertFails { joinedNetwork(it, network) } }
    }

    @Test fun normalizedNameIsAlsoTheNameSigned() {
        assertEquals("fern", usernameOrNull(" @Fern "))
        assertEquals("a", usernameOrNull("A"))
        assertEquals("a-b", usernameOrNull("a-b"))
        assertEquals("a".repeat(20), usernameOrNull("a".repeat(20)))
        for (invalid in listOf("", "-fern", "fern-", "a.b", "two names", "admin", "@EVERYONE", "a".repeat(21))) {
            assertNull(usernameOrNull(invalid))
        }
    }

    @Test fun verifyOperationAndOriginBeforeAdmission() {
        val origin = "android:apk-key-hash:" + "a".repeat(43)
        fun encode(type: String, cross: Any = false) = Base64.getUrlEncoder().withoutPadding().encodeToString(
            json("origin" to origin, "challenge" to "abc", "type" to type, "crossOrigin" to cross)
                .toString().encodeToByteArray(),
        )
        val creation = encode("webauthn.create")
        verifyClientData(creation, "abc", origin, true)
        assertFails { verifyClientData(creation, "abc", origin, false) }
        assertFails { verifyClientData(creation, "abc", "https://friends.example", true) }
        assertFails { verifyClientData(encode("webauthn.get", "false"), "abc", origin, false) }
        assertFails { verifyClientData(encode("webauthn.get", true), "abc", origin, false) }
    }

    @Test fun malformedResponseAndRedirect() {
        val network = Network.parse("friends.example")
        assertFails { network.media("https://friends.example/redirect?url=https://other.example") }
        assertFails { network.media("https://friends.example@other.example/media/abc") }
        assertFails { Destination.parse("https://friends.example/b#short") }
        val verifier = Verifier(network) { error("Unknown signer") }
        assertFails { verifier.read(json("message" to "AA==")) }
    }
}
