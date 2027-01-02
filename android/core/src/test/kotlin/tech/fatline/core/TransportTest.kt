package tech.fatline.core

import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class TransportTest {
    @Test fun leavingAScreenEndsItsRequests() = ServerSocket(0, 5, InetAddress.getLoopbackAddress()).use { silent ->
        val http = Transport(Network.fixture(silent.localPort))
        val calls = Calls()
        val ended = CountDownLatch(2)
        // Two at once, to a network that takes the request and never answers.
        val reader = thread {
            runCatching {
                calls.run { together(List(2) { { try { http.request("/feed") } finally { ended.countDown() } } }) }
            }
        }
        val taken = List(2) { silent.accept() }
        taken.forEach { it.getInputStream().read() }
        Thread.sleep(200)
        calls.stop()
        assertTrue(ended.await(5, TimeUnit.SECONDS), "still waiting for a network nobody is listening to")
        reader.join(5000)
        taken.forEach { it.close() }
        assertFailsWith<IOException> { calls.run { http.request("/feed") } }
        Unit
    }

    @Test fun whatIsAskedTogetherAnswersInOrder() {
        val most = AtomicInteger()
        val now = AtomicInteger()
        val answers = together((1..12).map { n -> {
            most.accumulateAndGet(now.incrementAndGet(), ::maxOf)
            Thread.sleep((13L - n) * 3)
            now.decrementAndGet()
            n
        } })
        assertEquals((1..12).toList(), answers)
        assertTrue(most.get() in 2..4)
        assertEquals(403, assertFailsWith<Refused> { together(listOf({ 1 }, { throw Refused(403, null) })) }.status)
    }
}
