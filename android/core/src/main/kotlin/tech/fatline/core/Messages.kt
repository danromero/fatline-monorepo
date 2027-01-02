package tech.fatline.core

import java.io.ByteArrayOutputStream
import java.util.Base64
import org.json.JSONArray
import org.json.JSONObject

private const val epoch = 1609459200L
private const val storyMark = "fatline:story"

data class Ref(val fid: Long, val hash: String) {
    init { require(fid >= 0); hash.unhex(20) }
    internal fun bytes() = proto { number(1, fid); bytes(2, hash.unhex(20)) }
}

internal class Message(val hash: String, val bytes: ByteArray)

private class Writer : ByteArrayOutputStream() {
    fun varint(value: Long) {
        require(value >= 0)
        var n = value
        while (n >= 128) {
            write(n.toInt() or 128)
            n = n ushr 7
        }
        write(n.toInt())
    }
    fun number(field: Int, value: Long) {
        varint(8L * field)
        varint(value)
    }
    fun bytes(field: Int, data: ByteArray) {
        varint(8L * field + 2)
        varint(data.size.toLong())
        write(data)
    }
    fun string(field: Int, value: String) = bytes(field, value.encodeToByteArray())
}

private fun proto(body: Writer.() -> Unit) = Writer().apply(body).toByteArray()

/** A draft as messages store it: each mention leaves the text, and is kept with its byte offset. */
private class Split(draft: String, handles: Map<String, Long>) {
    val mentions = Writer()
    val offsets = Writer()
    val positions = mutableListOf<Long>()
    val text: String

    init {
        val plain = ByteArrayOutputStream()
        var start = 0
        val regex = Regex("(?<![\\p{L}\\p{N}_])@([a-zA-Z0-9_.-]+)")
        for (match in regex.findAll(draft)) {
            if (positions.size == 10) break
            var name = match.groupValues[1].lowercase()
            while (name !in handles && name.lastOrNull() in listOf('.', '_', '-')) name = name.dropLast(1)
            val fid = handles[name] ?: continue
            plain.write(draft.substring(start, match.range.first).encodeToByteArray())
            mentions.varint(fid)
            offsets.varint(plain.size().toLong())
            positions.add(plain.size().toLong())
            start = match.range.first + name.length + 1
        }
        plain.write(draft.substring(start).encodeToByteArray())
        text = plain.toByteArray().decodeToString()
    }
}

internal class Messages(private val account: Account, private val clock: () -> Long = ::now) {
    private fun sign(type: Int, body: ByteArray): Message {
        val data = proto {
            number(1, type.toLong())
            number(2, account.fid)
            number(3, clock() - epoch)
            bytes(minOf(7, type + 4), body)
        }
        val hash = digest(data)
        val bytes = proto {
            bytes(1, data)
            bytes(2, hash)
            number(3, 1)
            bytes(4, account.signer.sign(hash))
            number(5, 1)
            bytes(6, account.signer.public)
            bytes(7, data)
        }
        require(bytes.size <= 16384)
        return Message(hash.hex(), bytes)
    }

    fun post(
        text: String, handles: Map<String, Long>, images: List<String>, parent: Ref?, story: Boolean,
        quoteStory: Ref? = null, quote: Ref? = null, links: List<String> = emptyList(),
    ): Message {
        require(text.isNotBlank() || images.isNotEmpty() || quote != null || links.isNotEmpty())
        require(images.size <= 10 && listOfNotNull(quoteStory, quote).size + links.size <= MAX_LINKS)
        require(links.all(Links::embeddable))
        if (story) {
            require(parent == null && quoteStory == null && quote == null && links.isEmpty() && images.size <= 1)
            require(text.none { it in "\n\r\u2028\u2029" })
        }
        val split = Split(text, if (story) emptyMap() else handles)
        val plain = split.text.encodeToByteArray()
        require(plain.size <= if (story) 1024 else 4096)
        return sign(1, proto {
            if (!story) bytes(2, split.mentions.toByteArray())
            parent?.let { bytes(3, it.bytes()) }
            if (plain.isNotEmpty()) bytes(4, plain)
            if (!story) bytes(5, split.offsets.toByteArray())
            quoteStory?.let { bytes(6, proto { bytes(2, it.bytes()) }) }
            images.forEach { url ->
                require(url == account.network.image(url.substringAfterLast('/')))
                bytes(6, proto { string(1, url) })
            }
            quote?.let { bytes(6, proto { bytes(2, it.bytes()) }) }
            links.forEach { bytes(6, proto { string(1, it) }) }
            if (story) string(7, storyMark)
        })
    }

