package tech.fatline.core

import org.json.JSONObject
import java.net.URLEncoder

internal fun profileFields(name: String, bio: String): JSONObject {
    require(name.length <= 200 && bio.length <= 1000 && '\n' !in name && '\r' !in name)
    return json("displayName" to name.trim(), "bio" to bio.trim())
}

data class Member(
    val fid: Long, val username: String, val avatar: String?, val display: String,
    val bio: String = "", val muted: Boolean = false,
)
internal fun canCapture(role: Any?, rule: Any?) =
    role == "admin" || (role == "member" && rule == "allowed")

data class Home(
    val name: String, val members: Map<Long, Member>, val me: Member, val stories: Boolean, val lobby: Boolean,
    val retention: String, val pictures: Int, val characters: Int, val protect: Boolean, val admin: Boolean,
    val polls: Boolean = false, val feedback: Boolean = false,
)
data class Device(val key: String, val name: String, val current: Boolean, val signedIn: Boolean, val added: Long)
data class Line(val id: Long, val user: String, val text: String, val ends: Long, val reply: String?, val fid: Long = 0, val time: Long = 0, val answered: String? = null)
data class Entry(val post: Post, val label: String? = null, val nested: Boolean = false, override val at: Long = post.time) : ActivityRow
/** [items] is every post in order. The feed’s [stacks] group the same posts into conversations. */
data class Page(
    val items: List<Entry>, val next: String?, val hidden: Int,
    val events: List<ActivityRow> = emptyList(), val seen: Long? = null, val stacks: List<Stack> = emptyList(),
) {
    fun plus(older: Page) = Page(
        (items + older.items).distinctBy { it.post.ref to it.label }, older.next, hidden + older.hidden,
        (events + older.events).distinct(), seen, (stacks + older.stacks).distinctBy { it.id },
    )

    /** The same page with a newer copy of one post. */
    fun with(post: Post): Page {
        fun swap(old: Post) = if (old.ref == post.ref) post else old
        return copy(items = items.map { it.copy(post = swap(it.post)) }, stacks = stacks.map {
            it.copy(post = it.post?.let(::swap), run = it.run.map(::swap), replies = it.replies.map(::swap))
        })
    }
}

/** Whose session something was written in. A post never leaves from another one. */
data class Identity(val host: String, val fid: Long, val key: String)

/** Signed bytes kept until the network has them, so a retry can only send the same post again. */
class Submission internal constructor(internal val author: Identity, internal val message: Message, val links: List<String>) {
    val ref = Ref(author.fid, message.hash)
}
data class Timeline(val page: Page, val stories: List<Post>)

/** Serialize client operations in the UI. Image GETs use a separate, unauthenticated transport. */
class Client(private val account: Account) {
    val network = account.network
    val fid = account.fid
    val identity = Identity(network.host, account.fid, account.signer.key)
    private val session = Session(account)
    private val verifier = Verifier(network) { session.request("/keys/$it") }
    private val messages = Messages(account)
    private var handles = emptyMap<String, Long>()
    private var hidden = 0

    fun join() = session.join()

    fun home(): Home {
        val (info, listed) = together(listOf({ session.request("/network") }, { session.request("/members") }))
        val you = info.getJSONObject("you")
        require(you.getLong("fid") == fid)
        val members = (listed.rows("members") + you).associate {
            val id = it.getLong("fid")
            val avatar = it.string("avatar")?.let { url -> runCatching { network.media(url) }.getOrNull() }
            id to Member(id, it.getString("username"), avatar, it.string("displayName").orEmpty(), it.string("bio").orEmpty(), it.optBoolean("muted"))
        }
        handles = members.values.associate { it.username.lowercase() to it.fid }
        return Home(
            info.getString("name"), members, members.getValue(fid), info.optBoolean("stories"),
            info.optBoolean("lobby"), info.getString("retention"), info.optInt("maxPictures").coerceIn(0, 10),
            info.optInt("maxCharacters", 280).coerceIn(1, 1024), !canCapture(you.opt("role"), info.opt("screenshots")),
            you.opt("role") == "admin", info.optBoolean("polls"), info.optBoolean("feedback"),
        )
    }

