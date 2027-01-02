package tech.fatline.core

import org.json.JSONObject
import java.net.URI
import java.net.URLDecoder
import java.util.Base64

private val label = Regex("[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")
private val code = Regex("[A-Za-z0-9._~-]{1,128}")
internal val mediaId = Regex("[A-Za-z0-9_-]{22}")
private val mediaPath = Regex("/media/([A-Za-z0-9_-]{22})/(display|thumb|poster|original)")
private val mediaQuery = Regex("e=[0-9]{1,12}&s=[A-Za-z0-9_-]{16,128}")

/** Only explicitly confirmed networks become API origins. No userinfo, path tricks or IP literals. */
class Network private constructor(val host: String, val origin: String) {
    val rpId = host.substringBefore(':')
    fun image(id: String) = "https://$host/m/$id".also { require(mediaId.matches(id)) }

    fun checkedAdminUrl(url: String): String {
        require(origin.startsWith("https://"))
        val prefix = "$origin/admin/login?token="
        require(url.startsWith(prefix) && url.substring(prefix.length).matches(Regex("[A-Za-z0-9_-]{43}")))
        return url
    }

    fun media(url: String, id: String? = null): String {
        val uri = URI(url)
        require(url.startsWith("$origin/") && uri.rawAuthority == host && uri.rawFragment == null)
        val match = requireNotNull(mediaPath.matchEntire(uri.rawPath))
        require(id == null || match.groupValues[1] == id)
        require(mediaQuery.matches(uri.rawQuery.orEmpty()))
        return url
    }

    companion object {
        fun parse(input: String): Network {
            require(input.length <= 265 && input.all { it.code in 33..126 })
            val raw = input.lowercase().removePrefix("https://").removeSuffix("/")
            val host = raw.substringBefore(':')
            val labels = host.split('.')
            require(host.length <= 253 && labels.size >= 2 && labels.all(label::matches))
            require(labels.last().matches(Regex("[a-z]{2,63}")) &&
                labels.last() !in setOf("localhost", "local", "internal", "onion", "lan", "home"))
            val port = if (':' in raw) raw.substringAfter(':').let {
                val number = it.toInt()
                require(number in 1..65535 && it == number.toString())
                if (number == 443) "" else ":$it"
            } else ""
            return Network(host + port, "https://$host$port")
        }

        // No app entry point accepts loopback. Only used by the JVM integration fixture.
        internal fun fixture(port: Int): Network {
            require(port in 1..65535)
            return Network("localhost:$port", "http://localhost:$port")
        }
    }
}

class Destination(val network: Network, val invite: String? = null, val recovery: String? = null) {
    init {
        require(invite == null || (invite.matches(code) && invite != "." && invite != ".."))
        require(recovery == null || (invite == null && recovery.matches(Regex("[A-Za-z0-9_-]{43}"))))
    }

    companion object {
        fun parse(value: String): Destination {
            val raw = value.trim()
            require(raw.length in 1..768)
            return when {
                raw.startsWith("fatline://join?") -> {
                    val q = query(raw, "join", setOf("network", "invite"))
                    Destination(Network.parse(q.getValue("network")), q.getValue("invite"))
                }
                raw.startsWith("https://", true) -> {
                    val uri = URI(raw)
                    require(uri.rawQuery == null && uri.rawUserInfo == null)
                    val network = Network.parse(requireNotNull(uri.rawAuthority))
                    if (uri.rawPath == "/b") return Destination(network, recovery = requireNotNull(uri.rawFragment))
                    require(uri.rawFragment == null)
                    when (val path = uri.rawPath) {
                        "", "/" -> Destination(network)
                        else -> {
                            require(path.startsWith("/i/"))
                            Destination(network, path.removePrefix("/i/"))
                        }
                    }
                }
                "@" in raw -> Destination(Network.parse(raw.substringAfter('@')), raw.substringBefore('@'))
                else -> Destination(Network.parse(raw))
            }
        }
    }
}

private fun query(raw: String, action: String, keys: Set<String>): Map<String, String> {
    require(raw.length < 20000)
    val uri = URI(raw)
    require(uri.scheme == "fatline" && uri.rawAuthority == action && uri.rawPath == "" && uri.rawFragment == null)
    val parts = requireNotNull(uri.rawQuery).split('&')
    require(parts.all { '=' in it })
    require(parts.size == keys.size)
    return parts.associate {
        it.substringBefore('=') to URLDecoder.decode(it.substringAfter('=', ""), "UTF-8")
    }.also { require(it.keys == keys) }
}

internal fun String.urlBytes(limit: Int): ByteArray {
    require(length <= limit * 2 && matches(Regex("[A-Za-z0-9_-]+")))
    return Base64.getUrlDecoder().decode(this).also { require(it.size in 1..limit) }
}

/** The invite completion link is only a navigation hint. It never authenticates a member. */
fun joinedNetwork(raw: String, pending: Network): Network {
    val fields = query(raw, "joined", setOf("network"))
    require(fields.getValue("network") == pending.host)
    return pending
}

fun usernameOrNull(value: String): String? {
    val name = value.trim().removePrefix("@").lowercase()
    return name.takeIf {
        it.matches(Regex("[a-z0-9][a-z0-9-]{0,18}[a-z0-9]|[a-z0-9]")) &&
            it !in setOf("admin", "everyone", "fatline", "feedback")
    }
}

internal fun verifyClientData(encoded: String, challenge: String, origin: String, create: Boolean) {
    val data = JSONObject(encoded.urlBytes(4096).decodeToString(throwOnInvalidSequence = true))
    require(data.get("challenge") == challenge && data.get("origin") == origin)
    require(data.get("type") == if (create) "webauthn.create" else "webauthn.get")
    require(!data.has("crossOrigin") || data.get("crossOrigin") == false)
}

fun browserAnswer(raw: String, network: Network, challenge: String): JSONObject {
    val q = query(raw, "signedin", setOf("network", "id", "clientDataJSON", "authenticatorData", "signature"))
    require(q.getValue("network") == network.host)
    q.getValue("id").urlBytes(1023)
    q.getValue("authenticatorData").urlBytes(1024)
    q.getValue("signature").urlBytes(256)
    verifyClientData(q.getValue("clientDataJSON"), challenge, network.origin, false)
    return JSONObject(q - "network")
}