    /** Mentions count only in the question. The mark is a poll’s one embed, so nothing else goes with it. */
    fun poll(question: String, options: List<String>, handles: Map<String, Long>): Message {
        val split = Split(question, handles)
        val text = Polls.text(split.text, options)
        require(characters(Polls.draft(question, options)) <= 1024 && text.encodeToByteArray().size <= 4096)
        requireNotNull(Polls.read(text, split.positions))
        return sign(1, proto {
            bytes(2, split.mentions.toByteArray())
            string(4, text)
            bytes(5, split.offsets.toByteArray())
            bytes(6, proto { string(1, Polls.MARK) })
        })
    }

    /** A vote moves with a newer one, and is never taken back. */
    fun vote(target: Ref, option: Int) = sign(3, proto {
        require(option in 0 until Polls.MAX)
        number(1, Polls.VOTE + option)
        bytes(2, target.bytes())
    })

    fun reaction(target: Ref, add: Boolean) = sign(if (add) 3 else 4, proto {
        number(1, 1)
        bytes(2, target.bytes())
    })

    fun remove(target: Ref) = sign(2, proto {
        require(target.fid == account.fid)
        bytes(1, target.hash.unhex(20))
    })
}

// Only unsigned integers in the supported range and length-delimited fields are valid here.
private class Reader(val bytes: ByteArray) {
    var at = 0
    fun more() = at < bytes.size
    fun varint(): Long {
        var result = 0L
        for (shift in 0..56 step 7) {
            require(more())
            val b = bytes[at++].toInt() and 255
            result = result or ((b and 127).toLong() shl shift)
            if (b < 128) return result
        }
        error("Integer overflow")
    }
    fun chunk(): ByteArray {
        val size = varint()
        require(size <= bytes.size - at)
        val start = at
        at += size.toInt()
        return bytes.copyOfRange(start, at)
    }
}

private class Fields(bytes: ByteArray, allowed: IntRange, repeat: Int = -1) {
    private val values = mutableMapOf<Int, MutableList<Any>>()
    init {
        val reader = Reader(bytes)
        while (reader.more()) {
            val tag = reader.varint()
            require(tag / 8 in allowed.first.toLong()..allowed.last.toLong())
            val field = (tag / 8).toInt()
            val all = values.getOrPut(field) { mutableListOf() }
            require(all.isEmpty() || (field == repeat && all.size < 12))
            all.add(when (tag.toInt() and 7) {
                0 -> reader.varint()
                2 -> reader.chunk()
                else -> error("Unsupported wire type")
            })
        }
    }
    fun number(n: Int) = values[n]?.single() as Long?
    fun bytes(n: Int) = values[n]?.single() as ByteArray?
    fun all(n: Int) = values[n].orEmpty().map { it as ByteArray }
    fun packed(n: Int) = buildList {
        val reader = Reader(bytes(n) ?: return@buildList)
        while (reader.more()) {
            require(size < 10)
            add(reader.varint())
        }
    }
}

private fun ref(data: ByteArray): Ref {
    val fields = Fields(data, 1..2)
    return Ref(fields.number(1) ?: 0, requireNotNull(fields.bytes(2)).hex())
}

data class Post(
    val ref: Ref, val text: String, val time: Long, val parent: Ref?, val images: List<String>,
    val links: List<LinkCard>, val story: Boolean, val ends: Long?, val likes: Int, val liked: Boolean,
    val replies: Int, val seen: Boolean, val views: Int, val storyReply: Boolean,
    val quotes: List<Quote> = emptyList(), val poll: Poll? = null, val mentions: List<Long> = emptyList(),
    /** Width over height of each of [images] the network gave a size for, so a picture has its place before it loads. */
    val ratios: Map<String, Float> = emptyMap(),
)

/** A quoted post. Null when it was deleted, or when what the server sent isn’t what its author signed. */
data class Quote(val hash: String, val post: Post?)

