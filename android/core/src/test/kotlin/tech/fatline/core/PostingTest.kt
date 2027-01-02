package tech.fatline.core

import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.DataOutputStream
import java.io.File
import java.util.Base64
import kotlin.test.*

/** Synthetic text and keys only. Cases follow the upstream Swift tests and shared vectors. */
class PostingTest {
    private val network = Network.parse("pine.example")
    private val hash = "0x" + "ab".repeat(20)
    private val link = "https://pine.example/p/$hash"
    private val vectors = JSONObject(File("../../network/test/poll-vectors.json").readText())

    private fun account(seed: ByteArray, fid: Long, host: String = "pine.example") = Account.restore(
        ByteArrayOutputStream().also { out ->
            DataOutputStream(out).use {
                it.writeInt(1); it.writeUTF(host); it.writeLong(fid)
                it.write(ByteArray(64)); it.write(seed); it.write(ByteArray(32))
            }
        }.toByteArray(),
    )

    private fun post(name: String, time: Long, parent: Post? = null, fid: Long = 1, mentions: List<Long> = emptyList(), text: String = name) = Post(
        Ref(fid, "0x" + name.encodeToByteArray().hex().drop(2).padEnd(40, '0')), text, time, parent?.ref, emptyList(), emptyList(),
        false, null, 0, false, 0, false, 0, false, mentions = mentions,
    )

    @Test fun pollTextsReadAsUpstream() {
        val cases = vectors.rows("texts")
        assertTrue(cases.size > 30)
        cases.forEach { case ->
            val offsets = case.getJSONArray("positions").let { all -> List(all.length()) { all.getLong(it) } }
            val read = Polls.read(case.getString("text"), offsets)
            assertEquals(case.getBoolean("valid"), read != null, case.getString("name"))
            if (read != null) {
                assertEquals(case.getString("question"), read.first)
                assertEquals(case.getJSONArray("options").toList(), read.second)
            }
        }
    }

    @Test fun pollAndVoteBytesMatchUpstream() {
        val (poll, vote) = vectors.rows("messages")
        fun signed(case: JSONObject) = Messages(account(case.getString("key").unhex(32), case.getLong("fid"))) { case.getLong("time") }
        val options = poll.getJSONArray("options").toList().map(Any?::toString)
        assertEquals(poll.getString("base64"), Base64.getEncoder().encodeToString(signed(poll).poll(poll.getString("text"), options, emptyMap()).bytes))
        val target = vote.getJSONObject("target").let { Ref(it.getLong("fid"), it.getString("hash")) }
        assertEquals(vote.getString("base64"), Base64.getEncoder().encodeToString(signed(vote).vote(target, vote.getInt("option")).bytes))
        assertFails { signed(vote).vote(target, 4) }
        for (bad in listOf(listOf("One"), List(5) { "$it" }, listOf("a", " b"), listOf("a", "b\nc"), listOf("a", "x".repeat(41)))) {
            assertFails { signed(poll).poll("Which?", bad, emptyMap()) }
        }
        assertFails { signed(poll).poll(" \n", listOf("a", "b"), emptyMap()) }
    }

    @Test fun votesMoveAtOnce() {
        val poll = Poll(listOf("a", "b"), listOf(1, 0), listOf(listOf(7), emptyList()), null)
        val voted = poll.voting(0, 3)
        assertEquals(listOf(2, 0) to listOf(listOf(3L, 7L), emptyList()), voted.counts to voted.fids)
        val moved = voted.voting(1, 3)
        assertEquals(listOf(1, 1) to listOf(listOf(7L), listOf(3L)), moved.counts to moved.fids)
        assertSame(moved, moved.voting(1, 3))
        assertEquals("1 vote", Polls.countText(poll.total))
    }

    @Test fun onlyAnAtStartingAWordSuggests() {
        fun query(text: String) = Mentions.query(text, text.length)?.name
        mapOf("@" to "", "Thanks @sa" to "sa", "(@ada.eth" to "ada.eth", "line one\n@al" to "al").forEach { (text, name) ->
            assertEquals(name, query(text))
        }
        listOf("", "hello", "mail me at sam@example", "@sana ", "@sa!").forEach { assertNull(query(it)) }
        val text = "Thanks @sa for the ladder"
        assertEquals("Thanks @sana  for the ladder" to 13, Mentions.complete(text, requireNotNull(Mentions.query(text, 10)), "sana"))
    }

