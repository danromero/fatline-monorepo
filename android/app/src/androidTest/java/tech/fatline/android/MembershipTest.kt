package tech.fatline.android

import androidx.test.platform.app.InstrumentationRegistry
import java.io.ByteArrayOutputStream
import java.io.DataOutputStream
import java.util.UUID
import org.junit.Test
import tech.fatline.core.Account
import tech.fatline.core.Client

class MembershipTest {
    private fun account(host: String): Account {
        val bytes = ByteArrayOutputStream()
        DataOutputStream(bytes).use {
            it.writeInt(1)
            it.writeUTF(host)
            it.writeLong(7)
            it.write(ByteArray(128).also(java.security.SecureRandom()::nextBytes))
        }
        return Account.restore(bytes.toByteArray())
    }

    @Test fun independentStorageEvenWithSameNameAndFid() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        fun row(host: String) = Membership(UUID.randomUUID().toString(), host, 7, "Friends")
        val a = row("one.example")
        val b = row("two.example")
        val x = a.vault(context)
        val y = b.vault(context)
        val index = Vault(context, ".test." + UUID.randomUUID())
        try {
            val first = account(a.host)
            val second = account(b.host)
            x.save(first, true)
            y.save(second, true)
            index.writeDirectory(listOf(b, a))
            check(index.directory() == listOf(b, a))
            x.savePosts(Client(first), listOf("sample"))
            check(y.savedPosts(Client(second)).isEmpty())
            check(runCatching { x.savedPosts(Client(second)) }.isFailure)
            check(runCatching { a.copy(host = b.host).open(context) }.isFailure)
            check(runCatching { a.copy(fid = 8).open(context) }.isFailure)
            y.erase()
            check(y.read() == null)
            check(x.savedPosts(Client(a.open(context).first)) == listOf("sample"))
        } finally {
            x.erase()
            y.erase()
            index.erase()
        }
    }
}
