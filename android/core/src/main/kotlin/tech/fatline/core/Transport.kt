package tech.fatline.core

import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Callable
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors

class Refused(val status: Int, val code: String?) : IOException("Fatline HTTP $status")
internal fun json(vararg fields: Pair<String, Any?>) = JSONObject().apply {
    fields.forEach { (key, value) -> put(key, value) }
}
internal fun JSONObject.string(key: String) = if (isNull(key)) null else getString(key)
internal fun JSONObject.rows(key: String) = optJSONArray(key)?.let { array ->
    List(array.length()) { array.getJSONObject(it) }
}.orEmpty()

/** The requests made for one screen, so leaving it can end them instead of waiting for a slow network. */
class Calls {
    private val open = mutableSetOf<HttpURLConnection>()
    private var stopped = false

    fun <T> run(block: () -> T): T {
        val before = current.get()
        current.set(this)
        try { return block() } finally { current.set(before) }
    }

    internal fun begin(connection: HttpURLConnection) = synchronized(this) {
        if (stopped) throw IOException("Stopped")
        open += connection
    }

    internal fun end(connection: HttpURLConnection) = synchronized(this) { open -= connection }

    fun stop() = synchronized(this) {
        stopped = true
        open.toList()
    }.forEach(HttpURLConnection::disconnect)

    internal companion object { val current = ThreadLocal<Calls?>() }
}

/** Does everything at once, a few at a time, and answers in order. The first that failed fails it all, once the rest are done. */
internal fun <T> together(work: List<() -> T>): List<T> {
    if (work.size < 2) return work.map { it() }
    val calls = Calls.current.get()
    val pool = Executors.newFixedThreadPool(minOf(work.size, 4))
    try {
        return pool.invokeAll(work.map { Callable { calls?.run(it) ?: it() } }).map {
            try { it.get() } catch (e: ExecutionException) { throw e.cause ?: e }
        }
    } finally { pool.shutdown() }
}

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
        val calls = Calls.current.get()
        try {
            calls?.begin(connection)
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
            calls?.end(connection)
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
