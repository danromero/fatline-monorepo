package tech.fatline.android

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import tech.fatline.core.Account

/** The OS chooses hardware-backed AES where available. Ed25519 and ML-DSA seeds are software keys. */
internal class Vault(context: Context, suffix: String = "") {
    private val file = AtomicFile(File(context.noBackupFilesDir, "account.v1$suffix"))
    private val alias = "fatline.account.v1$suffix"
    private fun store() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    private fun key() = store().getKey(alias, null) as SecretKey?
    private fun generate(): SecretKey {
        val spec = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256).build()
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(spec)
            generateKey()
        }
    }

    fun read(): Pair<Account, Boolean>? {
        if (!file.baseFile.exists()) return null
        val bytes = file.readFully()
        require(bytes.size in 160..1024)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, requireNotNull(key()), GCMParameterSpec(128, bytes, 0, 12))
        val plain = cipher.doFinal(bytes, 12, bytes.size - 12)
        return try {
            require(plain[0].toInt() in 0..1)
            val encoded = plain.copyOfRange(1, plain.size)
            try {
                Account.restore(encoded) to (plain[0] == 1.toByte())
            } finally {
                encoded.fill(0)
            }
        } finally {
            plain.fill(0)
        }
    }

    fun save(account: Account, joined: Boolean) {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key() ?: generate())
        require(cipher.iv.size == 12)
        val encoded = account.encode()
        val plain = try {
            byteArrayOf(if (joined) 1 else 0) + encoded
        } finally {
            encoded.fill(0)
        }
        val encrypted = try { cipher.doFinal(plain) } finally { plain.fill(0) }
        val out = file.startWrite()
        try {
            out.write(cipher.iv)
            out.write(encrypted)
            file.finishWrite(out)
        } catch (e: Exception) {
            file.failWrite(out)
            throw e
        }
    }

    private val bookmarks = AtomicFile(File(context.noBackupFilesDir, "saved.v1$suffix"))

    private fun bookmarkScope(client: tech.fatline.core.Client) =
        "saved.v1/${client.network.host}/${client.fid}".encodeToByteArray()

    fun savedPosts(client: tech.fatline.core.Client): List<String> {
        if (!bookmarks.baseFile.exists()) return emptyList()
        val bytes = bookmarks.readFully()
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, requireNotNull(key()), GCMParameterSpec(128, bytes, 0, 12))
        cipher.updateAAD(bookmarkScope(client))
        return cipher.doFinal(bytes, 12, bytes.size - 12).decodeToString().lines().filter(String::isNotEmpty)
    }

    fun savePosts(client: tech.fatline.core.Client, hashes: List<String>) {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, requireNotNull(key()))
        cipher.updateAAD(bookmarkScope(client))
        val bytes = cipher.iv + cipher.doFinal(hashes.joinToString("\n").encodeToByteArray())
        val out = bookmarks.startWrite()
        try {
            out.write(bytes)
            bookmarks.finishWrite(out)
        } catch (e: Exception) {
            bookmarks.failWrite(out)
            throw e
        }
    }

    // The directory uses a separate wrapping key and never stores session tokens or signing seeds.
    fun directory(): List<Membership>? {
        if (!file.baseFile.exists()) return null
        val bytes = file.readFully()
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, requireNotNull(key()), GCMParameterSpec(128, bytes, 0, 12))
        val json = org.json.JSONArray(cipher.doFinal(bytes, 12, bytes.size - 12).decodeToString())
        return List(json.length()) {
            val row = json.getJSONObject(it)
            Membership(row.getString("slot"), row.getString("host"), row.getLong("fid"), row.getString("name"))
        }.also { list ->
            require(list.distinctBy { it.host }.size == list.size && list.distinctBy { it.slot }.size == list.size)
        }
    }

    fun writeDirectory(list: List<Membership>) {
        val json = org.json.JSONArray()
        list.forEach {
            json.put(org.json.JSONObject().put("slot", it.slot).put("host", it.host)
                .put("fid", it.fid).put("name", it.name))
        }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key() ?: generate())
        val encrypted = cipher.doFinal(json.toString().encodeToByteArray())
        val out = file.startWrite()
        try {
            out.write(cipher.iv)
            out.write(encrypted)
            file.finishWrite(out)
        } catch (e: Exception) {
            file.failWrite(out)
            throw e
        }
    }

    fun erase() {
        bookmarks.delete()
        store().deleteEntry(alias)
        file.delete()
        check(!file.baseFile.exists())
    }
}
