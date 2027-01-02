package tech.fatline.core

import java.net.URI
import java.util.Locale

private val grapheme = Regex("\\X")

/** Characters as a person sees them, as the network counts them. */
fun characters(text: String) = grapheme.findAll(text).count()

const val MAX_LINKS = 2
internal const val MAX_LINK_BYTES = 256

/** Votes are server assertions, as likes are. The options are checked against the signed text. */
data class Poll(val options: List<String>, val counts: List<Int>, val fids: List<List<Long>>, val voted: Int?) {
    val total get() = counts.sum()

    /** The poll as it reads once [fid] votes for [option], before the network answers. */
    fun voting(option: Int, fid: Long): Poll {
        if (option !in options.indices || option == voted) return this
        return copy(
            counts = counts.mapIndexed { i, n -> if (i == option) n + 1 else if (i == voted) maxOf(0, n - 1) else n },
            fids = fids.mapIndexed { i, all -> (if (i == option) listOf(fid) else emptyList()).plus(all - fid).take(Polls.FACES) },
            voted = option,
        )
    }
}

data class Voter(val fid: Long, val username: String, val option: Int)

/** As in NetworkPoll.swift and protocol/poll.ts. Nothing is trimmed when reading signed text. */
object Polls {
    internal const val MARK = "fatline:poll"
    internal const val VOTE = 16L
    internal const val FACES = 4
    const val MIN = 2
    const val MAX = 4
    const val OPTION_CHARACTERS = 40

    private fun fits(option: String) = characters(option) in 1..OPTION_CHARACTERS &&
        !option.startsWith(' ') && !option.endsWith(' ') && option.none { it.code <= 0x1f || it.code in 0x7f..0x9f }

    /** The question, a blank line and numbered options, whether or not they can be posted yet. */
    fun draft(question: String, options: List<String>) =
        question + "\n\n" + options.mapIndexed { i, option -> "${i + 1}. $option" }.joinToString("\n")

    internal fun text(question: String, options: List<String>): String {
        require(options.size in MIN..MAX && options.all(::fits))
        return draft(question, options)
    }

    /** The signed question and options, or null when the text is not a poll’s. */
    internal fun read(text: String, offsets: List<Long>): Pair<String, List<String>>? {
        val split = text.lastIndexOf("\n\n")
        if (split < 0) return null
        val question = text.substring(0, split)
        val lines = text.substring(split + 2).split('\n')
        if (lines.size !in MIN..MAX) return null
        val options = lines.mapIndexed { i, line ->
            val prefix = "${i + 1}. "
            if (!line.startsWith(prefix)) return null
            line.substring(prefix.length).also { if (!fits(it)) return null }
        }
        val length = question.encodeToByteArray().size
        if (offsets.any { it > length } || (offsets.isEmpty() && question.all { it == ' ' || it in '\t'..'\r' })) return null
        return question to options
    }

    fun question(shown: String) = shown.substringBeforeLast("\n\n", shown)

    fun countText(total: Int) = when (total) {
        0 -> "No votes yet"
        1 -> "1 vote"
        else -> "$total votes"
    }
}

/** The @name being typed, and the members it could be, as in MentionSuggestions.swift. */
object Mentions {
    private const val LIMIT = 3
    /** Not a member. The network looks for the text, so it stays text. */
    val feedback = Member(0, "feedback", null, "")

    data class Query(val start: Int, val end: Int, val name: String)

    private fun nameCharacter(c: Char) = c in 'a'..'z' || c in 'A'..'Z' || c in '0'..'9' || c in "-_."

    fun query(text: String, caret: Int): Query? {
        if (caret !in 0..text.length) return null
        var start = caret
        while (start > 0 && nameCharacter(text[start - 1])) start--
        if (start == 0 || text[start - 1] != '@') return null
        val before = text.getOrNull(start - 2)
        if (before != null && !before.isWhitespace() && before !in "([{\"'“‘") return null
        return Query(start - 1, caret, text.substring(start, caret))
    }

    fun startsPost(text: String, query: Query) = text.substring(0, query.start).isBlank()

    /** The completed text and where the caret goes. */
    fun complete(text: String, query: Query, username: String): Pair<String, Int> {
        val name = "@$username "
        return text.replaceRange(query.start, query.end, name) to query.start + name.length
    }

