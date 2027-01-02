package tech.fatline.core

import org.bouncycastle.crypto.digests.Blake3Digest
import org.bouncycastle.crypto.params.Ed25519PrivateKeyParameters
import org.bouncycastle.crypto.params.Ed25519PublicKeyParameters
import org.bouncycastle.crypto.params.MLDSAParameters
import org.bouncycastle.crypto.params.MLDSAPrivateKeyParameters
import org.bouncycastle.crypto.params.ParametersWithRandom
import org.bouncycastle.crypto.signers.Ed25519Signer
import org.bouncycastle.crypto.signers.MLDSASigner
import java.security.MessageDigest
import java.security.SecureRandom

internal val random = SecureRandom()
internal fun randomBytes(n: Int) = ByteArray(n).also(random::nextBytes)
private const val HEX = "0123456789abcdef"
internal fun ByteArray.hex() = buildString {
    append("0x")
    for (b in this@hex) {
        append(HEX[(b.toInt() and 255) ushr 4])
        append(HEX[b.toInt() and 15])
    }
}
internal fun String.unhex(n: Int): ByteArray {
    require(length == 2 * n + 2 && startsWith("0x"))
    return ByteArray(n) {
        val a = HEX.indexOf(this[it * 2 + 2])
        val b = HEX.indexOf(this[it * 2 + 3])
        require(a >= 0 && b >= 0)
        (16 * a + b).toByte()
    }
}

internal fun digest(bytes: ByteArray): ByteArray {
    val hash = Blake3Digest()
    hash.update(bytes, 0, bytes.size)
    return ByteArray(20).also { hash.doFinal(it, 0, it.size) }
}

internal fun checkEd(key: ByteArray, data: ByteArray, signature: ByteArray) {
    require(key.size == 32 && signature.size == 64)
    val verifier = Ed25519Signer()
    verifier.init(false, Ed25519PublicKeyParameters(key, 0))
    verifier.update(data, 0, data.size)
    require(verifier.verifySignature(signature))
}

/** Fatline uses two independent pairs for each host. Never register a global crypto provider. */
internal class Signing(seed: ByteArray, pqSeed: ByteArray) {
    private val ed = Ed25519PrivateKeyParameters(seed, 0)
    private val pq = MLDSAPrivateKeyParameters(MLDSAParameters.ml_dsa_65, pqSeed)
    val public = ed.generatePublicKey().encoded
    val key = public.hex()
    val pqKey = pq.publicKey.hex()
    val pqHash = MessageDigest.getInstance("SHA-256").digest(pq.publicKey).hex()

    fun sign(data: ByteArray): ByteArray = Ed25519Signer().run {
        init(true, ed)
        update(data, 0, data.size)
        generateSignature()
    }
    fun sign(text: String) = sign(text.encodeToByteArray()).hex()
    fun signPQ(text: String): String = MLDSASigner().run {
        val data = text.encodeToByteArray()
        init(true, ParametersWithRandom(pq, random))
        update(data, 0, data.size)
        generateSignature().hex()
    }
}

internal fun approval(host: String, fid: Long, key: String, issued: Long, pq: String? = null) =
    "Fatline network key\nnetwork: $host\nfid: $fid\nkey: $key" +
        (pq?.let { "\npq: $it" } ?: "") + "\nissued: $issued"
