package tech.fatline.core

import org.json.JSONArray
import org.json.JSONObject
import kotlin.test.*

/** Two synthetic members on the real Worker, run locally with throwaway storage. */
class PostingWorkerTest {
    @Test fun postingParity() {
        val process = ProcessBuilder("node", "fixtures/worker.mts").redirectError(ProcessBuilder.Redirect.INHERIT).start()
        val input = process.inputStream.bufferedReader()
        val output = process.outputStream.bufferedWriter()
        fun read(): JSONObject {
            while (true) {
                val line = input.readLine() ?: error("Local Worker exited")
                if (line.startsWith("fixture ")) return JSONObject(line.removePrefix("fixture "))
            }
        }
        try {
            val worker = read()
            val network = Network.fixture(worker.getInt("port"))
            fun join(invite: String, name: String): Account {
                val access = Access(Destination(network, invite))
                access.inspect()
                output.write(access.options(name)); output.newLine(); output.flush()
                return access.finishCredential(read().toString(), network.origin).also { Session(it).join() }
            }
            val fernAccount = join(worker.getString("invite"), "fern")
            val session = Session(fernAccount)
            val invite = session.request("/admin/invites", "POST", json("uses" to 1).toString().encodeToByteArray())
            val mossAccount = join(invite.getString("code"), "moss")
            val fern = Client(fernAccount)
            val moss = Client(mossAccount)
            val home = fern.home()
            moss.home()
            assertTrue(home.polls)
            fun row(ref: Ref) = session.request("/posts/${ref.hash}").getJSONObject("post")
            fun verify(row: JSONObject, host: Network = network) = Verifier(host) { session.request("/keys/$it") }.read(row)
            fun JSONObject.copy() = JSONObject(toString())

            // Polls and votes
            val asked = fern.submit(fern.preparePoll("Where, @moss?", listOf("Tartine", "Zuni", "@fern")))
            var poll = requireNotNull(moss.post(asked.hash))
            assertEquals(listOf("Tartine", "Zuni", "@fern"), requireNotNull(poll.poll).options)
            assertEquals("Where, @moss?", Links.shown(poll))
            assertEquals(listOf(moss.fid), poll.mentions, "an option’s @name stays text")
            moss.vote(poll, 0)
            fern.vote(poll, 1)
            // The stamp has one-second precision, and another option in the same second still moves the vote.
            moss.vote(poll, 1)
            poll = requireNotNull(moss.post(asked.hash))
            assertEquals(listOf(0, 2, 0) to 1, requireNotNull(poll.poll).let { it.counts to it.voted })
            assertEquals(setOf(fern.fid, moss.fid), moss.voters(poll).filter { it.option == 1 }.map { it.fid }.toSet())
            assertFails { moss.vote(poll, 3) }
            val polled = row(asked)
            assertNotNull(verify(polled).poll)
            val options = JSONArray(listOf("Tartine", "Other", "@fern"))
            for (change in listOf<(JSONObject) -> Unit>(
                { it.put("options", options) }, { it.put("counts", JSONArray(listOf(1))) }, { it.put("counts", JSONArray(listOf(-1, 0, 0))) },
                { it.put("voted", 3) }, { it.put("fids", JSONArray(List(3) { JSONArray(List(5) { 1 }) })) },
            )) assertFails { verify(polled.copy().also { change(it.getJSONObject("poll")) }) }
            assertNull(verify(polled.copy().also { it.remove("poll") }).poll, "left out, a poll is its text")

            // Quotes, by what was signed and by the quoted post’s own signature
            val first = fern.publish("Took the ferry")
            val second = fern.publish("Something else")
            val quoting = moss.submit(moss.prepare("Me too", quote = first))
            val quoted = requireNotNull(fern.post(quoting.hash)).quotes.single()
            assertEquals("Took the ferry" to first, requireNotNull(quoted.post).text to quoted.post.ref)
            val quoteRow = row(quoting)
            fun embed(change: (JSONObject) -> Unit) = quoteRow.copy().also { change(it.getJSONArray("embeds").getJSONObject(0)) }
            for (change in listOf<(JSONObject) -> Unit>(
                { it.getJSONObject("post").put("text", "Missed the ferry") }, { it.put("post", row(second)) },
                { it.getJSONObject("post").put("fid", moss.fid) }, { it.put("post", polled) }, { it.put("post", JSONObject.NULL) },
            )) assertEquals(listOf(Quote(first.hash, null)), verify(embed(change)).quotes, "the quote goes, and the signed post stays")
            assertFails { verify(embed { it.put("hash", second.hash) }) }
            assertFails { verify(row(second).put("embeds", quoteRow.getJSONArray("embeds"))) }
            assertFails { verify(row(second).put("poll", polled.getJSONObject("poll"))) }
            assertFails { verify(quoteRow, Network.parse("other.example")) }
            val address = "${network.origin}/p/${first.hash}"
            assertFails("the app never signs a plaintext link") { moss.prepare(address, links = listOf(address)) }
            assertEquals("quote", session.request("/activity?quotes=1").rows("items").first().getString("kind"))

            // Previews come from the author’s phone, after the post
            val page = "https://example.com/menu"
            val sent = fern.prepare("Lunch? $page", links = listOf(page))
            val linked = fern.submit(sent)
            assertEquals(linked, fern.submit(sent), "the same bytes again are the same post")
            assertFalse(requireNotNull(moss.post(linked.hash)).links.single().hasPreview)
            val picture = fern.upload(java.util.Base64.getDecoder().decode(worker.getString("png")), "image/png").substringAfterLast('/')
            assertTrue(fern.sendPreviews(sent, listOf(LinkCard(page, "The \u202Emenu", "Soup\nBread")), mapOf(page to picture)))
            val card = requireNotNull(moss.post(linked.hash)).links.single()
            assertEquals(listOf("The menu", "Soup\nBread", 64, 48), listOf(card.title, card.description, card.width, card.height))
            assertTrue(moss.image(requireNotNull(card.image)).isNotEmpty())
            assertEquals("Lunch?", Links.shown(requireNotNull(moss.post(linked.hash))))
            val elsewhere = row(linked).also { it.getJSONArray("embeds").getJSONObject(0).getJSONObject("preview").put("image", "https://evil.example/x") }
            assertNull(verify(elsewhere).links.single().image)
            assertFailsWith<Refused> {
                Session(mossAccount).request("/posts/${linked.hash}/previews", "PUT",
                    json("previews" to JSONArray(listOf(json("url" to page, "title" to "Not yours")))).toString().encodeToByteArray())
            }

            // Shared text from another app mentions nobody
            val shared = fern.submit(fern.prepare("From a page: @moss", mentions = false))
            assertEquals(emptyList(), requireNotNull(fern.post(shared.hash)).mentions)

            // A post, a reply, a nested reply and a sibling
            val root = fern.publish("Dinner at mine")
            val one = moss.publish("I’m in", reply = fern.post(root.hash))
            Thread.sleep(1100) // The network sorts by whole seconds.
            val nested = fern.publish("Bring bread", reply = fern.post(one.hash))
            val stack = fern.timeline(false).page.stacks.single { it.id == root }
            assertEquals(listOf(root, one, nested), stack.posts.map { it.ref })
            assertEquals(listOf(false to true, true to true, true to false), stack.rows().map { (it as Row.Item).above to it.below })
            val screen = fern.thread(nested)
            val conversation = Conversation(screen.items.first().post, screen.items.drop(1).map { it.post }, nested)
            assertEquals(listOf(root, one), conversation.ancestors.map { (it as Row.Item).post.ref })
            assertEquals(nested, conversation.focus?.ref)
            fern.delete(requireNotNull(fern.post(root.hash)))
            val orphans = fern.timeline(false).page.stacks.single { it.id.hash == root.hash }.rows().map { it as Row.Item }
            assertEquals(listOf(Row.UNAVAILABLE, null), orphans.map { it.replyingTo })
            assertNull(fern.post(root.hash))
            assertNull(fern.post("0x" + "00".repeat(20)))
        } finally {
            output.close()
            if (!process.waitFor(10, java.util.concurrent.TimeUnit.SECONDS)) process.destroyForcibly()
        }
    }
}
