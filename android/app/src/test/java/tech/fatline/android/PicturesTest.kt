package tech.fatline.android

import android.graphics.Bitmap
import androidx.test.ext.junit.runners.AndroidJUnit4
import java.io.ByteArrayOutputStream
import java.io.DataOutputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import tech.fatline.core.*

/** What one session keeps of its pictures. Nothing here makes a request. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [36])
class PicturesTest {
    private val client = Client(Account.restore(ByteArrayOutputStream().also { out ->
        DataOutputStream(out).use { it.writeInt(1); it.writeUTF("pine.example"); it.writeLong(1); it.write(ByteArray(128)) }
    }.toByteArray()))
    private val asked = java.util.Collections.synchronizedList(mutableListOf<String>())
    private fun url(id: Int, signed: Int = 1) = "https://pine.example/media/$id/display?e=$signed&s=$signed"
    private fun pictures(limit: Int = 1_000_000, fetch: (String) -> Unit = {}) = Pictures(
        client, limit, { asked += it; fetch(it); ByteArray(1) }, { _, side -> Bitmap.createBitmap(side, side, Bitmap.Config.ARGB_8888) },
    )

    @Test fun onePictureIsReadOnce() = runBlocking {
        val open = CountDownLatch(1)
        val pictures = pictures { open.await(5, TimeUnit.SECONDS) }
        val rows = List(8) { async(Dispatchers.IO) { pictures.load(url(1), 20) } }
        delay(100); open.countDown()
        assertEquals(1, rows.awaitAll().distinct().size)
        // The same picture under the next hour’s link.
        assertSame(pictures.held(url(1), 20), pictures.load(url(1, signed = 2), 20))
        assertEquals(1, asked.size)
    }

    @Test fun aRowScrolledPastLeavesTheQueueButNotItsDownload() = runBlocking {
        val open = CountDownLatch(1)
        val pictures = pictures { open.await(5, TimeUnit.SECONDS) }
        val rows = (1..6).map { async(Dispatchers.IO) { pictures.load(url(it), 20) } }
        while (asked.size < 4) delay(5)
        delay(50); rows.forEach { it.cancelAndJoin() }
        val back = async(Dispatchers.IO) { pictures.load(url(asked.size.let { asked.first().substringAfter("media/").substringBefore('/').toInt() }), 20) }
        delay(50); open.countDown(); back.await(); delay(100)
        assertEquals("four were under way and two never began", 4, asked.size)
    }

    @Test fun memoryIsBoundedAndAFailureCanBeTriedAgain() = runBlocking {
        var broken = true
        val pictures = pictures(limit = 20 * 20 * 4 * 3) { if (broken) throw java.io.IOException() }
        assertTrue(runCatching { pictures.load(url(1), 20) }.isFailure)
        broken = false
        (1..5).forEach { pictures.load(url(it), 20) }
        assertEquals(listOf(3, 4, 5), (1..5).filter { pictures.held(url(it), 20) != null })
    }

    @Test fun aClosedSessionKeepsNothing() = runBlocking {
        val open = CountDownLatch(1)
        val pictures = pictures { if ("/2/" in it) open.await(5, TimeUnit.SECONDS) }
        pictures.load(url(1), 20)
        val late = async(Dispatchers.IO) { runCatching { pictures.load(url(2), 20) } }
        while (asked.size < 2) delay(5)
        pictures.close(); open.countDown()
        assertTrue(late.await().isFailure); delay(100)
        assertTrue((1..2).all { pictures.held(url(it), 20) == null })
        assertTrue(runCatching { pictures.load(url(3), 20) }.isFailure)
        assertEquals(2, asked.size)
    }
}
