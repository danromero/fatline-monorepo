package tech.fatline.core

import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream

fun now() = System.currentTimeMillis() / 1000

/** Persist only through the Android Keystore envelope. A session can always be remade from these keys. */
class Account private constructor(
    val network: Network, private val seeds: ByteArray, val fid: Long,
) {
    internal val device = Signing(seeds.copyOfRange(0, 32), seeds.copyOfRange(32, 64))
    internal val signer = Signing(seeds.copyOfRange(64, 96), seeds.copyOfRange(96, 128))
    fun encode(): ByteArray = ByteArrayOutputStream().apply {
        DataOutputStream(this).use {
            it.writeInt(1)
            it.writeUTF(network.host)
            it.writeLong(fid)
            it.write(seeds)
        }
    }.toByteArray()

    internal fun admitted(response: JSONObject): Account {
        require(response.getBoolean("pq"))
        val id = response.getLong("fid")
        require(id > 0)
        return Account(network, seeds, id)
    }

    companion object {
        internal fun fresh(network: Network) = Account(network, randomBytes(128), 0)
        fun restore(bytes: ByteArray): Account = DataInputStream(ByteArrayInputStream(bytes)).use {
            require(it.readInt() == 1)
            val network = Network.parse(it.readUTF())
            val fid = it.readLong()
            require(fid > 0)
            val seeds = ByteArray(128).also(it::readFully)
            require(it.read() == -1)
            Account(network, seeds, fid)
        }
    }
}

/** One short-lived attempt, owned by the foreground Activity's ViewModel. */
class Access(val destination: Destination) {
    val network = destination.network
    private val http = Transport(network)
    private val account = Account.fresh(network)
    private val device = account.device
    private var started = 0L
    private var username: String? = null
    private var pending: String? = null
    val challenge get() = requireNotNull(pending).also { require(now() - started in 0..300) }

    fun inspect(): String {
        val info = http.request("/")
        require(info.getString("fatline") == "network" && info.getInt("version") == 1)
        require(info.getBoolean("accounts") && info.getBoolean("passkeys") && !info.optBoolean("oldPasskeysOff"))
        return destination.invite?.let { http.request("/invites/$it").getString("name") }
            ?: info.string("name") ?: network.host
    }

    private fun send(path: String, body: JSONObject) =
        http.request(path, "POST", body.toString().encodeToByteArray())

    fun options(requestedName: String? = null): String {
        pending = null
        val name = requestedName?.let { requireNotNull(usernameOrNull(it)) }
        username = name
        val options = if (name != null) {
            val result = send("/accounts/options", json("invite" to requireNotNull(destination.invite), "username" to name))
            require(result.getJSONObject("rp").getString("id") == network.rpId)
            require(result.getJSONObject("user").getString("name") == name)
            val selection = result.getJSONObject("authenticatorSelection")
            require(selection.getString("userVerification") == "required" && selection.getString("residentKey") == "required")
            require(result.getString("attestation") == "none")
            val params = result.rows("pubKeyCredParams").single()
            require(params.getString("type") == "public-key" && params.getInt("alg") == -7)
            result
        } else {
            val result = send("/passkeys/signin/options", json("deviceKey" to device.key))
            require(result.getString("rpId") == network.rpId && result.getString("userVerification") == "required")
            result
        }
        pending = options.getString("challenge").also { it.urlBytes(512) }
        started = now()
        return options.toString()
    }

    fun browserUrl() = "${network.origin}/app-signin#challenge=$challenge"

    fun finishBrowser(raw: String): Account {
        require(username == null)
        val request = challenge
        val result = browserAnswer(raw, network, request)
        pending = null
        return admit(result, request, "/passkeys/signin")
    }

