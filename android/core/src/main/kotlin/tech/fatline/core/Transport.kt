package tech.fatline.core

import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

class Refused(val status: Int, val code: String?) : IOException("Fatline HTTP $status")
internal fun json(vararg fields: Pair<String, Any?>) = JSONObject().apply {
    fields.forEach { (key, value) -> put(key, value) }
}
internal fun JSONObject.string(key: String) = if (isNull(key)) null else getString(key)
internal fun JSONObject.rows(key: String) = optJSONArray(key)?.let { array ->
    List(array.length()) { array.getJSONObject(it) }
}.orEmpty()

/** Paths come from the protocol implementation. Redirects never receive a session or request body. */
internal class Transport(val network: Network) {
    fun request(
        path: String,
        method: String = "GET",
        data: ByteArray? = null,
        type: String = "application/json",
        token: String? = null,
    ): JSONObject {
        require(path.startsWith('/') && path.substringBefore('?').split('/').none { it == "." || it == ".." } && !path.contains('#'))
        val response = transfer(network.origin + "/api/v1" + path, method, data, type, token, 12 * 1024 * 1024)
        return if (response.isEmpty()) JSONObject() else JSONObject(response.decodeToString())
    }

    fun image(url: String) = transfer(network.media(url), "GET", null, null, null, 10 * 1024 * 1024)

    private fun transfer(
        url: String, method: String, data: ByteArray?, type: String?, token: String?, max: Int,
    ): ByteArray {
        val connection = URL(url).openConnection() as HttpURLConnection
        try {
            with(connection) {
                instanceFollowRedirects = false
                useCaches = false
                connectTimeout = 12000
                readTimeout = 20000
                requestMethod = method
                setRequestProperty("Fatline-Features", "left-farcaster,pq,lobby-24h")
                if (token != null) setRequestProperty("Authorization", "Bearer $token")
                if (data != null) {
                    doOutput = true
                    setRequestProperty("Content-Type", type)
                    setFixedLengthStreamingMode(data.size)
                    outputStream.use { it.write(data) }
                }
                val status = responseCode
                if (status !in 200..299) {
                    val code = runCatching {
                        errorStream?.use { JSONObject(it.bounded(16384).decodeToString()).string("code") }
                    }.getOrNull()
                    throw Refused(status, code)
                }
                return inputStream.use { it.bounded(max) }
            }
        } finally {
            connection.disconnect()
        }
    }
}

private fun java.io.InputStream.bounded(max: Int): ByteArray {
    val result = ByteArrayOutputStream()
    val buffer = ByteArray(16384)
    while (true) {
        val count = read(buffer)
        if (count < 0) return result.toByteArray()
        if (count > max - result.size()) throw IOException("Response too large")
        result.write(buffer, 0, count)
    }
}