    @Test fun suggestionsFollowTheConversation() {
        fun member(fid: Long, name: String, display: String = "", muted: Boolean = false) = Member(fid, name, null, display, muted = muted)
        val members = listOf(member(1, "dev", "Dev"), member(2, "sana", "Sana Okafor"), member(3, "sam", "Sam Reyes"),
            member(4, "olive", "Oli Sanchez"), member(5, "salt", muted = true))
        fun names(typed: String) = Mentions.members(typed, members, 1).map { it.username }
        assertEquals(listOf("olive", "sam", "sana"), names("sa"))
        assertEquals(listOf("sana"), names("okaf"))
        assertEquals(emptyList(), names("d"))
        assertEquals(listOf("feedback"), Mentions.members("fe", members, 1, feedback = true).map { it.username })
        assertEquals(3, Mentions.members("", members, 1, feedback = true).size)
        assertEquals(listOf(4L, 3L, 2L), Mentions.members("", members, 1, mapOf(3L to 10L), mapOf(4L to 2L)).map { it.fid })
        val question = post("q", 5, fid = 1)
        val posts = listOf(post("a", 7, question, 2), post("b", 9, fid = 1, mentions = listOf(4)), post("c", 11, fid = 6))
        assertEquals(mapOf(2L to 7L, 4L to 9L), Mentions.talkedWith(posts, 1))
        assertEquals(mapOf(2L to 7L, 6L to Long.MAX_VALUE), Mentions.inConversation(posts, 6, 1))
        val query = requireNotNull(Mentions.query("hi\n@fe", 6))
        assertFalse(Mentions.startsPost("hi\n@fe", query))
    }

    @Test fun linksGetCardsOnlyOverHttps() {
        assertEquals("https://example.com/menu", Links.card("Lunch at https://example.com/menu today"))
        assertEquals("https://example.com/menu", Links.card("Lunch at example.com/menu."))
        assertEquals("https://b.example.com", Links.card("http://plain.example.com then https://b.example.com"))
        assertEquals("https://a.example/x_(y)", Links.card("(https://a.example/x_(y))"))
        listOf("No links here.", "notes.txt", "sam@example.com", "https://u:p@example.com/", "javascript:alert(1)", link,
            "https://a.example/" + "x".repeat(256)).forEach { assertNull(Links.card(it), it) }
    }

    @Test fun onlyThisNetworksPostsAreQuoted() {
        fun quote(text: String) = Links.quote(text, network)
        val found = requireNotNull(quote("See https://example.com and ${link.replace("0xab", "0xAB")} now"))
        assertEquals(hash, found.first.hash)
        listOf("https://other.example/p/$hash", "https://pine.example.evil.example/p/$hash", "https://pine.example@evil.example/p/$hash",
            "http://pine.example/p/$hash", "https://pine.example/p/0x1234", "https://pine.example/p/$hash/x", "https://pine.example/i/CODE",
        ).forEach { assertNull(quote(it), it) }
        fun removed(text: String) = Links.removing(requireNotNull(quote(text)).second, text)
        assertEquals("Doing this tomorrow." to 20, removed("Doing this tomorrow. $link"))
        assertEquals("See for the plan" to 4, removed("See $link for the plan"))
        assertEquals("is the plan" to 0, removed("$link is the plan"))
        assertEquals("" to 0, removed(link))
    }

    @Test fun cardsTakeTheirTrailingLink() {
        val page = "https://x.com/someone/status/1"
        fun shown(text: String, title: String? = "Page") = Links.shown(post("a", 1, text = text).copy(
            links = listOf(LinkCard(page, title)), quotes = listOf(Quote(hash, null))))
        assertEquals("", shown(page))
        assertEquals("Look", shown("Look\n\n$page $link"))
        assertEquals("see", shown("see x.com/someone/status/1"))
        assertEquals("$page is the one", shown("$page is the one"))
        assertEquals("see $page", shown("see $page", null))
        assertEquals("see https://other.example", shown("see https://other.example"))
    }

    @Test fun sharedTextAndLinks() {
        assertEquals(SharedText("", "https://example.com/a?b=c"), SharedText.parse(" https://example.com/a?b=c\n"))
        assertEquals(SharedText("http://example.com/", null), SharedText.parse("http://example.com/"))
        val long = "https://example.com/" + "x".repeat(300)
        assertEquals(SharedText(long, null), SharedText.parse(long))
        assertEquals(SharedText("Read https://example.com", null), SharedText.parse("Read https://example.com"))
        listOf("", "  \n", "https://user:secret@example.com/", "https://pine.example@evil.example/", "x".repeat(20_001)).forEach {
            assertNull(SharedText.parse(it))
        }
        assertEquals(SharedText("javascript:alert(1)", null), SharedText.parse("javascript:alert(1)"))
    }

    @Test fun anotherAccountsPostNeverLeaves() {
        val seed = ByteArray(32) { it.toByte() }
        val post = Client(account(seed, 7)).prepare("Hello", links = listOf("https://example.com/"))
        // These fail before any request: none of these hosts exist.
        for (other in listOf(account(seed, 7, "oak.example"), account(seed, 8), account(ByteArray(32), 7))) {
            assertFailsWith<IllegalArgumentException> { Client(other).submit(post) }
            assertFailsWith<IllegalArgumentException> { Client(other).sendPreviews(post, listOf(LinkCard("https://example.com/", "Hi"))) }
        }
        assertFailsWith<IllegalArgumentException> { Client(account(seed, 7)).sendPreviews(post, listOf(LinkCard("https://other.example/", "Hi"))) }
        val client = Client(account(seed, 7))
        for (links in listOf(listOf("http://example.com"), listOf("fatline:poll"), List(3) { "https://example.com/$it" })) {
            assertFails { client.prepare("Hello", links = links) }
        }
        assertFails { client.prepare("Hello", listOf("https://oak.example/m/" + "a".repeat(22))) }
        assertFails { client.prepare("x".repeat(1025)) }
        assertEquals(1024, characters("👨‍👩‍👧‍👦".repeat(1024)))
    }