    /** Whoever replied to you or mentioned you, and whoever you replied to or mentioned. */
    fun talkedWith(posts: List<Post>, you: Long): Map<Long, Long> {
        val latest = mutableMapOf<Long, Long>()
        fun saw(fid: Long, time: Long) { if (fid != you) latest[fid] = maxOf(latest[fid] ?: time, time) }
        posts.forEach { post ->
            if (post.ref.fid == you) (listOfNotNull(post.parent?.fid) + post.mentions).forEach { saw(it, post.time) }
            else if (post.parent?.fid == you || you in post.mentions) saw(post.ref.fid, post.time)
        }
        return latest
    }

    /** Who wrote in a conversation. Whom the reply answers comes first. */
    fun inConversation(posts: List<Post>, answering: Long?, you: Long): Map<Long, Long> =
        posts.filter { it.ref.fid != you }.groupBy { it.ref.fid }.mapValues { (_, all) -> all.maxOf { it.time } } +
            listOfNotNull(answering?.takeIf { it != you }?.let { it to Long.MAX_VALUE })

    fun members(
        name: String, members: Collection<Member>, you: Long, talkedWith: Map<Long, Long> = emptyMap(),
        conversation: Map<Long, Long> = emptyMap(), feedback: Boolean = false,
    ): List<Member> {
        val typed = name.lowercase(Locale.ROOT)
        val first = listOf(this.feedback).filter { feedback && it.username.startsWith(typed) }
        return first + members.filter { member ->
            member.fid != you && !member.muted && member.username.isNotEmpty() &&
                (member.username.lowercase(Locale.ROOT).startsWith(typed) ||
                    member.display.lowercase(Locale.ROOT).split(Regex("\\s+")).any { it.isNotEmpty() && it.startsWith(typed) })
        }.sortedWith(
            compareByDescending<Member> { conversation[it.fid] ?: Long.MIN_VALUE }
                .thenByDescending { talkedWith[it.fid] ?: Long.MIN_VALUE }
                .thenBy { it.username.lowercase(Locale.ROOT) },
        ).take(LIMIT - first.size)
    }
}

/** A link to a post, `https://<host>/p/<hash>`. Only the fixture has a plaintext origin. */
data class PostLink(val host: String, val hash: String) {
    companion object {
        private val hash = Regex("0x[0-9a-f]{40}")
        fun parse(url: String): PostLink? {
            val uri = runCatching { URI(url) }.getOrNull() ?: return null
            val host = uri.rawAuthority?.lowercase(Locale.ROOT) ?: return null
            val scheme = uri.scheme.lowercase(Locale.ROOT)
            if (scheme != "https" && !(scheme == "http" && host.startsWith("localhost:"))) return null
            val found = uri.rawPath.orEmpty().takeIf { it.startsWith("/p/") }?.substring(3)?.lowercase(Locale.ROOT)
            return found?.takeIf(hash::matches)?.let { PostLink(host, it) }
        }
    }
}

object Links {
    data class Found(val start: Int, val end: Int, val url: String)

    // A bare name counts only with an ending people use, so “notes.txt” stays text. Upstream leaves this to iOS.
    private val endings = (Locale.getISOCountries().map { it.lowercase(Locale.ROOT) } + listOf(
        "uk", "eu", "com", "org", "net", "edu", "gov", "info", "app", "dev", "tech", "blog", "shop", "news", "xyz",
        "online", "site", "store", "cloud", "page", "world", "social", "events", "club", "art", "pub", "cafe",
    )).toSet()
    private val pattern = Regex(
        "(?<![\\p{L}\\p{N}_@./:-])(?:(https?)://[^\\s<>\"]+|((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+([a-z]{2,24}))(?![\\p{L}\\p{N}_@-])(?::[0-9]{1,5})?(?:[/?#][^\\s<>\"]*)?)",
        RegexOption.IGNORE_CASE,
    )

    private fun trimmed(raw: String): String {
        var end = raw.length
        while (end > 0) {
            val last = raw[end - 1]
            val open = when (last) { ')' -> '('; ']' -> '['; '}' -> '{'; else -> null }
            val loose = if (open == null) last in ".,;:!?'”’" else
                raw.substring(0, end).let { s -> s.count { it == last } > s.count { it == open } }
            if (!loose) break
            end--
        }
        return raw.substring(0, end)
    }