    private fun checked(row: JSONObject): Post? {
        if (row.optBoolean("deleted")) return null
        return try {
            verifier.read(row).takeIf { (it.ends ?: Long.MAX_VALUE) > now() }
        } catch (e: Exception) {
            if (e is java.io.IOException && !(e is Refused && e.status == 404)) throw e
            hidden++
            null
        }
    }

    private fun cursor(next: String?, first: Boolean = false) =
        if (next == null) "" else (if (first) "?" else "&") + "cursor=" + URLEncoder.encode(next, "UTF-8")

    fun timeline(includeStories: Boolean, next: String? = null): Timeline {
        hidden = 0
        val answers = together(listOfNotNull(
            { session.request("/feed?threads=2" + cursor(next)) },
            if (includeStories) ({ session.request("/stories") }) else null,
        ))
        val feed = answers.first()
        val shared = answers.getOrNull(1)?.rows("people").orEmpty().flatMap { it.rows("stories") }
        verifier.meet(feed.rows("items").flatMap { listOf(it.getJSONObject("post")) + it.rows("run") + it.rows("replies") } + shared)
        val stacks = feed.rows("items").map { item ->
            val row = item.getJSONObject("post")
            fun posts(key: String) = item.rows(key).mapNotNull(::checked).filter { !it.story }
            val behind = item.optJSONObject("behind")
            val faces = behind?.optJSONArray("fids")
            Stack(
                checked(row)?.takeUnless { it.story }, posts("run"), posts("replies"),
                behind?.optInt("count")?.coerceIn(0, 1_000_000) ?: 0,
                List(minOf(faces?.length() ?: 0, Conversation.FACES)) { requireNotNull(faces).getLong(it) },
                Ref(row.getLong("fid"), row.getString("hash")),
            )
        }.filter { it.posts.isNotEmpty() }
        val items = stacks.flatMap { stack ->
            listOfNotNull(stack.post).map { Entry(it) } + (stack.run + stack.replies).map { Entry(it, nested = true) }
        }
        val stories = shared.mapNotNull(::checked).filter { it.story }
        return Timeline(Page(items.distinctBy { it.post.ref }, feed.string("next"), hidden, stacks = stacks), stories)
    }

    fun thread(ref: Ref, next: String? = null): Page {
        if (next != null) {
            // Older replies come from whichever post the first page was read from.
            val from = next.substringBefore(' ').also { it.unhex(20) }
            return conversation(session.request("/posts/$from" + cursor(next.substringAfter(' '), true)), from)
        }
        val result = session.request("/posts/${ref.hash}")
        val post = checked(result.getJSONObject("post"))?.also { require(it.ref == ref) }
        // A reply’s own answer has only the replies to it. Its conversation has what it answers too.
        val root = result.getJSONObject("post").string("root")
        if (post?.parent != null && root != null) {
            root.unhex(20)
            val whole = try { conversation(session.request("/posts/$root"), root) } catch (e: Refused) {
                if (e.status != 404) throw e
                null
            }
            if (whole != null && whole.items.any { it.post.ref == ref }) return whole
        }
        return conversation(result, ref.hash)
    }

    private fun conversation(result: JSONObject, hash: String): Page {
        hidden = 0
        verifier.meet(listOf(result.getJSONObject("post")) + result.rows("replies"))
        val post = checked(result.getJSONObject("post"))?.also { require(it.ref.hash == hash) }
        val entries = listOfNotNull(post).map { Entry(it) } + result.rows("replies").mapNotNull(::checked).map { Entry(it, nested = true) }
        return Page(entries, result.string("next")?.let { "$hash $it" }, hidden)
    }

