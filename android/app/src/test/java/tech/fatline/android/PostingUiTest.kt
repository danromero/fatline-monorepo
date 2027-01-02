package tech.fatline.android

import android.app.Application
import android.content.ComponentName
import android.content.Intent
import android.content.pm.ActivityInfo
import android.graphics.Bitmap
import android.graphics.Canvas
import android.net.Uri
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.lifecycle.ViewModelProvider
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.rules.RuleChain
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import tech.fatline.core.*
import java.io.ByteArrayOutputStream
import java.io.DataOutputStream
import java.io.File

/** Synthetic members on a host that doesn’t exist. Nothing here makes a request. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [36], qualifiers = "w400dp-h900dp-xhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class PostingUiTest {
    private val application get() = ApplicationProvider.getApplicationContext<Application>()
    private val app = createComposeRule()
    @get:Rule val rules: RuleChain = RuleChain.outerRule(object : ExternalResource() {
        override fun before() = shadowOf(application.packageManager).addOrUpdateActivity(ActivityInfo().apply {
            name = ComponentActivity::class.java.name
            packageName = application.packageName
        }).let {}
    }).around(app)

    private val members = listOf(Member(1, "fern", null, "Fern Ito"), Member(2, "moss", null, "Moss Reyes"), Member(3, "sage", null, ""))
    private val home = Home("Pine", members.associateBy { it.fid }, members[0], false, false, "forever", 4, 1024, false, false, polls = true)

    private fun client(host: String = "pine.example", fid: Long = 1) = Client(Account.restore(ByteArrayOutputStream().also { out ->
        DataOutputStream(out).use { it.writeInt(1); it.writeUTF(host); it.writeLong(fid); it.write(ByteArray(128) { i -> i.toByte() }) }
    }.toByteArray()))

    private fun post(n: Int, text: String, fid: Long = 1, parent: Post? = null) = Post(
        Ref(fid, "0x" + "%040x".format(n)), text, now() - 1000 + n, parent?.ref, emptyList(), emptyList(),
        false, null, 0, false, 0, false, 0, false,
    )

    private fun model(view: View = View()) = FatlineModel(application).also { it.show(client(), home, view) }
    private lateinit var screen: android.view.View
    private fun show(content: @Composable () -> Unit) = app.setContent {
        screen = LocalView.current
        MaterialTheme(colorScheme = daylight) { Surface(Modifier.fillMaxSize()) { content() } }
    }
    private fun hex(n: Int) = "0x" + "%040x".format(n)

    private fun shot(name: String): Bitmap {
        val bitmap = app.runOnIdle {
            Bitmap.createBitmap(screen.width, screen.height, Bitmap.Config.ARGB_8888).also { screen.draw(Canvas(it)) }
        }
        System.getProperty("shots")?.let { folder ->
            File(folder).mkdirs()
            File(folder, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        }
        return bitmap
    }

    // Unmerged: the row around the text is a node of its own, and always starts at the edge.
    private fun left(text: String) = app.onNodeWithText(text, useUnmergedTree = true).getUnclippedBoundsInRoot().left

    private val root = post(1, "Dinner at mine on Friday?").copy(replies = 2)
    private val reply = post(2, "I’m in", 2, root).copy(replies = 1)
    private val nested = post(3, "Bring bread", 1, reply)
    private val sibling = post(4, "Running late", 3, root)
    private val other = post(5, "Unrelated post", 3)

    /** How many dp of the line under the avatars are drawn between two heights. */
    private fun Bitmap.lineBetween(top: Float, bottom: Float): Int {
        val paper = getPixel(width - 2, 2)
        return (top.toInt()..bottom.toInt()).count { getPixel(76, it) != paper } / 2
    }

    @Test fun repliesJoinTheirPostWithALineAndNoRule() {
        val stacks = listOf(Stack(root, emptyList(), listOf(reply, nested), id = root.ref), Stack(other, emptyList(), emptyList(), id = other.ref))
        val page = Page(listOf(root, reply, nested, other).map { Entry(it) }, null, 0, stacks = stacks)
        val model = model(View(page = page))
        show { Feed(model, home, now()) }
        // Nothing is indented, so a long exchange keeps its width.
        assertEquals(left(root.text), left(reply.text))
        assertEquals(left(root.text), left(nested.text))
        val image = shot("feed-replies")
        fun top(text: String) = app.onNodeWithText(text, useUnmergedTree = true).fetchSemanticsNode().positionInRoot.y
        assertTrue(image.lineBetween(top(root.text) + 60, top(reply.text) - 70) > 20)
        assertTrue(image.lineBetween(top(reply.text) + 60, top(nested.text) - 70) > 20)
        // The far right edge is only ever drawn on by a rule: one under each conversation, none within.
        fun rules(from: Float, to: Float) = (from.toInt()..to.toInt()).count { image.getPixel(image.width - 3, it) != image.getPixel(image.width - 3, 2) }
        assertEquals(0, rules(top(root.text), top(nested.text)))
        assertTrue(rules(top(nested.text), top(other.text)) > 0)
        app.onNodeWithText("Reply · 2").assertExists()
        app.onAllNodesWithText("Reply", useUnmergedTree = true).onFirst().getUnclippedBoundsInRoot().let { assertEquals(left(root.text).value, it.left.value, 1f) }
        app.onAllNodesWithText("Replying to", substring = true).assertCountEquals(0)
    }

    @Test fun aConversationShowsWhatEachReplyAnswers() {
        val page = Page(listOf(Entry(root)) + listOf(reply, nested, sibling).map { Entry(it, nested = true) }, null, 0)
        val model = model(View(thread = root.ref, page = page))
        show { Feed(model, home, now()) }
        listOf(root, reply, nested, sibling).forEach { app.onNodeWithText(it.text).assertExists() }
        assertEquals(left(root.text), left(nested.text))
        shot("conversation")
    }

    @Test fun manyRepliesOpenInPlace() {
        val answers = (10..14).map { post(it, "Answer $it", if (it % 2 == 0) 1 else 3, reply) }
        val page = Page(listOf(Entry(root)) + (listOf(reply) + answers).map { Entry(it, nested = true) }, null, 0)
        val model = model(View(thread = root.ref, page = page))
        show { Feed(model, home, now()) }
        app.onNodeWithText("Answer 10").assertDoesNotExist()
        app.onNodeWithText("Answer 14").assertExists()
        shot("conversation-closed")
        app.onNodeWithText("4 replies").performClick()
        app.onNodeWithText("Answer 10").assertExists()
        app.onNodeWithText("Hide replies").performClick()
        app.onNodeWithText("Answer 10").assertDoesNotExist()
    }

    @Test fun attachmentsShowOnPosts() {
        val poll = post(20, "Where to?\n\n1. Tartine\n2. Zuni").copy(
            poll = Poll(listOf("Tartine", "Zuni"), listOf(2, 1), listOf(listOf(1, 2), listOf(3)), 0))
        val quoting = post(21, "Yes please", 2).copy(quotes = listOf(Quote(root.ref.hash, root), Quote(hex(99), null)))
        val linked = post(22, "Lunch? https://example.com/menu", 3).copy(links = listOf(LinkCard("https://example.com/menu", "The menu", "Soup and bread")))
        val posts = listOf(poll, quoting, linked)
        val model = model(View(page = Page(posts.map { Entry(it) }, null, 0, stacks = posts.map { Stack(it, emptyList(), emptyList(), id = it.ref) })))
        show { Feed(model, home, now()) }
        app.onNodeWithText("Where to?").assertExists()
        app.onNode(hasText("Tartine") and isSelected()).assertExists()
        app.onNode(hasText("Zuni") and isNotSelected()).assertHasClickAction()
        app.onNodeWithText("3 votes").assertHasClickAction()
        app.onNodeWithText("Quoted post unavailable").assertExists()
        app.onNodeWithText("Lunch?").assertExists()
        app.onNodeWithText("example.com").assertExists()
        shot("attachments")
    }

    @Test fun pollsAreComposedAlone() {
        val model = model()
        model.draft = Draft()
        show { model.draft?.let { Composer(model, home, it) } }
        app.onNodeWithText("Post").assertIsNotEnabled()
        app.onNodeWithText("Add poll").performClick()
        app.onNodeWithText("Add photo").assertDoesNotExist()
        app.onNode(hasSetTextAction() and hasText("Option 1")).performTextInput("Tartine")
        app.onNode(hasSetTextAction() and hasText("Option 2")).performTextInput("Zuni")
        app.onNodeWithText("Post").assertIsNotEnabled()
        app.runOnIdle { model.draft!!.text = TextFieldValue("Where?") }
        app.onNodeWithText("Post").assertIsEnabled()
        shot("composer-poll")
        assertEquals(listOf("Tartine", "Zuni"), model.draft!!.content().options)
        app.runOnIdle { model.draft!!.options[1] = "  " }
        app.onNodeWithText("Post").assertIsNotEnabled()
        app.onNodeWithText("Remove poll").performClick()
        assertNull(model.draft!!.content().options)
    }

    @Test fun aNameIsSuggestedAndCompleted() {
        val model = model()
        model.draft = Draft(reply = root.copy(ref = Ref(2, root.ref.hash)))
        show { model.draft?.let { Composer(model, home, it) } }
        app.onNodeWithText("Add poll").assertDoesNotExist()
        app.runOnIdle { model.draft!!.text = TextFieldValue("Thanks @re", TextRange(10)) }
        app.onNodeWithText("@moss").performClick()
        assertEquals("Thanks @moss " to TextRange(13), model.draft!!.text.let { it.text to it.selection })
        app.onNodeWithText("@moss").assertDoesNotExist()
    }

    @Test fun sharingWaitsForAnAccountAndKeepsADraft() {
        val signedOut = FatlineModel(application)
        signedOut.share(Shared("Hi"))
        assertNull(signedOut.draft)
        assertTrue(signedOut.notice!!.contains("sign in first"))
        val model = model()
        model.share(null)
        assertTrue(model.draft == null && model.notice != null)
        model.share(Shared(link = "https://example.com/a"))
        val draft = model.draft!!
        assertEquals(client().identity, draft.author)
        assertEquals(listOf("https://example.com/a"), draft.content().links)
        assertTrue(draft.ready(1024) && !draft.canPoll(home))
        model.share(Shared("Another"))
        assertSame("a draft is never replaced", draft, model.draft)
        model.draft = null
        model.show(client(), home.copy(pictures = 0), View())
        model.share(Shared(photo = Uri.parse("content://photos.example/1")))
        assertNull(model.draft)
        // Names and post links another app wrote stay text.
        val shared = Draft(shared = Shared("@moss https://pine.example/p/${root.ref.hash}"))
        assertNull(shared.quotable(client().network))
        assertTrue(shared.plain)
    }

    @Test fun withSeveralNetworksAShareWaitsForAChoice() {
        val here = Membership("", "pine.example", 1, "Pine")
        val there = Membership("00000000-0000-4000-8000-000000000001", "oak.example", 1, "Oak")
        val model = FatlineModel(application).also { it.show(client(), home, View(), listOf(here, there)) }
        show {
            if (model.sharing != null) SharePicker(model)
            model.draft?.let { Composer(model, home, it) }
        }
        app.runOnIdle { model.share(Shared("For one of them")) }
        assertNull("nothing is assumed", model.draft)
        app.onNodeWithText("Share to which network?").assertExists()
        app.onNodeWithText("oak.example", substring = true).assertHasClickAction()
        app.onNodeWithText("Cancel").performClick()
        assertTrue(model.sharing == null && model.draft == null)
        app.runOnIdle { model.share(Shared("For Pine")) }
        app.onNodeWithText("Current network", substring = true).performClick()
        assertEquals("pine.example", model.draft!!.author!!.host)
        assertNull(model.sharing)
        app.onNodeWithText("Posting to", substring = true).assertExists()
    }

    @Test fun aNetworkThatWontOpenReturnsToTheChoice() {
        val here = Membership("", "pine.example", 1, "Pine")
        val there = Membership("00000000-0000-4000-8000-000000000001", "oak.example", 1, "Oak")
        val model = FatlineModel(application).also { it.show(client(), home, View(), listOf(here, there)) }
        val item = Shared("Keep me")
        model.share(item)
        model.shareTo(there)
        val end = System.nanoTime() + 5_000_000_000
        while (model.busy && System.nanoTime() < end) { shadowOf(Looper.getMainLooper()).idle(); Thread.sleep(10) }
        // No key is stored for it, so it can’t open. The share goes to neither network.
        assertSame(item, model.sharing)
        assertTrue(model.draft == null && model.client == null && model.notice != null)
    }

    @Test fun oneMenuHoldsSavingAndReporting() {
        val page = Page(listOf(Entry(other), Entry(root)), null, 0)
        val model = model(View(Tab.SEARCH, page = page))
        show { Feed(model, home, now()) }
        app.onNodeWithContentDescription("More for @sage’s post").performClick()
        listOf("Copy link", "Save post", "Mute @sage", "Report post").forEach { app.onNodeWithText(it).assertExists() }
        app.onNodeWithText("Delete").assertDoesNotExist()
        app.onNodeWithText("Copy link").performClick()
        app.onNodeWithContentDescription("More for @fern’s post").performClick()
        app.onNodeWithText("Delete").assertExists()
        app.onNodeWithText("Report post").assertDoesNotExist()
    }

    @Test fun activityKeepsJoinsBesideReplies() {
        val page = Page(listOf(Entry(reply, "Replied to you")), null, 0, listOf(Join(3, "sage", now() - 10)), 0)
        val model = model(View(Tab.ACTIVITY, page = page.plus(Page(emptyList(), null, 0, listOf(Join(2, "moss", 5))))))
        show { Feed(model, home, now()) }
        app.onNodeWithText("@sage joined").assertExists()
        app.onNodeWithText("@moss joined").assertExists()
        app.onNodeWithText("Replied to you").assertExists()
        shot("activity")
    }

    @Test fun aDraftIsSentOnlyByTheAccountItWasBegunIn() {
        val model = model()
        val draft = Draft(shared = Shared("Just for Pine"))
        model.draft = draft
        model.show(client("oak.example"), home, View())
        model.publish()
        app.waitUntil(5000) { !model.busy }
        // Refused before anything was signed, so there is nothing that could have been sent.
        assertSame(draft, model.draft)
        assertNull(draft.unsent)
        assertNotNull(model.notice)
        model.draft = draft
        assertEquals("pine.example", draft.author!!.host)
    }

    private fun send(type: String?, text: CharSequence? = null, stream: Any? = null, action: String = Intent.ACTION_SEND) =
        Intent(action).setType(type).apply {
            text?.let { putExtra(Intent.EXTRA_TEXT, it) }
            (stream as? Uri)?.let { putExtra(Intent.EXTRA_STREAM, it) }
            (stream as? Intent)?.let { putExtra(Intent.EXTRA_STREAM, it) }
        }

    @Test fun onlyTextALinkOrAPhotoIsTaken() {
        val own = "tech.fatline.android"
        fun take(intent: Intent) = shared(intent, own)
        assertEquals(Shared("Hello"), take(send("text/plain", " Hello ")))
        assertEquals(Shared(link = "https://example.com/a"), take(send("text/plain", "https://example.com/a")))
        val photo = Uri.parse("content://photos.example/1")
        assertEquals(Shared("Caption", photo = photo), take(send("image/png", "Caption", photo)))
        listOf(
            send("text/plain"), send("text/plain", " "), send("text/plain", "https://user:secret@example.com/"),
            send("text/html", "<b>Hi</b>"), send(null, "Hi"), send("video/mp4", stream = photo), send("image/png"),
            send("image/png", stream = Uri.parse("file:///data/data/$own/files/account")),
            send("image/png", stream = Uri.parse("https://example.com/p.png")),
            send("image/png", stream = Uri.parse("content://$own.files/account")),
            send("image/png", stream = Uri.parse("content://10@photos.example/1")),
            send("image/png", stream = Intent()), send("text/plain", "Hi", action = Intent.ACTION_SEND_MULTIPLE),
        ).forEach { assertNull(it.toString(), take(it)) }
    }

    @Test fun aShareOpensTheAppOnceAndSendsNothing() {
        val intent = send("text/plain", "Hi").setClass(application, MainActivity::class.java)
        fun launched(intent: Intent): Pair<MainActivity, FatlineModel> {
            val activity = Robolectric.buildActivity(MainActivity::class.java, intent).setup().get()
            val model = ViewModelProvider(activity)[FatlineModel::class.java]
            val end = System.nanoTime() + 5_000_000_000
            while (model.busy && System.nanoTime() < end) { shadowOf(Looper.getMainLooper()).idle(); Thread.sleep(10) }
            return activity to model
        }
        val (activity, model) = launched(intent)
        assertNull(model.draft)
        assertTrue(model.notice!!.contains("sign in first"))
        assertNull("taken once", activity.intent.action)
        assertNull("not again from recents", launched(Intent(intent).addFlags(Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY)).second.notice)
    }

    @Test fun theShareSheetOffersFatlineForTextAndImages() {
        fun offered(intent: Intent) = application.packageManager.queryIntentActivities(intent.addCategory(Intent.CATEGORY_DEFAULT), 0)
            .any { it.activityInfo.name == MainActivity::class.java.name }
        assertTrue(offered(send("text/plain")))
        assertTrue(offered(send("image/jpeg")))
        assertFalse(offered(send("video/mp4")))
        assertFalse(offered(send("image/jpeg", action = Intent.ACTION_SEND_MULTIPLE)))
        assertNotNull(application.packageManager.getActivityInfo(ComponentName(application, MainActivity::class.java), 0))
    }
}