    private fun layout(text: String, focus: String = "R", opened: Int? = null, whole: Boolean = false): Pair<String, String> {
        val root = post("R", 1)
        val made = linkedMapOf("R" to root)
        text.split(' ').filter(String::isNotEmpty).forEachIndexed { i, item ->
            val (name, parent) = item.split('<')
            made[name] = post(name, i + 2L, made[parent] ?: post(parent, 0))
        }
        fun read(rows: List<Row>) = rows.joinToString(" ") { row ->
            when (row) {
                is Row.Item -> row.post.text + (if (row.above) "^" else "") + (if (row.below) "v" else "") +
                    (if (row.replyingTo == Row.UNAVAILABLE) "?" else if (row.replyingTo != null) "@" else "")
                is Row.More -> if (row.open) "-" else "+(${row.count})"
                is Row.NextPage -> ">"
                Row.Earlier -> "..."
            }
        }
        val conversation = Conversation(root, made.values.drop(1), made.getValue(focus).ref,
            if (opened == null) emptyMap() else mapOf(made.getValue("a").ref to opened), whole)
        return read(conversation.ancestors) to conversation.stacks.joinToString(" / ", transform = ::read)
    }

    @Test fun conversationsReadAsOnIPhone() {
        fun stacks(text: String, opened: Int? = null) = layout(text, opened = opened).second
        assertEquals("a / b", stacks("a<R b<R"))
        assertEquals("av b^", stacks("a<R b<a"))
        assertEquals("av b^ c", stacks("a<R b<a c<a"), "two answers to a have no line between them")
        assertEquals("av b^v c^", stacks("a<R b<a c<b"))
        assertEquals("av +(1) c^v d^", stacks("a<R b<a c<b d<c"))
        assertEquals("av +(2) d^", stacks("a<R b<a c<b d<a"))
        assertEquals("av - b^v c^ d e@", stacks("a<R b<a c<b d<a e<c", 1))
        assertEquals("av c^ / b", stacks("a<R b<R c<a"))
        val many = "a<R " + (1..12).joinToString(" ") { "r$it<a" }
        assertTrue(stacks(many, 1).endsWith("r10v >"))
        assertTrue(stacks(many, 2).endsWith("r12"))
    }

    @Test fun repliesShowWhatTheyAnswer() {
        assertEquals("Rv a^v" to "c", layout("a<R b<a c<b", "b"))
        assertEquals("Rv ... c^v", layout("a<R b<a c<b d<c", "d").first)
        assertEquals("Rv a^v b^v c^v", layout("a<R b<a c<b d<c", "d", whole = true).first)
        // m was deleted or didn’t check out. Its replies stay, and nothing joins them to another post.
        assertEquals("a / xv? y^", layout("a<R x<m y<x").second)
    }

    @Test fun feedStacksJoinOnlyAnswers() {
        val root = post("R", 1)
        val run = post("r", 2, root)
        val a = post("a", 3, root, 2)
        val b = post("b", 4, root, 3)
        val nested = post("n", 5, a, 3)
        fun rows(post: Post?, replies: List<Post>, run: List<Post> = emptyList(), behind: Int = 0) =
            Stack(post, run, replies, behind, listOf(4), root.ref).rows()
        assertEquals(listOf(Row.Item(root, below = true), Row.Item(a, above = true, below = true), Row.Item(nested, above = true)),
            rows(root, listOf(a, nested)))
        assertEquals(listOf(Row.Item(root, below = true), Row.Item(a, above = true), Row.Item(b, replyingTo = 1)), rows(root, listOf(a, b)))
        assertEquals(listOf(Row.Item(root, below = true, run = listOf(run)), Row.More(root.ref, 2, listOf(4)), Row.Item(b, above = true)),
            rows(root, listOf(b), listOf(run), 2))
        // The top post is missing, so nothing may look joined to it or stand in for it.
        assertEquals(listOf(Row.Item(a, replyingTo = Row.UNAVAILABLE), Row.Item(b, replyingTo = Row.UNAVAILABLE)), rows(null, listOf(a, b)))
        val page = Page(listOf(Entry(root), Entry(a, nested = true)), null, 0, stacks = listOf(Stack(root, emptyList(), listOf(a), id = root.ref)))
        val liked = page.with(a.copy(likes = 1))
        assertEquals(1, liked.items[1].post.likes)
        assertEquals(1, liked.stacks[0].replies[0].likes)
        assertEquals(1, page.plus(page).stacks.size)
    }
}
