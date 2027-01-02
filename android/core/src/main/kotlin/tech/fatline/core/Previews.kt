package tech.fatline.core

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.Inet6Address
import java.net.InetAddress
import java.net.URI
import java.net.URL
import java.util.Locale

/** What a page says about itself. Never signed: a title, description and picture are only the page’s claims. */
data class LinkCard(
    val url: String, val title: String? = null, val description: String? = null, val image: String? = null,
    val width: Int? = null, val height: Int? = null,
) {
    val host: String get() = URI(url).host.orEmpty()
    val hasPreview get() = title != null || description != null || image != null
    /** A wide picture goes across the top of the card. */
    val wide get() = image != null && width != null && height != null && height > 0 && width >= 400 && width >= height * 1.5
}

/** A post on X, which shows as a quoted post does. Its picture is the author’s when small and square. */
data class XPost(val name: String, val handle: String) {
    companion object {
        private val hosts = setOf("x.com", "twitter.com").flatMap { listOf(it, "www.$it", "mobile.$it") }.toSet()
        private val title = Regex("(.+) \\(@([A-Za-z0-9_]{1,15})\\) on (?:X|Twitter)")

        internal fun at(url: String): Boolean {
            val uri = runCatching { URI(url) }.getOrNull() ?: return false
            val path = uri.path.orEmpty().split('/').filter(String::isNotEmpty)
            return uri.host?.lowercase(Locale.ROOT) in hosts && path.size >= 3 && path[1] == "status" && path[2].all { it in '0'..'9' }
        }

        fun of(card: LinkCard): XPost? = card.title?.takeIf { at(card.url) }?.let(title::matchEntire)
            ?.let { XPost(it.groupValues[1], it.groupValues[2]) }
    }
}

/** Reads a page’s tags, as in LinkPreview.swift. */
internal object PageText {
    private const val MOST = 300
    private val attribute = Regex("(?<![^\\s\"'=<>/])([^\\s\"'=<>/]++)\\s*+=\\s*+(?:\"([^\"]*)\"|'([^']*)'|([^\\s\"'>]+))")
    private val title = Regex("<title>([^<]+)", RegexOption.IGNORE_CASE)
    private val entity = Regex("&(?:#[xX]([0-9a-fA-F]{1,8})|#([0-9]{1,10})|(quot|apos|lt|gt|amp));")
    private val named = mapOf("quot" to "\"", "apos" to "'", "lt" to "<", "gt" to ">", "amp" to "&")

    fun parse(html: String, url: String): LinkCard {
        val tags = tags(html)
        fun first(vararg names: String, lines: Boolean = false) =
            names.firstNotNullOfOrNull { name -> tags[name]?.let { clean(entities(it), lines) } }
        val picture = listOf("og:image", "og:image:url", "twitter:image").firstNotNullOfOrNull(tags::get)?.let { raw ->
            runCatching { URI(url).resolve(entities(raw).trim()).toASCIIString() }.getOrNull()
        }
        return LinkCard(
            url, first("og:title", "twitter:title") ?: title.find(html)?.let { clean(entities(it.groupValues[1])) },
            first("og:description", "twitter:description", "description", lines = XPost.at(url)),
            picture?.takeIf { runCatching { publicPage(URL(it)) }.getOrDefault(false) },
        )
    }

    /** The first value under each name. Both the number and length of tags are bounded, for a page made to be slow. */
    private fun tags(html: String): Map<String, String> {
        val found = mutableMapOf<String, String>()
        var at = 0
        repeat(300) {
            at = html.indexOf("<meta", at, ignoreCase = true)
            if (at < 0) return found
            val start = at + 5
            at = start
            if (html.getOrNull(start)?.let { it.isLetterOrDigit() || it == '_' } != false) return@repeat
            var quote: Char? = null
            var end = start
            val limit = minOf(html.length, start + 16_384)
            while (end < limit && (quote != null || html[end] != '>')) {
                val c = html[end++]
                if (quote == null && (c == '"' || c == '\'')) quote = c else if (c == quote) quote = null
            }
            if (end >= limit) return@repeat
            at = end
            val names = mutableListOf<String>()
            var content: String? = null
            attribute.findAll(html.substring(start, end)).forEach { match ->
                val value = match.groupValues.drop(2).firstOrNull(String::isNotEmpty).orEmpty()
                when (match.groupValues[1].lowercase(Locale.ROOT)) {
                    "property", "name" -> names += value.lowercase(Locale.ROOT)
                    "content" -> if (content == null) content = value
                }
            }
            content?.takeIf(String::isNotBlank)?.let { value -> names.forEach { found.putIfAbsent(it, value) } }
        }
        return found
    }

    private fun entities(text: String) = entity.replace(text) { match ->
        val (hex, decimal, name) = match.destructured
        if (name.isNotEmpty()) named.getValue(name) else {
            val code = if (hex.isNotEmpty()) hex.toLong(16) else decimal.toLong()
            if (code in 1..0x10ffff && code !in 0xd800..0xdfff) String(Character.toChars(code.toInt())) else "\uFFFD"
        }
    }

    private fun hides(c: Int) = c <= 0x1f || c in 0x7f..0x9f || c in 0x202a..0x202e || c in 0x2060..0x206f ||
        c in setOf(0xad, 0x34f, 0x61c, 0x115f, 0x1160, 0x17b4, 0x17b5, 0x180e, 0x200b, 0x200e, 0x200f, 0x2028, 0x2029, 0x2800, 0x3164, 0xfeff, 0xffa0)
    private fun selector(c: Int) = c in 0xfe00..0xfe0f || c in 0xe0100..0xe01ef
    private fun joiner(c: Int) = c == 0x200c || c == 0x200d

