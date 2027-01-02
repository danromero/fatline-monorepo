package tech.fatline.core

import java.util.Locale
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** What a member with no photo shows, the same in every app (docs/NETWORK.md, Pictures): a gradient made from their username. */
class GeneratedPicture(username: String) {
    private val input = username.lowercase(Locale.ROOT)
    /** FNV-1a, 32-bit, over the UTF-8 bytes. */
    private val hash = input.encodeToByteArray().fold(2_166_136_261L) { hash, byte ->
        (hash xor (byte.toLong() and 255)) * 16_777_619 and 0xFFFFFFFFL
    }
    private val hue = (hash % 360).toInt()
    /** 0xRRGGBB, from the top left to the bottom right. */
    val start = color(hue, 0.62, 0.54)
    val end = color((hue + 30 + ((hash shr 9) % 60).toInt()) % 360, 0.58, 0.36)
    val letter = if (input.isEmpty()) "" else String(Character.toChars(input.codePointAt(0))).uppercase(Locale.ROOT)

    private fun color(hue: Int, saturation: Double, lightness: Double): Int {
        val a = saturation * min(lightness, 1 - lightness)
        fun channel(n: Int): Int {
            val k = (n + hue / 30.0) % 12
            return ((lightness - a * max(-1.0, min(min(k - 3, 9 - k), 1.0))) * 255).roundToInt()
        }
        return (channel(0) shl 16) or (channel(8) shl 8) or channel(4)
    }
}