/** As in NetworkSignatures.swift, names and counts remain server assertions. Never trust unsigned text. */
internal class Verifier(private val network: Network, private val lookup: (String) -> JSONObject) {
    private val approved = mutableMapOf<String, Long>()
    private val met = mutableMapOf<String, Result<JSONObject>>()

    /** Asks for every key [rows] were signed with at once, as the iPhone does. Each is still checked before its post shows. */
    fun meet(rows: List<JSONObject>) {
        fun signer(row: JSONObject) = runCatching {
            row.getString("message").takeIf { it.length <= 21848 }
                ?.let { Fields(Base64.getDecoder().decode(it), 1..7).bytes(6)?.hex() }
        }.getOrNull()
        met.clear()
        val keys = (rows + rows.flatMap { it.rows("embeds") }.mapNotNull { it.optJSONObject("post") })
            .mapNotNull(::signer).distinct().filter { it !in approved }
        if (keys.size > 1) together(keys.map { key -> { key to runCatching { lookup(key) } } }).toMap(met)
    }

    private fun verifyKey(key: String, fid: Long) {
        if (key !in approved) {
            val result = met.remove(key)?.getOrThrow() ?: lookup(key)
            require(result.getString("key") == key && result.getLong("fid") == fid)
            val text = approval(network.host, fid, key, result.getLong("issued"))
            checkEd(result.getString("deviceKey").unhex(32), text.encodeToByteArray(), result.getString("signature").unhex(64))
            approved[key] = fid
        }
        require(approved[key] == fid)
    }

    /** A quoted post must be the one its quote names, and may only show its own signed pictures. */
    private fun quoted(row: JSONObject, hash: String, fid: Long?): Quote = Quote(hash, row.optJSONObject("post")?.let {
        try {
            read(it, nested = true).also { post ->
                require(post.ref.hash == hash && (fid == null || post.ref.fid == fid) && !post.story)
            }
        } catch (e: Exception) {
            if (e is java.io.IOException && !(e is Refused && e.status == 404)) throw e
            null
        }
    })

    private fun poll(row: JSONObject, signed: List<String>?): Poll {
        fun JSONArray.numbers() = List(length()) { getLong(it) }
        val options = row.getJSONArray("options").let { all -> List(all.length()) { all.getString(it) } }
        val counts = row.getJSONArray("counts").numbers()
        val fids = row.getJSONArray("fids").let { all -> List(all.length()) { all.getJSONArray(it).numbers() } }
        val voted = if (row.isNull("voted")) null else row.getInt("voted")
        require(options == signed && counts.size == options.size && fids.size == options.size)
        require(counts.all { it in 0..1_000_000 } && fids.all { it.size <= Polls.FACES })
        require(voted == null || voted in options.indices)
        return Poll(options, counts.map(Long::toInt), fids, voted)
    }

    private fun preview(url: String, row: JSONObject?): LinkCard {
        fun text(key: String) = row?.string(key)?.takeIf { it.encodeToByteArray().size <= 1200 }
            ?.let { PageText.clean(it, lines = true) }
        // None of this is signed. A picture from anywhere else is left out, and the signed post still shows.
        val image = row?.string("image")?.let { runCatching { network.media(it) }.getOrNull() }
        fun size(key: String) = row?.optInt(key)?.takeIf { image != null && it in 1..100_000 }
        return LinkCard(url, text("title"), text("description"), image, size("width"), size("height"))
    }

    fun read(row: JSONObject): Post = read(row, nested = false)

