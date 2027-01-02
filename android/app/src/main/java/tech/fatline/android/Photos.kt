package tech.fatline.android

import android.content.ContentResolver
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.net.Uri
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import tech.fatline.core.Client

internal object Photos {
    private val permits = Semaphore(3)

    private fun decode(source: ImageDecoder.Source, target: Int): Bitmap =
        ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
            val size = info.size
            val longest = maxOf(size.width, size.height)
            require(longest in 1..16384 && size.width.toLong() * size.height <= 120_000_000)
            if (longest > target) decoder.setTargetSize(
                maxOf(1, size.width * target / longest), maxOf(1, size.height * target / longest),
            )
            decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
        }

    // The framework applies orientation. Re-encoding drops GPS, labels, filenames and other EXIF.
    fun preview(resolver: ContentResolver, uri: Uri): Bitmap {
        require(uri.scheme == ContentResolver.SCHEME_CONTENT)
        return decode(ImageDecoder.createSource(resolver, uri), 240)
    }

    fun jpeg(resolver: ContentResolver, uri: Uri): ByteArray {
        require(uri.scheme == ContentResolver.SCHEME_CONTENT)
        return jpeg(decode(ImageDecoder.createSource(resolver, uri), 2048))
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

    /** A page’s picture for its card, decoded and encoded again so only its pixels are posted. */
    fun jpeg(bytes: ByteArray): ByteArray = jpeg(decode(bytes, 1200))

    suspend fun fetch(client: Client, url: String, target: Int) = permits.withPermit {
        decode(ImageDecoder.createSource(ByteBuffer.wrap(client.image(url))), target)
    }
}
