package tech.fatline.android

import android.content.Intent
import android.net.Uri
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** Run only on a disposable emulator or clean test profile. No requests leave the device. */
@RunWith(AndroidJUnit4::class)
class LaunchTest {
    @get:Rule val app = createAndroidComposeRule<MainActivity>()

    private fun ready() {
        app.waitUntil(5000) { app.onAllNodesWithText("Continue").fetchSemanticsNodes().isNotEmpty() }
    }

    @Test fun adminBrowserIntent() {
        val network = tech.fatline.core.Network.parse("friends.example")
        val url = network.origin + "/admin/login?token=" + "A".repeat(43)
        val intent = adminIntent(network, url)
        check(intent.action == Intent.ACTION_VIEW && intent.dataString == url)
        check(intent.hasCategory(Intent.CATEGORY_BROWSABLE) && intent.extras == null)
    }

    @Test fun noPlaintextOrImplicitContact() {
        ready()
        app.onNodeWithText("Continue").assertIsNotEnabled()
        app.onNode(hasSetTextAction()).performTextInput("http://friends.example/")
        app.onNodeWithText("Continue").performClick()
        app.onNodeWithText("Enter a network", substring = true).assertIsDisplayed()
        app.onNodeWithText("Check network").assertDoesNotExist()
    }

    @Test fun unsolicitedCallbackCannotStartSignIn() {
        ready()
        val activity = app.activity
        app.runOnIdle {
            activity.startActivity(Intent(Intent.ACTION_VIEW,
                Uri.parse("fatline://signedin?network=friends.example"), activity, MainActivity::class.java))
        }
        app.waitUntil(5000) {
            app.onAllNodesWithText("Couldn’t verify", substring = true).fetchSemanticsNodes().isNotEmpty()
        }
        app.onNodeWithText("Continue").assertIsNotEnabled()
        app.onNodeWithText("Sign in with browser").assertDoesNotExist()
    }

    @Test fun invitationRequiresExplicitConfirmation() {
        ready()
        val activity = app.activity
        app.runOnIdle {
            activity.startActivity(Intent(Intent.ACTION_VIEW,
                Uri.parse("fatline://join?network=friends.example&invite=synthetic-code"), activity, MainActivity::class.java))
        }
        app.waitUntil(5000) { app.onAllNodesWithText("Check network").fetchSemanticsNodes().isNotEmpty() }
        app.onNodeWithText("friends.example").assertIsDisplayed()
        app.onNodeWithText("Already joined? Sign in instead").assertIsDisplayed()
        app.onNodeWithText("synthetic-code", substring = true).assertDoesNotExist()
        app.onNodeWithText("Use another address").performClick()
        ready()
    }
}