    /** Text as a network takes it: nothing hidden or reversed, one line unless [lines], at most 300 characters. */
    fun clean(text: String, lines: Boolean = false): String? {
        val all = text.replace("\r\n", "\n").codePoints().toArray()
        val kept = mutableListOf<Int>()
        var flagEnd = -1
        all.forEachIndexed { i, c ->
            // A region’s flag is a black flag, three to six tags and an end tag. Other tags hide text.
            if (c == 0x1f3f4) {
                var end = i + 1
                while (end < all.size && (all[end] in 0xe0030..0xe0039 || all[end] in 0xe0061..0xe007a)) end++
                if (end - i - 1 in 3..6 && all.getOrNull(end) == 0xe007f) flagEnd = end
            }
            val previous = kept.lastOrNull()
            when {
                i <= flagEnd -> kept += c
                c == 10 || c == 13 -> kept += if (lines) 10 else 32
                c == 9 -> kept += 32
                hides(c) || c in 0xe0000..0xe007f -> Unit
                selector(c) && (previous == null || selector(previous) || joiner(previous)) -> Unit
                joiner(c) && previous != null && joiner(previous) -> Unit
                else -> kept += c
            }
        }
        var result = String(kept.toIntArray(), 0, kept.size)
        result = if (!lines) result.replace(Regex("\\s+"), " ") else
            result.replace(Regex("[^\\S\\n]+"), " ").replace(Regex(" ?\\n ?"), "\n").replace(Regex("\\n{3,}"), "\n\n")
        result = result.trim()
        while (result.isNotEmpty() && selector(result.codePointAt(0))) result = result.substring(Character.charCount(result.codePointAt(0)))
        result = Regex("\\X").findAll(result).take(MOST).joinToString("") { it.value }
        if (result.length > MOST * 4) result = result.take(MOST * 4).dropLastWhile(Char::isHighSurrogate)
        return result.trim().ifEmpty { null }
    }
}

/** HTTPS to a named public host, so typing a link can’t make this phone call something at home. */
internal fun publicPage(url: URL): Boolean {
    val host = url.host.lowercase(Locale.ROOT)
    return url.protocol == "https" && url.userInfo == null && '.' in host && ':' !in host && host.any(Char::isLetter) &&
        listOf(".local", ".localhost", ".internal", ".lan", ".home", ".onion").none(host::endsWith)
}

private fun publicAddress(address: InetAddress): Boolean {
    val bytes = address.address.map { it.toInt() and 255 }
    return !address.isAnyLocalAddress && !address.isLoopbackAddress && !address.isLinkLocalAddress &&
        !address.isSiteLocalAddress && !address.isMulticastAddress &&
        !(address is Inet6Address && bytes[0] and 0xfe == 0xfc) && !(bytes.size == 4 && bytes[0] == 100 && bytes[1] in 64..127)
}

/** Reads pages for previews, with no session, cookies or cache. Every redirect passes the same check as the link. */
class PageReader internal constructor(private val allowed: (URL) -> Boolean) {
    constructor() : this({ publicPage(it) && InetAddress.getAllByName(it.host).all(::publicAddress) })

    /** Null when the page can’t be read. */
    fun read(url: String, wanted: () -> Boolean = { true }): LinkCard? = attempt {
        val (end, bytes) = fetch(url, "text/html,application/xhtml+xml", 512 * 1024, truncate = true, wanted)
        val text = (0..minOf(3, bytes.size)).firstNotNullOfOrNull { cut ->
            runCatching { bytes.decodeToString(0, bytes.size - cut, throwOnInvalidSequence = true) }.getOrNull()
        } ?: bytes.toString(Charsets.ISO_8859_1)
        // A picture is relative to where the page ended up. The card keeps the link as it was posted.
        PageText.parse(text, end).copy(url = url)
    }

    fun picture(url: String, wanted: () -> Boolean = { true }): ByteArray? =
        attempt { fetch(url, "image/*", 10_000_000, truncate = false, wanted).second }

    private fun <T> attempt(block: () -> T): T? = try { block() } catch (_: IOException) { null } catch (_: RuntimeException) { null }

    private fun fetch(start: String, accept: String, max: Int, truncate: Boolean, wanted: () -> Boolean): Pair<String, ByteArray> {
        val deadline = System.nanoTime() + 15_000_000_000
        var url = URL(start)
        repeat(6) {
            if (!wanted()) throw IOException("No longer wanted")
            if (!allowed(url)) throw IOException("Not a public page")
            val connection = url.openConnection() as HttpURLConnection
            try {
                connection.instanceFollowRedirects = false
                connection.useCaches = false
                connection.connectTimeout = 8000
                connection.readTimeout = 8000
                // The same words as the iPhone app. Sites answer a messaging app’s reader with their tags.
                connection.setRequestProperty("User-Agent", "WhatsApp/2")
                connection.setRequestProperty("Accept", accept)
                val status = connection.responseCode
                if (status in setOf(301, 302, 303, 307, 308)) {
                    url = URL(url, connection.getHeaderField("Location") ?: throw IOException("No redirect"))
                    return@repeat
                }
                if (status !in 200..299) throw IOException("HTTP $status")
                val out = ByteArrayOutputStream()
                val buffer = ByteArray(16384)
                connection.inputStream.use { input ->
                    while (out.size() < max || !truncate) {
                        if (System.nanoTime() > deadline) throw IOException("Too slow")
                        if (!wanted()) throw IOException("No longer wanted")
                        val count = input.read(buffer)
                        if (count < 0) break
                        if (!truncate && count > max - out.size()) throw IOException("Too large")
                        out.write(buffer, 0, minOf(count, max - out.size()))
                    }
                }
                return url.toString() to out.toByteArray()
            } finally { connection.disconnect() }
        }
        throw IOException("Too many redirects")
    }
}
