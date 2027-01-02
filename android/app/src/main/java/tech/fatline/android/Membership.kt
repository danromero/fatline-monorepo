package tech.fatline.android

import android.content.Context
import tech.fatline.core.Account
import java.util.UUID

/** Display labels come from the server. Only the canonical host and account ID identify a membership. */
internal data class Membership(val slot: String, val host: String, val fid: Long, val name: String) {
    init {
        require(slot.isEmpty() || UUID.fromString(slot).toString() == slot)
        require(fid > 0)
    }

    fun vault(context: Context) = Vault(context, if (slot.isEmpty()) "" else ".$slot")

    fun open(context: Context): Pair<Account, Boolean> {
        val pair = requireNotNull(vault(context).read())
        require(pair.first.network.host == host && pair.first.fid == fid)
        return pair
    }
}

/** Most recently selected first. Serialized by the model's action gate. */
internal class Memberships(private val context: Context) {
    private val index = Vault(context, ".directory")

    fun read(): List<Membership> {
        index.directory()?.let { return it }
        // Adopt the original key and saved posts in place. No key export or destructive conversion.
        val legacy = Vault(context).read()?.first ?: return emptyList()
        return listOf(Membership("", legacy.network.host, legacy.fid, legacy.network.host))
            .also(index::writeDirectory)
    }

    fun add(account: Account): List<Membership> {
        val old = read()
        require(old.none { it.host == account.network.host })
        val row = Membership(UUID.randomUUID().toString(), account.network.host, account.fid, account.network.host)
        val vault = row.vault(context)
        vault.save(account, false)
        return (listOf(row) + old).also(index::writeDirectory)
    }

    fun select(row: Membership, name: String = row.name): List<Membership> {
        val old = read()
        require(row in old)
        val updated = listOf(row.copy(name = name.take(100))) + (old - row)
        if (updated != old) index.writeDirectory(updated)
        return updated
    }

    fun remove(row: Membership): List<Membership> {
        val old = read()
        require(row in old)
        val remaining = old - row
        row.vault(context).erase()
        index.writeDirectory(remaining)
        return remaining
    }
}