    /** One post as it is now, for a quote or after a vote. Null when it isn’t here or doesn’t check out. */
    fun post(hash: String): Post? {
        hash.unhex(20)
        val before = hidden
        return try {
            checked(session.request("/posts/$hash").getJSONObject("post"))?.takeIf { it.ref.hash == hash && !it.story }
        } catch (e: Refused) {
            if (e.status != 404) throw e
            null
        } finally { hidden = before }
    }

    fun search(query: String, next: String? = null, saved: List<String>? = null): Page {
        hidden = 0
        val args = if (saved != null) {
            require(saved.size <= 50)
            if (saved.isEmpty()) return Page(emptyList(), null, 0)
            json("hashes" to org.json.JSONArray(saved))
        } else {
            require(query.isNotBlank() && query.length <= 256)
            json("q" to query, "cursor" to next)
        }
        val result = session.request("/search", "POST", args.toString().encodeToByteArray())
        verifier.meet(result.rows("posts"))
        val posts = result.rows("posts").mapNotNull(::checked)
            .filter { saved == null || it.ref.hash in saved }.map { Entry(it) }
        return Page(posts, result.string("next"), hidden)
    }

    fun activity(next: String? = null): Page {
        hidden = 0
        val result = session.request("/activity?likes=1&quotes=1&storyreplies=1&joins=1&browsers=1" + cursor(next))
        return activityPage(result, fid, account.signer.key, next == null, ::checked).copy(hidden = hidden)
    }

    fun lobby() = session.request("/lobby?here=1").rows("lines").map {
        Line(it.getLong("id"), it.getString("username"), it.getString("text"), it.getLong("ends"),
            it.optJSONObject("reply")?.getString("text"), it.getLong("fid"), it.getLong("time"),
            it.optJSONObject("reply")?.optString("username")?.ifEmpty { null })
    }.filter { it.ends > now() }

    fun chat(text: String, reply: Long? = null) {
        require(text.isNotBlank())
        session.request("/lobby", "POST", json("text" to text, "reply" to reply).toString().encodeToByteArray())
    }

    fun devices() = session.request("/me/keys").rows("keys").map {
        val key = it.getString("key")
        key.unhex(32)
        require((key == account.signer.key) == it.getBoolean("current"))
        Device(key, it.string("label") ?: it.string("name") ?: "Device",
            it.getBoolean("current"), it.getBoolean("signedIn"), it.getLong("added"))
    }

    fun revoke(device: Device) {
        device.key.unhex(32)
        require(!device.current && device.key != account.signer.key)
        session.request("/me/keys/${device.key}", "DELETE")
    }

    fun signOut() { session.request("/me/keys/${account.signer.key}", "DELETE") }
    /** The Worker checks the current key and role again before minting the one-time link. */
    fun adminLink(): String = session.request("/admin-link", "POST", byteArrayOf()).getString("url")

    fun viewers(post: Post): List<String> {
        require(post.story && post.ref.fid == fid)
        return session.request("/stories/${post.ref.hash}/views").rows("viewers").map {
            "@" + it.getString("username") + if (it.optBoolean("liked")) " · Liked" else ""
        }
    }

    fun setMuted(member: Long, muted: Boolean) {
        require(member > 0 && member != fid)
        session.request("/mutes/$member", if (muted) "PUT" else "DELETE", if (muted) byteArrayOf() else null)
    }

    fun report(post: Post, note: String) {
        require(post.ref.fid != fid && note.length <= 2000 && note.encodeToByteArray().size <= 1024)
        val body = json("post" to post.ref.hash, "note" to note.trim())
        session.request("/reports", "POST", body.toString().encodeToByteArray())
    }

    private fun profile(fields: JSONObject) {
        val updated = session.request("/me", "PATCH", fields.toString().encodeToByteArray())
        require(updated.getLong("fid") == fid)
    }

    fun updateProfile(name: String, bio: String) =
        profile(profileFields(name, bio))

    fun updatePicture(jpeg: ByteArray) {
        val id = upload(jpeg).substringAfterLast('/')
        require(mediaId.matches(id))
        profile(json("avatar" to id))
    }

