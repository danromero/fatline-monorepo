package tech.fatline.core

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import java.net.URL
import kotlin.test.*

/** The only server is on loopback, and only this test may reach it. */
class PreviewsTest {
    private fun parse(html: String, url: String = "https://example.com/a/b") = PageText.parse(html, url)

    @Test fun pagesNameThemselves() {
        val card = parse("""<title>Plain</title><meta property="og:title" content="Tom &amp; Jerry"><META NAME='Description' CONTENT='a "cat" > b'><meta property=og:image content=../p.png>""")
        assertEquals(LinkCard("https://example.com/a/b", "Tom & Jerry", "a \"cat\" > b", "https://example.com/p.png"), card)
        assertEquals("Only a title", parse("<title> Only a title </title>").title)
        assertEquals("Second", parse("""<meta property="og:title" content=""><meta name="twitter:title" content="Second">""").title)
        assertFalse(parse("<p>nothing</p>").hasPreview)
        for (image in listOf("http://example.com/p.png", "https://localhost/p", "https://printer.local/p", "https://192.168.1.2/p", "file:///etc/x", "https://a:b@example.com/p")) {
            assertNull(parse("""<meta property="og:image" content="$image">""").image, image)
        }
    }

    @Test fun textLosesWhatHidesOrReverses() {
        assertEquals("abc d", PageText.clean("a\u202Eb\u200Bc\n\td"))
        assertEquals("a\nb cd", PageText.clean(" a \r\nb\t c\u2028d \n", lines = true))
        assertNull(PageText.clean("\n\n \u200B", lines = true))
        val flag = String(Character.toChars(0x1f3f4)) + listOf(0xe0067, 0xe0062, 0xe0073, 0xe0063, 0xe0074, 0xe007f).joinToString("") { String(Character.toChars(it)) }
        assertEquals(flag, PageText.clean(flag))
        assertEquals("x", PageText.clean("x" + flag.drop(2)))
        assertEquals(300, characters(requireNotNull(PageText.clean("é".repeat(400)))))
    }

    @Test fun postsOnXReadAsPosts() {
        val card = parse("""<meta property="og:title" content="Ada Lovelace (@ada) on X"><meta property="og:description" content="One


            |Two">""".trimMargin(), "https://x.com/ada/status/1")
        assertEquals(XPost("Ada Lovelace", "ada"), XPost.of(card))
        assertTrue(requireNotNull(card.description).contains("\n\n"))
        assertNull(XPost.of(card.copy(url = "https://x.com.evil.example/ada/status/1")))
    }

    @Test fun aPageMadeToBeSlowIsReadQuickly() {
        val tag = """<meta property="og:title" content="Here">"""
        val started = System.nanoTime()
        for (filler in listOf("<meta ", "<meta \"", "a", "<meta " + "a".repeat(16_000) + ">")) {
            assertEquals("Here", parse(tag + filler.repeat(512 * 1024 / filler.length)).title)
        }
        assertTrue(System.nanoTime() - started < 5_000_000_000)
    }

    @Test fun readsStayOnPublicPages() {
        for (url in listOf("http://example.com/", "https://localhost/", "https://router.lan/", "https://10.0.0.1/", "https://[::1]/", "https://u@example.com/", "https://nas.internal/")) {
            assertFalse(publicPage(URL(url)), url)
        }
        assertTrue(publicPage(URL("https://example.com/")))
        val asked = mutableListOf<String>()
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        fun HttpExchange.answer(status: Int, body: ByteArray) { sendResponseHeaders(status, body.size.toLong()); responseBody.use { it.write(body) } }
        server.createContext("/") { call ->
            asked += call.requestURI.path
            assertNull(call.requestHeaders.getFirst("Authorization"))
            assertNull(call.requestHeaders.getFirst("Cookie"))
            call.responseHeaders.add("Set-Cookie", "seen=1")
            when (call.requestURI.path) {
                "/page" -> call.answer(200, ("<title>Lunch</title>" + " ".repeat(600 * 1024)).encodeToByteArray())
                "/moved" -> { call.responseHeaders.add("Location", "/page"); call.answer(302, ByteArray(0)) }
                "/private" -> { call.responseHeaders.add("Location", "/blocked"); call.answer(302, ByteArray(0)) }
                "/loop" -> { call.responseHeaders.add("Location", "/loop"); call.answer(302, ByteArray(0)) }
                "/huge" -> runCatching { call.answer(200, ByteArray(10_000_001)) }
                else -> call.answer(404, ByteArray(0))
            }
        }
        server.start()
        try {
            val base = "http://127.0.0.1:${server.address.port}"
            val reader = PageReader { it.path != "/blocked" }
            assertEquals(LinkCard("$base/moved", "Lunch"), reader.read("$base/moved"))
            assertNull(reader.read("$base/private"))
            assertFalse("/blocked" in asked, "a redirect is checked before it is asked for")
            assertNull(reader.read("$base/loop"))
            assertNull(reader.read("$base/missing"))
            assertNull(reader.picture("$base/huge"))
            assertNull(reader.read("$base/page") { false })
            asked.clear()
            assertNull(PageReader().read("$base/page"))
            assertTrue(asked.isEmpty(), "the app’s own reader never asks a private address")
        } finally { server.stop(0) }
    }
}
