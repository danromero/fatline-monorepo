package tech.fatline.core

import org.json.JSONObject
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFails
import kotlin.test.assertTrue

class WorkerTest {
    @Test fun browserNetwork() {
        val process = ProcessBuilder("node", "fixtures/worker.mts")
            .redirectError(ProcessBuilder.Redirect.INHERIT).start()
        val input = process.inputStream.bufferedReader()
        val output = process.outputStream.bufferedWriter()
        fun read(): JSONObject {
            while (true) {
                val line = input.readLine() ?: error("Local Worker exited")
                if (line.startsWith("fixture ")) return JSONObject(line.removePrefix("fixture "))
            }
        }
        fun answer(options: String): JSONObject {
            output.write(options)
            output.newLine()
            output.flush()
            return read()
        }
        try {
            val worker = read()
            val network = Network.fixture(worker.getInt("port"))
            val registration = Access(Destination(network, worker.getString("invite")))
            registration.inspect()
            val expected = network.origin
            val creation = answer(registration.options(" @Fern ")).toString()
            assertFails { registration.finishCredential(creation, "https://different.example") }
            val first = registration.finishCredential(creation, expected)
            val firstSession = Session(first)
            firstSession.join()
            assertTrue(firstSession.request("/network").getBoolean("pqRequired"))

            val signin = Access(Destination(network))
            val second = run {
                val callback = answer(signin.options()).getString("url")
                assertFails { signin.finishBrowser(callback.replace("network=", "network=another.")) }
                signin.finishBrowser(callback).also {
                    assertFails { signin.finishBrowser(callback) }
                }
            }
            assertEquals(first.fid, second.fid)
            val session = Session(second)
            session.join()
            val client = Client(second)
            val home = client.home()
            assertTrue(home.admin && !home.protect)
            val link = client.adminLink()
            assertTrue(link.startsWith(network.origin + "/admin/login?token="))
            assertEquals(43, link.substringAfter("?token=").length)
            assertTrue(home.stories && home.lobby && home.pictures > 0)
            val image = client.upload(java.util.Base64.getDecoder().decode(worker.getString("png")), "image/png")
            val root = client.publish("🌿 Hello @fern.", listOf(image))
            val timeline = client.timeline(true)
            assertEquals(0, timeline.page.hidden)
            val post = timeline.page.items.single().post
            assertEquals("🌿 Hello @fern.", post.text)
            assertEquals(root, post.ref)
            assertTrue(client.image(post.images.single()).isNotEmpty())
            assertTrue(post.ratios.getValue(post.images.single()) > 0)
            assertEquals(root, client.search("Hello").items.single().post.ref)
            assertEquals(root, client.search("", saved = listOf(root.hash)).items.single().post.ref)
            val reply = client.publish("Thread", reply = post)
            assertEquals(reply, client.thread(root).items.last().post.ref)
            client.like(post)
            val liked = client.thread(root).items.first().post
            assertTrue(liked.liked)
            client.like(liked)
            assertTrue(!client.thread(root).items.first().post.liked)

            val story = client.publish("A story", listOf(image), story = true)
            val read = client.timeline(true).stories.single()
            assertEquals(story, read.ref)
            client.seen(read)
            client.delete(read)
            assertTrue(client.timeline(true).stories.isEmpty())
            client.chat("Hello lobby")
            assertEquals("Hello lobby", client.lobby().last().text)
            client.activity()
            val row = session.request("/posts/${root.hash}").getJSONObject("post")
            val verifier = Verifier(network) { session.request("/keys/$it") }
            assertEquals(post.ref, verifier.read(row).ref)
            for ((field, value) in listOf("text" to "Changed", "fid" to 2, "story" to true, "hash" to "0x00")) {
                assertFails { verifier.read(JSONObject(row.toString()).put(field, value)) }
            }
            val wrongNetwork = Verifier(Network.parse("other.example")) { session.request("/keys/$it") }
            assertFails { wrongNetwork.read(row) }
            // An independent member on this disposable network, with a separate authenticator.
            val invitation = session.request("/admin/invites", "POST", "{}".encodeToByteArray())
            val guest = Access(Destination(network, invitation.getString("code")))
            val made = answer(guest.options("sage"))
            val other = Client(guest.finishCredential(made.toString(), network.origin))
            other.join()
            other.home()
            val otherRef = other.publish("Guest post")
            val response = other.publish("A real reply", reply = post)
            val mixed = client.activity().activityRows()
            assertTrue(mixed.any { it is Entry && it.post.ref == response && it.label == "Replied to you" })
            assertTrue(mixed.filterIsInstance<Joined>().flatMap { it.people }.any { it.fid == other.fid })
            val guestActivity = other.activity().activityRows()
            assertTrue(guestActivity.filterIsInstance<Joined>().flatMap { it.people }.none { it.fid == other.fid })
            assertTrue(guestActivity.none { it is Entry && it.post.ref == response })
            val fromOther = client.timeline(false).page.items.single { it.post.ref == otherRef }.post
            assertFails { client.setMuted(client.fid, true) }
            assertFails { client.report(post, "") }
            assertFails { client.report(fromOther, "🌿".repeat(257)) }
            client.report(fromOther, "Test note")
            val report = session.request("/admin/reports").rows("reports").single()
            assertEquals(otherRef.hash, report.getString("post"))
            assertEquals("Test note", report.getString("note"))
            client.setMuted(other.fid, true)
            assertTrue(client.home().members.getValue(other.fid).muted)
            assertTrue(client.activity().events.none { it is Join && it.fid == other.fid })
            assertTrue(client.timeline(false).page.items.none { it.post.ref == otherRef })
            client.setMuted(other.fid, false)
            assertTrue(!client.home().members.getValue(other.fid).muted)
            assertTrue(client.activity().events.any { it is Join && it.fid == other.fid })
            assertTrue(client.timeline(false).page.items.any { it.post.ref == otherRef })

            client.revoke(client.devices().single { !it.current })
            kotlin.test.assertFailsWith<SessionUnavailable> { firstSession.request("/network") }
            client.signOut()
            kotlin.test.assertFailsWith<SessionUnavailable> { client.home() }
            assertFails { Client(second).home() }
            assertFails { Client(second).adminLink() }
        } finally {
            output.close()
            if (!process.waitFor(10, java.util.concurrent.TimeUnit.SECONDS)) process.destroyForcibly()
        }
    }
}