    fun image(url: String) = Transport(network).image(url)
    fun upload(bytes: ByteArray, type: String = "image/jpeg"): String {
        require(bytes.size in 1..10000000 && type in setOf("image/jpeg", "image/png"))
        val response = session.request("/media", "POST", bytes, type)
        return network.image(response.getString("id")).also { require(it == response.getString("url")) }
    }

    private fun send(message: Message): String {
        val result = session.request("/messages", "POST", message.bytes, "application/octet-stream")
        require(result.getString("hash") == message.hash)
        return message.hash
    }

    /** Signs a post without sending it. [mentions] is off for text another app wrote. */
    fun prepare(
        text: String, images: List<String> = emptyList(), reply: Post? = null, story: Boolean = false,
        quote: Ref? = null, links: List<String> = emptyList(), mentions: Boolean = true,
    ): Submission {
        require(!story || reply == null)
        require(characters(text) <= if (story) 140 else 1024)
        if (reply?.story == true) require(reply.ref.fid != fid && requireNotNull(reply.ends) > now())
        return Submission(identity, messages.post(
            text, if (mentions) handles else emptyMap(), images, reply?.takeUnless { it.story }?.ref, story,
            reply?.takeIf { it.story }?.ref, quote, links,
        ), links)
    }

    fun preparePoll(question: String, options: List<String>) =
        Submission(identity, messages.poll(question, options, handles), emptyList())

    fun submit(post: Submission): Ref {
        require(post.author == identity)
        require(send(post.message) == post.ref.hash)
        return post.ref
    }

    fun publish(text: String, images: List<String> = emptyList(), reply: Post? = null, story: Boolean = false): Ref =
        submit(prepare(text, images, reply, story))

    fun vote(post: Post, option: Int) {
        require(option in requireNotNull(post.poll).options.indices)
        send(messages.vote(post.ref, option))
    }

    /** Everyone who voted, newest first, up to the 1,000 the iPhone app reads. */
    fun voters(post: Post): List<Voter> {
        val found = linkedMapOf<Long, Voter>()
        var next: String? = null
        repeat(10) {
            val page = session.request("/posts/${post.ref.hash}/votes" + cursor(next, true))
            page.rows("voters").forEach {
                val voter = Voter(it.getLong("fid"), it.getString("username"), it.getInt("option"))
                if (voter.option in 0 until Polls.MAX) found.putIfAbsent(voter.fid, voter)
            }
            val following = page.string("next")
            if (following == null || following == next) return found.values.toList()
            next = following
        }
        return found.values.toList()
    }

    /** What this phone read from a post’s own links. [pictures] has an uploaded picture’s ID by link. */
    fun sendPreviews(post: Submission, cards: List<LinkCard>, pictures: Map<String, String> = emptyMap()): Boolean {
        require(post.author == identity && cards.all { it.url in post.links })
        fun send(lines: Boolean) {
            val rows = cards.take(MAX_LINKS).map { card ->
                json("url" to card.url, "title" to card.title?.let { PageText.clean(it) },
                    "description" to card.description?.let { PageText.clean(it, lines) }, "image" to pictures[card.url])
            }.filter { it.length() > 1 }
            if (rows.isEmpty()) return
            session.request("/posts/${post.ref.hash}/previews", "PUT",
                json("previews" to org.json.JSONArray(rows)).toString().encodeToByteArray())
        }
        try { send(lines = true) } catch (e: Refused) {
            // An older network refuses a line break in a description.
            if (e.status != 400 || cards.none { it.description?.contains('\n') == true }) throw e
            send(lines = false)
        }
        return cards.any { it.hasPreview }
    }

    fun like(post: Post) { send(messages.reaction(post.ref, !post.liked)) }
    fun delete(post: Post) { send(messages.remove(post.ref)) }
    fun seen(post: Post) {
        require(post.story)
        session.request("/stories/${post.ref.hash}/seen", "POST", byteArrayOf())
    }
}
