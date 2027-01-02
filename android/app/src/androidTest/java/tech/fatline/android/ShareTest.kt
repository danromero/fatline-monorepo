package tech.fatline.android

import android.content.Intent
import androidx.lifecycle.ViewModelProvider
import androidx.test.platform.app.InstrumentationRegistry
import java.io.ByteArrayOutputStream
import java.io.DataOutputStream
import org.junit.Test
import tech.fatline.core.Account

/** Run only on a disposable emulator or clean test profile. The network’s name can’t exist, so nothing is sent. */
class ShareTest {
    @Test fun aShareThatOpensTheAppWaitsForItsAccount() {
        val test = InstrumentationRegistry.getInstrumentation()
        val context = test.targetContext
        val bytes = ByteArrayOutputStream()
        DataOutputStream(bytes).use {
            it.writeInt(1)
            it.writeUTF("share.invalid")
            it.writeLong(7)
            it.write(ByteArray(128).also(java.security.SecureRandom()::nextBytes))
        }
        val directory = Memberships(context)
        val account = Account.restore(bytes.toByteArray())
        val row = directory.add(account).first { it.host == "share.invalid" }
        row.vault(context).save(account, true)
        val activity = test.startActivitySync(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, "Hello")
            .setClass(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        try {
            lateinit var model: FatlineModel
            test.runOnMainSync { model = ViewModelProvider(activity)[FatlineModel::class.java] }
            val end = System.currentTimeMillis() + 15_000
            while (model.busy && System.currentTimeMillis() < end) Thread.sleep(50)
            // The account couldn’t open, so the share is offered again and nothing was drafted for anyone.
            test.runOnMainSync { check(!model.busy && model.sharing?.text == "Hello" && model.draft == null) { "${model.notice}" } }
        } finally {
            test.runOnMainSync { activity.finish() }
            directory.remove(row)
        }
    }
}
