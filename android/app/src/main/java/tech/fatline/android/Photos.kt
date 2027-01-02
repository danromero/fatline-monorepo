package tech.fatline.android

import android.content.ContentResolver
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.net.Uri
import android.util.LruCache
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.isActive
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import tech.fatline.core.Client

internal object Photos {
    private val permits = Semaphore(3)

    private fun decode(source: ImageDecoder.Source, target: Int, memory: Int = ImageDecoder.ALLOCATOR_SOFTWARE): Bitmap =
        ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
            val size = info.size
            val longest = maxOf(size.width, size.height)
            require(longest in 1..16384 && size.width.toLong() * size.height <= 120_000_000)
            if (longest > target) decoder.setTargetSize(
                maxOf(1, size.width * target / longest), maxOf(1, size.height * target / longest),
            )
            decoder.allocator = memory
        }

    // The framework applies orientation. Re-encoding drops GPS, labels, filenames and other EXIF.
    fun jpeg(resolver: ContentResolver, uri: Uri): ByteArray {
        require(uri.scheme == ContentResolver.SCHEME_CONTENT)
        return jpeg(decode(ImageDecoder.createSource(resolver, uri), 2048)).also { require(it.size <= 10_000_000) }
    }

    private fun jpeg(bitmap: Bitmap): ByteArray {
        return try {
            ByteArrayOutputStream().use {
                check(bitmap.compress(Bitmap.CompressFormat.JPEG, 88, it))
                it.toByteArray()
            }
        } finally { bitmap.recycle() }
    }

    fun decode(bytes: ByteArray, target: Int) = decode(ImageDecoder.createSource(ByteBuffer.wrap(bytes)), target)

    /** Ready to draw. The pixels go to the graphics memory here, not in the middle of a scroll. */
    fun drawable(bytes: ByteArray, target: Int) =
        decode(ImageDecoder.createSource(ByteBuffer.wrap(bytes)), target, ImageDecoder.ALLOCATOR_DEFAULT)

    /** A page’s picture for its card, decoded and encoded again so only its pixels are posted. */
    fun jpeg(bytes: ByteArray): ByteArray = jpeg(decode(bytes, 1200))

    /** One photo filling the screen, in graphics memory. */
    suspend fun view(client: Client, url: String): Bitmap = kotlinx.coroutines.withContext(Dispatchers.IO) {
        permits.withPermit { drawable(client.image(url), 2048) }
    }

    suspend fun fetch(client: Client, url: String, target: Int) = permits.withPermit {
        decode(ImageDecoder.createSource(ByteBuffer.wrap(client.image(url))), target)
    }
}

/**
 * One session’s pictures, decoded and in memory only. A switch, sign-out or refused session closes it and
 * nothing is written to the phone, so no account can draw what another one loaded.
 */
internal class Pictures(
    val client: Client,
    limit: Int = (Runtime.getRuntime().maxMemory() / 4).coerceIn(32_000_000, 96_000_000).toInt(),
    private val fetch: (String) -> ByteArray = client::image,
    private val decode: (ByteArray, Int) -> Bitmap = Photos::drawable,
) {
    private class Load {
        lateinit var job: Deferred<Bitmap>
        var waiting = 0
        var started = false
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val permits = Semaphore(4)
    private val loads = mutableMapOf<String, Load>()
    private val memory = object : LruCache<String, Bitmap>(limit) {
        override fun sizeOf(key: String, value: Bitmap) = value.allocationByteCount
    }

    // A picture’s link is signed again every hour. What it names never changes.
    private fun key(url: String, pixels: Int) = "$pixels ${url.substringBefore('?')}"

    fun held(url: String, pixels: Int): Bitmap? = memory.get(key(url, pixels))

    /**
     * Everyone asking for the same picture shares one download. One nobody waits for any more leaves the queue,
     * but once it has begun it finishes and is kept, since the row it was for is likely to come back.
     */
    suspend fun load(url: String, pixels: Int): Bitmap {
        val key = key(url, pixels)
        memory.get(key)?.let { return it }
        val load = synchronized(loads) {
            loads.getOrPut(key) { Load().also { it.job = begin(it, key, url, pixels) } }.also { it.waiting++ }
        }
        try { return load.job.await() } finally {
            synchronized(loads) {
                if (--load.waiting == 0 && !load.started) {
                    loads.remove(key, load)
                    load.job.cancel()
                }
            }
        }
    }

    private fun begin(load: Load, key: String, url: String, pixels: Int) = scope.async {
        permits.withPermit {
            synchronized(loads) { load.started = true }
            try {
                memory.get(key) ?: decode(fetch(url), pixels).also { if (scope.isActive) memory.put(key, it) }
            } finally { synchronized(loads) { loads.remove(key, load) } }
        }
    }

    fun clear() = memory.evictAll()

    fun close() {
        scope.cancel()
        clear()
    }
}