    private fun read(row: JSONObject, nested: Boolean): Post {
        require(!row.optBoolean("deleted"))
        val encoded = row.getString("message")
        require(encoded.length <= 21848)
        val message = Fields(Base64.getDecoder().decode(encoded), 1..7)
        require(message.number(3) == 1L && message.number(5) == 1L)
        val data = requireNotNull(message.bytes(1) ?: message.bytes(7))
        message.bytes(7)?.let { require(it.contentEquals(data)) }
        val hash = digest(data)
        require(hash.contentEquals(message.bytes(2)) && row.getString("hash") == hash.hex())
        val signer = requireNotNull(message.bytes(6))
        checkEd(signer, hash, requireNotNull(message.bytes(4)))

        val fields = Fields(data, 1..5)
        require(fields.number(1) == 1L && (fields.number(4) ?: 0) == 0L)
        val fid = requireNotNull(fields.number(2))
        val stamp = requireNotNull(fields.number(3))
        require(fid > 0 && fid == row.getLong("fid") && stamp in 1..0xffffffffL && stamp + epoch == row.getLong("time"))
        val body = Fields(requireNotNull(fields.bytes(5)), 2..7, repeat = 6)
        val parent = body.bytes(3)?.let(::ref)
        require(row.string("parent") == parent?.hash)
        if (!row.isNull("parentFid")) require(parent?.fid == row.getLong("parentFid"))
        val story = body.bytes(7)?.let { require(it.decodeToString() == storyMark); true } ?: false
        require(story == row.optBoolean("story"))

        val text = body.bytes(4) ?: byteArrayOf()
        val mentions = body.packed(2)
        val offsets = body.packed(5)
        val names = row.rows("mentions")
        require(mentions.size == offsets.size && mentions.distinct() == names.map { it.getLong("fid") })
        val handles = names.associate { it.getLong("fid") to it.getString("username") }
        val shown = buildString {
            var at = 0
            offsets.forEachIndexed { i, offset ->
                require(offset in at.toLong()..text.size.toLong())
                append(text.decodeToString(at, offset.toInt(), throwOnInvalidSequence = true))
                append("@").append(handles.getValue(mentions[i]))
                at = offset.toInt()
            }
            append(text.decodeToString(at, text.size, throwOnInvalidSequence = true))
        }
        require(shown == row.getString("text"))

        val embeds = body.all(6).map {
            val embed = Fields(it, 1..2)
            require((embed.bytes(1) == null) != (embed.bytes(2) == null))
            embed.bytes(1)?.decodeToString(throwOnInvalidSequence = true) ?: ref(requireNotNull(embed.bytes(2)))
        }
        // The mark makes the post a poll, and nothing else can. The server leaves it out of the row’s embeds.
        val options = if (Polls.MARK !in embeds) null else {
            require(embeds.size == 1 && parent == null && !story)
            requireNotNull(Polls.read(text.decodeToString(throwOnInvalidSequence = true), offsets)).second
        }
        val poll = row.optJSONObject("poll")?.let { poll(it, options) }
        if (story) {
            require(parent == null && mentions.isEmpty() && embeds.size <= 1)
            embeds.forEach { require(it is String && it == network.image(it.substringAfterLast('/'))) }
        }
        val reply = row.optJSONObject("storyReply")
        if (reply != null) require(Ref(reply.getLong("fid"), reply.getString("hash")) in embeds)
        val images = mutableListOf<String>()
        val ratios = mutableMapOf<String, Float>()
        val links = mutableListOf<LinkCard>()
        val quotes = mutableListOf<Quote>()
        var index = if (options == null) 0 else embeds.size
        row.rows("embeds").forEach { embed ->
            val type = embed.getString("type")
            require(!nested || type == "image")
            val url = embed.string("url")
            while (index < embeds.size) {
                val signed = embeds[index++]
                if (type == "post" && signed is Ref && signed.hash == embed.getString("hash")) {
                    quotes.add(quoted(embed, signed.hash, signed.fid))
                    return@forEach
                }
                if (signed != url) continue
                when (type) {
                    "image" -> {
                        val id = url.substringAfterLast('/')
                        require(url == network.image(id))
                        val source = network.media(embed.getString("src"), id)
                        images.add(source)
                        val (width, height) = embed.optInt("width") to embed.optInt("height")
                        if (width > 0 && height > 0) ratios[source] = (width.toFloat() / height).coerceIn(0.1f, 10f)
                    }
                    "link" -> {
                        require(url.startsWith("https://"))
                        val here = PostLink.parse(url)
                        if (here?.host == network.host) quotes.add(quoted(embed, here.hash, null))
                        else links.add(preview(url, embed.optJSONObject("preview")))
                    }
                    else -> error("Unknown embed")
                }
                return@forEach
            }
            error("Unsigned embed")
        }
        verifyKey(signer.hex(), fid)
        return Post(
            Ref(fid, hash.hex()), shown, stamp + epoch, parent, images, links, story,
            if (story) stamp + epoch + 86400 else if (row.isNull("ends")) null else row.getLong("ends"),
            row.optInt("likes"), row.optBoolean("liked"), row.optInt("replies"),
            row.optBoolean("seen"), row.optInt("views"), reply != null,
            quotes, poll, mentions.distinct(), ratios,
        )
    }
}
