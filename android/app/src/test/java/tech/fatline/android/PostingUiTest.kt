package tech.fatline.android

import android.app.Application
import android.content.ComponentName
import android.content.Intent
import android.content.pm.ActivityInfo
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.net.Uri
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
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
import androidx.compose.runtime.*
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.unit.dp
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

/** Synthetic members on a host that can’t exist (.example is reserved), so nothing sent here arrives anywhere. */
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
        // The count is read out with its action, and the icon starts where the text does: 12 dp into its touch area.
        app.onAllNodesWithContentDescription("Reply").onFirst().assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "2 replies"))
            .assertHeightIsAtLeast(44.dp).getUnclippedBoundsInRoot().let { assertEquals(left(root.text).value - 12, it.left.value, 1f) }
        app.onAllNodesWithText("Replying to", substring = true).assertCountEquals(0)
    }

    @Test fun aConversationShowsWhatEachReplyAnswers() {
        val page = Page(listOf(Entry(root)) + listOf(reply, nested, sibling).map { Entry(it, nested = true) }, null, 0)
        val model = model(View(thread = root.ref, page = page))
        show { Feed(model, home, now()) }
        listOf(root, reply, nested, sibling).forEach { app.onNodeWithText(it.text).assertExists() }
        // The opened post has the whole width. What answers it lines up in one column.
        assertEquals(16.dp, left(root.text))
        assertEquals(left(reply.text), left(nested.text))
        assertEquals(left(reply.text), left(sibling.text))
        shot("conversation")
    }

    private fun long(range: IntRange) = Page(range.map { Entry(post(it, "Long $it")) }, null, 0,
        stacks = range.map { post(it, "Long $it") }.map { Stack(it, emptyList(), emptyList(), id = it.ref) })

    @Test fun aPageAddedBelowMovesNothing() {
        val first = long(1..40)
        val view = View(page = first)
        val model = model(view)
        show { Feed(model, home, now()) }
        app.onNode(hasScrollToIndexAction()).performScrollToNode(hasText("Long 20"))
        val before = app.onNodeWithText("Long 20").getUnclippedBoundsInRoot().top
        app.runOnIdle { model.show(client(), home, view.copy(page = first.plus(long(35..90)))) }
        assertEquals(before, app.onNodeWithText("Long 20").getUnclippedBoundsInRoot().top)
        // Newer posts above don’t either: what someone was reading stays under their eyes.
        app.runOnIdle { model.show(client(), home, view.copy(page = long(100..103).plus(first))) }
        assertEquals(before, app.onNodeWithText("Long 20").getUnclippedBoundsInRoot().top)
    }

    @Test fun aRepeatedPostDoesNotStopTheList() {
        val twice = Stack(root, emptyList(), listOf(reply, reply), id = root.ref)
        val page = Page(listOf(Entry(root), Entry(reply)), null, 0, stacks = listOf(twice, twice, Stack(reply, emptyList(), emptyList(), id = root.ref)))
        val model = model(View(page = page))
        show { Feed(model, home, now()) }
        app.onAllNodesWithText(reply.text).onFirst().assertExists()
    }

    @Test fun aPhotoHasItsPlaceBeforeItLoads() {
        val image = "https://pine.example/media/a/display?e=1&s=1"
        val page = Page(listOf(Entry(post(1, "Photo").copy(images = listOf(image), ratios = mapOf(image to 2f))), Entry(other)), null, 0)
        val model = model(View(tab = Tab.SEARCH, page = page))
        show { Feed(model, home, now()) }
        val gap = app.onNodeWithText(other.text).getUnclippedBoundsInRoot().top - app.onNodeWithText("Photo").getUnclippedBoundsInRoot().top
        // 312 dp beside the avatar at 2:1, over the row’s own text and buttons.
        assertTrue("$gap", gap.value > 156 + 80 && gap.value < 156 + 170)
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
        app.onNodeWithContentDescription("Add poll").performClick()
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
        app.onNodeWithContentDescription("Remove poll").performClick()
        assertNull(model.draft!!.content().options)
    }

    @Test fun aNameIsSuggestedAndCompleted() {
        val model = model()
        model.draft = Draft(reply = root.copy(ref = Ref(2, root.ref.hash)))
        show { model.draft?.let { Composer(model, home, it) } }
        app.onNodeWithContentDescription("Add poll").assertDoesNotExist()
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

    /** Answers with another photo each time, red first, as any app sharing one may. */
    class Changing : android.content.ContentProvider() {
        var opened = 0
        override fun onCreate() = true
        override fun openFile(uri: Uri, mode: String): android.os.ParcelFileDescriptor {
            val file = File(context!!.cacheDir, "changing${++opened}.png")
            val image = Bitmap.createBitmap(300, 200, Bitmap.Config.ARGB_8888).also { it.eraseColor(if (opened == 1) Color.RED else Color.BLUE) }
            file.outputStream().use { image.compress(Bitmap.CompressFormat.PNG, 100, it) }
            return android.os.ParcelFileDescriptor.open(file, android.os.ParcelFileDescriptor.MODE_READ_ONLY)
        }
        override fun getType(uri: Uri) = "image/png"
        override fun query(uri: Uri, a: Array<String>?, b: String?, c: Array<String>?, d: String?) = null
        override fun insert(uri: Uri, values: android.content.ContentValues?) = null
        override fun delete(uri: Uri, a: String?, b: Array<String>?) = 0
        override fun update(uri: Uri, values: android.content.ContentValues?, a: String?, b: Array<String>?) = 0
    }

    private fun until(done: () -> Boolean) {
        val end = System.nanoTime() + 5_000_000_000
        while (!done()) { assertTrue(System.nanoTime() < end); shadowOf(Looper.getMainLooper()).idle(); Thread.sleep(10) }
    }

    @Test fun aPhotoIsReadOnceAndWhatShowsIsWhatIsSent() {
        val provider = Robolectric.buildContentProvider(Changing::class.java).create("changing.example").get()
        val model = model()
        model.share(Shared("Look", photo = Uri.parse("content://changing.example/1")))
        val draft = model.draft!!
        assertFalse("nothing is posted before its photo is ready", draft.ready(1024))
        until { draft.photos.single().jpeg != null }
        assertTrue(draft.ready(1024))
        show { Composer(model, home, draft) }
        app.onNodeWithContentDescription("Remove photo 1").assertExists()
        val sent = draft.content().photos.single().jpeg!!
        assertEquals(1, provider.opened)
        assertSame("a retry sends the same bytes", sent, draft.content().photos.single().jpeg)
        assertTrue(Color.red(Photos.decode(sent, 240).getPixel(5, 5)) > 200)
        model.draft = Draft()
        model.attach(draft, listOf(Uri.parse("content://changing.example/2")), 4)
        assertEquals("a dropped draft takes nothing", 1, draft.photos.size)
    }

    @Test fun aPhotoThatCannotBeReadHoldsThePostUntilItIsRemoved() {
        val model = model()
        model.share(Shared("Look", photo = Uri.parse("content://nobody.example/1")))
        val draft = model.draft!!
        until { draft.photos.single().failed }
        show { Composer(model, home, draft) }
        app.onNodeWithText("Couldn’t open this photo").assertExists()
        app.onNodeWithText("Post").assertIsNotEnabled()
        app.onNodeWithContentDescription("Remove photo 1").performClick()
        app.onNodeWithText("Post").assertIsEnabled()
    }

    @Test fun anEditedLinkLetsItsPreviewGo() {
        val model = model()
        val draft = Draft().also { it.text = TextFieldValue("See https://a.example/1"); model.draft = it }
        draft.page = Preview("https://a.example/1", LinkCard("https://a.example/1", "First page"), ByteArray(1000))
        show { Composer(model, home, draft) }
        app.onNodeWithText("First page").assertExists()
        app.runOnIdle { draft.text = TextFieldValue("No link now") }
        app.waitForIdle()
        assertNull(draft.page)
        app.onNodeWithText("First page").assertDoesNotExist()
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
        while ((model.busy || model.loading) && System.nanoTime() < end) { shadowOf(Looper.getMainLooper()).idle(); Thread.sleep(10) }
        // No key is stored for it, so it can’t open. The share goes to neither network.
        assertSame(item, model.sharing)
        assertTrue(model.draft == null && model.client == null && model.notice != null)
    }

    @Test fun oneMenuHoldsSavingAndReporting() {
        val page = Page(listOf(Entry(other), Entry(root)), null, 0)
        val model = model(View(Tab.SEARCH, page = page))
        show { Feed(model, home, now()) }
        app.onNodeWithContentDescription("More for @sage’s post").performClick()
        listOf("Copy link", "Mute @sage", "Report post").forEach { app.onNodeWithText(it).assertExists() }
        app.onNodeWithText("Delete").assertDoesNotExist()
        app.onNodeWithText("Copy link").performClick()
        app.onNodeWithContentDescription("More for @fern’s post").performClick()
        app.onNodeWithText("Delete").assertExists()
        app.onNodeWithText("Report post").assertDoesNotExist()
        app.onAllNodesWithContentDescription("Save post").assertCountEquals(2)
    }

    @Test fun holdingAPostOpensItsMenu() {
        val model = model(View(Tab.SEARCH, page = Page(listOf(Entry(other)), null, 0)))
        show { Feed(model, home, now()) }
        app.onNodeWithText(other.text).performTouchInput { longClick() }
        app.onNodeWithText("Copy link").assertExists()
        assertNull(model.view.thread)
    }

    @Test fun likesThatNeverArriveGoBackToHowTheyWere() {
        val model = model()
        model.show(client(), home, View(page = Page(listOf(Entry(other)), null, 0)))
        // Two quick taps with no network: the second must not settle on what the first one only hoped for.
        app.runOnIdle {
            model.like(other)
            val liked = model.view.page.items.single().post
            assertTrue(liked.liked && liked.likes == 1)
            model.like(liked)
            assertEquals(other, model.view.page.items.single().post)
            model.like(model.view.page.items.single().post)
        }
        app.waitUntil(10_000) { shadowOf(Looper.getMainLooper()).idle(); model.notice != null && !model.view.page.items.single().post.liked }
        assertEquals(other, model.view.page.items.single().post)
    }

    @Test fun aScreenThatCouldNotLoadSaysSoAndCanBeLeft() {
        val feed = View(page = Page(listOf(Entry(other)), null, 0))
        val model = model(feed)
        show { Feed(model, home, now()) }
        app.runOnIdle {
            model.thread(other.ref)
            // It opens at once, and Back works before the network answers.
            assertEquals(other.ref, model.view.thread)
            model.closeThread()
            assertEquals(feed.page.items, model.view.page.items)
        }
        app.waitUntil(10_000) { shadowOf(Looper.getMainLooper()).idle(); !model.busy && !model.loading }
        // What was left behind doesn’t come back over the list.
        assertNull(model.view.thread)
        app.runOnIdle { model.select(Tab.ACTIVITY) }
        app.waitUntil(10_000) { shadowOf(Looper.getMainLooper()).idle(); !model.busy && !model.loading }
        app.onNodeWithText("Couldn’t load this").assertExists()
        app.onNodeWithText("Try again").assertIsEnabled()
        app.onNodeWithText("All caught up").assertDoesNotExist()
    }

    @Test fun aSlowScreenHoldsNothingUpAndHomeKeepsItsPosts() {
        val feed = View(page = Page(listOf(Entry(other)), null, 0))
        val model = model(feed)
        show { Feed(model, home, now()) }
        app.runOnIdle {
            model.select(Tab.ACTIVITY)
            assertTrue(model.loading && !model.busy)
            // Before that has answered, another tab, a like and Home all still work.
            model.select(Tab.LOBBY)
            assertEquals(Tab.LOBBY, model.view.tab)
            model.select(Tab.FEED)
            assertEquals(feed.page.items, model.view.page.items)
            model.like(other)
            assertTrue(model.view.page.items.single().post.liked)
        }
        app.waitUntil(10_000) { shadowOf(Looper.getMainLooper()).idle(); !model.loading && model.notice != null }
        // Nothing answers here, and what was read before is still better than nothing.
        assertEquals(Tab.FEED, model.view.tab)
        assertTrue(model.view.read)
        assertEquals(other.ref, model.view.page.items.single().post.ref)
    }

    @Test fun onlyWhatWasSentWarnsAboutSendingItAgain() {
        val model = model(View(page = Page(listOf(Entry(other)), null, 0)))
        fun settle() = app.waitUntil(10_000) { shadowOf(Looper.getMainLooper()).idle(); !model.busy && !model.loading }
        show { }
        app.runOnIdle { model.refresh() }
        settle()
        assertEquals("Couldn’t reach the network. Check your connection and try again.", model.notice)
        app.runOnIdle { model.chat("Hello", null) { error("It was never sent") } }
        settle()
        assertEquals("Connection interrupted. Refresh before resending.", model.notice)
    }

    @Test fun aNetworkOnItsWayIsNamed() {
        show { Column { Opening(Membership("", "pine.example", 1, "Pine")) } }
        app.onNodeWithText("Pine").assertExists()
        app.onNodeWithText("pine.example").assertExists()
        app.onNodeWithContentDescription("Opening Pine").assertExists()
    }

    @Test fun addPhotoIsNamedInPostsAndRepliesUntilThereIsNoRoom() {
        val model = model()
        model.draft = Draft()
        show { model.draft?.let { Composer(model, home, it) } }
        fun offered() = app.onAllNodesWithText("Add photo").fetchSemanticsNodes().size
        for (draft in listOf(Draft(), Draft(reply = other))) {
            app.runOnIdle { model.draft = draft }
            app.onNodeWithText("Add photo").assertHasClickAction().assertIsEnabled().assertTouchHeightIsEqualTo(48.dp)
            app.runOnIdle { draft.photos = List(home.pictures - 1) { Attachment(Uri.parse("content://a.example/$it")) } }
            assertEquals("room for one more", 1, offered())
            app.runOnIdle { draft.photos += Attachment(Uri.parse("content://a.example/last")) }
            assertEquals("no room", 0, offered())
            app.onNodeWithContentDescription("Remove photo 1").performScrollTo().performClick()
            assertEquals("room again", 1, offered())
        }
    }

    @Test fun leavingADraftAsksOnlyWhenThereIsSomethingToLose() {
        val model = model()
        model.draft = Draft()
        show { model.draft?.let { Composer(model, home, it) } }
        app.onNodeWithContentDescription("Discard").performClick()
        app.runOnIdle { assertNull(model.draft); model.draft = Draft().also { it.text = TextFieldValue("Half a thought") } }
        app.onNodeWithContentDescription("Discard").performClick()
        app.onNodeWithText("Cancel").performClick()
        app.runOnIdle { assertEquals("Half a thought", model.draft!!.text.text) }
        app.onNodeWithContentDescription("Discard").performClick()
        app.onNodeWithText("Discard").performClick()
        app.runOnIdle { assertNull(model.draft) }
    }

    @Test fun backGoesOneConversationAtATime() {
        val model = model(View(page = Page(listOf(Entry(root)), null, 0)))
        fun settle() = app.waitUntil(10_000) { shadowOf(Looper.getMainLooper()).idle(); !model.busy && !model.loading }
        show { Feed(model, home, now()) }
        app.runOnIdle { model.thread(root.ref) }; settle()
        app.runOnIdle { model.thread(reply.ref) }; settle()
        assertEquals(reply.ref, model.view.thread)
        app.runOnIdle { model.closeThread(); assertEquals(root.ref, model.view.thread) }
        app.runOnIdle { model.thread(reply.ref); model.closeThread(all = true); assertNull(model.view.thread) }; settle()
    }

    @Test fun repliesOpenedInPlaceStayOpenWhileOneIsAnswered() {
        val page = Page(listOf(Entry(root)) + (10..14).map { Entry(post(it, "Under it $it", 2, if (it == 10) root else post(it - 1, "", 2))) }.map { it.copy(nested = true) }, null, 0)
        val model = model(View(thread = root.ref, page = page))
        var writing by mutableStateOf(false)
        show { if (!writing) Feed(model, home, now()) }
        app.runOnIdle { model.view.opened[root.ref] = 2; model.view.whole.value = true }
        app.runOnIdle { writing = true }
        app.runOnIdle { writing = false }
        app.runOnIdle { assertEquals(2, model.view.opened[root.ref]); assertTrue(model.view.whole.value) }
    }

    @Test fun lobbyLinesAreGroupedAndAnswered() {
        fun line(id: Long, fid: Long, text: String, at: Long) = Line(id, if (fid == 1L) "fern" else "moss", text, now() + 9000, null, fid, now() - at)
        val model = model(View(Tab.LOBBY, lines = listOf(line(1, 2, "Anyone up?", 900), line(2, 2, "Kettle’s on", 200), line(3, 2, "Come by", 100), line(4, 1, "On my way", 50))))
        show { Lobby(model, now()) }
        // Two runs of theirs, since the first line was long before. Yours has no name.
        app.onAllNodesWithText("moss", useUnmergedTree = true).assertCountEquals(2)
        app.onAllNodesWithText("fern", useUnmergedTree = true).assertCountEquals(0)
        app.onNodeWithContentDescription("Send").assertIsNotEnabled()
        app.onNodeWithText("Kettle’s on").performClick()
        app.onNodeWithText("Replying to moss").assertExists()
        assertEquals(2L, model.typed.answering!!.id)
        app.onNode(hasSetTextAction()).performTextInput("Save me a cup")
        app.onNodeWithContentDescription("Send").assertIsEnabled()
        shot("lobby")
    }

    @Test fun activityKeepsJoinsBesideReplies() {
        val page = Page(listOf(Entry(reply, "Replied to you")), null, 0, listOf(Join(3, "sage", now() - 10)), 0)
        val model = model(View(Tab.ACTIVITY, page = page.plus(Page(emptyList(), null, 0, listOf(Join(2, "moss", 5))))))
        show { Feed(model, home, now()) }
        app.onNodeWithText("sage joined").assertExists()
        app.onNodeWithText("moss joined").assertExists()
        app.onNodeWithText("Replied to you").assertExists()
        shot("activity")
    }

    @Test fun aDraftIsSentOnlyByTheAccountItWasBegunIn() {
        val model = model()
        val draft = Draft(shared = Shared("Just for Pine"))
        model.draft = draft
        model.show(client("oak.example"), home, View())
        model.publish()
        app.waitUntil(5000) { !model.busy && !model.loading }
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
            while ((model.busy || model.loading) && System.nanoTime() < end) { shadowOf(Looper.getMainLooper()).idle(); Thread.sleep(10) }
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