    /** Addresses typed without a scheme get https. Plain http is kept as typed, and never becomes a card. */
    fun find(text: String): List<Found> {
        if (text.none { it == '.' || it == ':' }) return emptyList()
        return pattern.findAll(text).take(20).mapNotNull { match ->
            val typed = trimmed(match.value)
            val scheme = match.groupValues[1]
            if (scheme.isEmpty() && match.groupValues[3].lowercase(Locale.ROOT) !in endings) return@mapNotNull null
            val uri = runCatching { URI(if (scheme.isEmpty()) "https://$typed" else typed) }.getOrNull()
            if (uri?.host == null || uri.rawUserInfo != null) return@mapNotNull null
            val url = uri.toASCIIString().let { if (scheme.isEmpty()) it else scheme.lowercase(Locale.ROOT) + it.substring(scheme.length) }
            Found(match.range.first, match.range.first + typed.length, url)
        }.toList()
    }

    fun embeddable(url: String) = url.startsWith("https://") && url.encodeToByteArray().size <= MAX_LINK_BYTES

    /** The link that gets a card. A link to a post gets none: the page behind it shows nothing of the post. */
    fun card(text: String) = find(text).firstOrNull { it.url.startsWith("https://") }?.url
        ?.takeIf { embeddable(it) && PostLink.parse(it) == null }

    fun quote(text: String, network: Network): Pair<PostLink, Found>? = find(text).firstNotNullOfOrNull { found ->
        PostLink.parse(found.url)?.takeIf { it.host == network.host }?.let { it to found }
    }

    /** The text without the link, still reading as a sentence, and where the caret goes. */
    fun removing(found: Found, text: String): Pair<String, Int> {
        val before = text.substring(0, found.start)
        val after = text.substring(found.end)
        val result = when {
            after.isBlank() -> before.trimEnd()
            before.isEmpty() || before.last().isWhitespace() -> before + after.trimStart(' ')
            else -> before + after
        }
        return result to minOf(found.start, result.length)
    }

    /** What a post says above its cards: no trailing link that a card or quote already shows. */
    fun shown(post: Post): String {
        val cards = post.links.filter { it.hasPreview }.map { it.url }
        var text = if (post.poll != null) Polls.question(post.text) else post.text
        while (true) {
            val start = text.trimEnd().indexOfLast { it.isWhitespace() } + 1
            val last = text.substring(start).trimEnd()
            val carded = cards.any { it.equals(last, true) || it.equals("https://$last", true) }
            val quoted = PostLink.parse(last)?.hash.let { hash -> hash != null && post.quotes.any { it.hash == hash } }
            if (last.isEmpty() || !(carded || quoted)) return text
            text = text.substring(0, start).trimEnd()
        }
    }

    /** Links to show on their own line: no card, and not in the text already. */
    fun loose(post: Post): List<String> = post.links.filter { link ->
        val bare = link.url.removePrefix("https://").removePrefix("www.")
        !link.hasPreview && !post.text.contains(bare, true)
    }.map { it.url }
}

/** One item from another app: some text, one web link, or one photo with its caption. */
data class SharedText(val text: String, val link: String?) {
    companion object {
        /**
         * Android has no separate type for a shared link, so text that is only an address is the link. One that
         * can’t be an attachment stays as text. Returns null for nothing to share or an address with a password.
         */
        fun parse(value: String): SharedText? {
            val text = value.trim()
            if (text.isEmpty() || text.length > 20_000) return null
            if (!text.startsWith("http://", true) && !text.startsWith("https://", true) || text.any(Char::isWhitespace)) {
                return SharedText(text, null)
            }
            val uri = runCatching { URI(text) }.getOrNull() ?: return SharedText(text, null)
            if (uri.rawUserInfo != null || '@' in uri.rawAuthority.orEmpty() || uri.host == null) return null
            val url = "https://" + uri.toASCIIString().substring("https://".length)
            return if (text.startsWith("https://", true) && Links.embeddable(url)) SharedText("", url) else SharedText(text, null)
        }
    }
}