    fun finishCredential(value: String, expectedOrigin: String): Account {
        val request = challenge
        val result = JSONObject(value)
        val response = result.getJSONObject("response")
        val name = username
        val data = response.getString("clientDataJSON")
        verifyClientData(data, request, expectedOrigin, name != null)
        pending = null
        if (name == null) return admit(
            json(
                "id" to result.getString("id"), "clientDataJSON" to data,
                "authenticatorData" to response.getString("authenticatorData"), "signature" to response.getString("signature"),
            ), request, "/passkeys/signin",
        )
        val issued = now()
        val start = "Fatline account\nnetwork: ${network.host}\nusername: $name\nkey: ${device.key}"
        val end = "\nissued: $issued"
        val body = json(
            "invite" to destination.invite, "username" to name, "issued" to issued,
            "deviceKey" to device.key, "signature" to device.sign(start + end),
            "devicePqKey" to device.pqKey, "devicePqSignature" to device.signPQ("$start\npq: ${device.pqHash}$end"),
            "passkey" to json("clientDataJSON" to data, "attestationObject" to response.getString("attestationObject")),
        )
        return account.admitted(send("/accounts", body))
    }

    fun recover(): Account {
        val code = requireNotNull(destination.recovery)
        return admit(json("code" to code), code, "/welcome-back")
    }

    private fun admit(body: JSONObject, request: String, path: String): Account {
        val start = "Fatline device\nnetwork: ${network.host}\nkey: ${device.key}"
        val end = "\nrequest: $request"
        body.put("deviceKey", device.key).put("deviceSignature", device.sign(start + end))
        body.put("devicePqKey", device.pqKey).put("devicePqSignature", device.signPQ("$start\npq: ${device.pqHash}$end"))
        return account.admitted(send(path, body))
    }
}

/** A previously authenticated key can no longer open the network. Never replay writes. */
class SessionUnavailable : java.io.IOException("Session unavailable")

internal class Session(private val account: Account) {
    private val http = Transport(account.network)
    private val host = account.network.host
    private val fid = account.fid
    private val key = account.signer
    private var token: String? = null
    private var expires = 0L

    fun join() {
        val issued = now()
        val device = account.device
        val approval = json(
            "issued" to issued, "signature" to device.sign(approval(host, fid, key.key, issued)),
            "pq" to key.pqHash,
            "pqSignature" to device.signPQ(approval(host, fid, key.key, issued, key.pqHash)),
        )
        val result = post("/join", json(
            "fid" to fid, "deviceKey" to device.key, "devicePqKey" to device.pqKey,
            "networkKey" to key.key, "networkApproval" to approval, "name" to "Android",
        ))
        require(result.getString("status") == "approved" && result.getBoolean("pq"))
    }

    private fun post(path: String, body: JSONObject) =
        http.request(path, "POST", body.toString().encodeToByteArray())

    private fun start() {
        val issued = now()
        val nonce = randomBytes(16).hex()
        val text = "Fatline session\nnetwork: $host\nfid: $fid\nissued: $issued\nnonce: $nonce"
        val result = try {
            post("/session", json(
                "fid" to fid, "networkKey" to key.key, "issued" to issued, "nonce" to nonce,
                "signature" to key.sign(text), "pqKey" to key.pqKey, "pqSignature" to key.signPQ(text),
            ))
        } catch (e: Refused) {
            if (e.status == 401 || e.status == 403) throw SessionUnavailable()
            throw e
        }
        require(result.getBoolean("pq"))
        expires = result.getLong("expires")
        token = result.getString("token").also { require(it.matches(Regex("[!-~]{1,2048}"))) }
    }

    /** Requests made together share one session. */
    private fun bearer(): String = synchronized(this) {
        if (token == null || expires <= now() + 30) start()
        requireNotNull(token)
    }

    fun request(
        path: String, method: String = "GET", body: ByteArray? = null, type: String = "application/json",
    ): JSONObject {
        val bearer = bearer()
        return try {
            http.request(path, method, body, type, bearer)
        } catch (e: Refused) {
            if (e.status != 401) throw e
            synchronized(this) { if (token == bearer) token = null }
            if (method != "GET" || e.code == "moved") throw SessionUnavailable()
            try {
                http.request(path, method, body, type, bearer())
            } catch (retry: Refused) {
                if (retry.status == 401) throw SessionUnavailable()
                throw retry
            }
        }
    }
}
