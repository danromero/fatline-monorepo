package tech.fatline.android

import android.app.Activity
import android.app.Application
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.snapshots.SnapshotStateMap
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import tech.fatline.core.*
import java.io.IOException

internal fun adminIntent(network: Network, url: String): Intent =
    Intent(Intent.ACTION_VIEW, Uri.parse(network.checkedAdminUrl(url)))
        .addCategory(Intent.CATEGORY_BROWSABLE)
        .addFlags(Intent.FLAG_ACTIVITY_NO_HISTORY or Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS)

internal enum class Tab(val title: String) {
    FEED("Home"), ACTIVITY("Activity"), LOBBY("Lobby"), ACCOUNT("Settings"),
    MEMBERS("Members"), SEARCH("Search"), SAVED("Saved"),
}

internal data class View(
    val tab: Tab = Tab.FEED,
    val thread: Ref? = null,
    val page: Page = Page(emptyList(), null, 0),
    val stories: List<Post> = emptyList(),
    val lines: List<Line> = emptyList(),
    val devices: List<Device> = emptyList(),
    /** Where this list is scrolled to. A new view starts at the top, and a copy stays where it is. */
    val list: LazyListState = LazyListState(),
    /** False until the network has answered, so an empty screen can say whether it is empty, loading or failed. */
    val read: Boolean = true,
    /** Replies opened in place, and whether all that an opened reply answers shows. They stay open while one is answered. */
    val opened: SnapshotStateMap<Ref, Int> = mutableStateMapOf(),
    val whole: MutableState<Boolean> = mutableStateOf(false),
)

/** What happens below the last post: read by itself near the end, or by a tap after a problem or an empty page. */
internal enum class Older { READY, LOADING, FAILED, ASK }

// Votes and previews can outlast the action that began them. One request at a time keeps a client’s state its own.
private val turn = Mutex()
private suspend fun <T> io(block: () -> T): T = turn.withLock { withContext(Dispatchers.IO) { block() } }

/** For reading only. Cancelling it ends its requests, so what comes next doesn’t wait behind a slow network. */
private suspend fun <T> look(block: () -> T): T = turn.withLock {
    coroutineScope {
        val calls = Calls()
        val watch = launch(Dispatchers.IO, CoroutineStart.ATOMIC) { try { awaitCancellation() } finally { calls.stop() } }
        try { withContext(Dispatchers.IO) { calls.run(block) } } finally { watch.cancel() }
    }
}

/** The network may or may not have a post that was sent. Sending the same signed post again is safe. */
private class Unconfirmed : IOException()


internal class FatlineModel(application: Application) : AndroidViewModel(application) {
    private val directory = Memberships(application)
    var networks by mutableStateOf<List<Membership>>(emptyList())
        private set
    var selected by mutableStateOf<Membership?>(null)
        private set
    private val vault get() = requireNotNull(selected).vault(getApplication())
    var screenId by mutableIntStateOf(0)
        private set
    private var access: Access? = null
    private var browserAttempt: Access? = null
    private var returnFromInvite: Network? = null
    var destination by mutableStateOf<Destination?>(null)
        private set
    var name by mutableStateOf<String?>(null)
        private set
    var client by mutableStateOf<Client?>(null)
        private set
    var home by mutableStateOf<Home?>(null)
        private set
    /** Belongs to [client] and goes with it. */
    var pictures by mutableStateOf<Pictures?>(null)
        private set
    var older by mutableStateOf(Older.READY)
        private set
    /** The list and the conversations this one was opened from, to go back to in place. */
    private var under = emptyList<View>()
    var saved by mutableStateOf(false)
        private set
    var view by mutableStateOf(View())
        private set
    private var writing by mutableStateOf<Draft?>(null)
    /** Bound to the account it was begun in, and sent from no other. */
    var draft: Draft?
        get() = writing
        set(value) {
            if (value != null && value.author == null) value.author = client?.identity
            writing = value
        }
    /** Closes what is being written, after asking if there is something to lose. */
    fun leaveDraft() {
        val draft = draft ?: return
        if (busy) return
        if (draft.written) draft.leaving = true else this.draft = null
    }

    var typed by mutableStateOf(Typed())
        private set
    var viewing by mutableStateOf<Viewing?>(null)
    var story by mutableStateOf<Post?>(null)
        private set
    var busy by mutableStateOf(false)
        private set
    var notice by mutableStateOf<String?>(null)
    var waiting by mutableStateOf(false)
        private set

    private fun runAction(sending: Boolean = true, block: suspend () -> Unit) {
        if (busy) return
        busy = true
        notice = null
        viewModelScope.launch {
            try {
                block()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                failed(e, sending)
            } finally {
                busy = false
                takeShare()
            }
        }
    }

    /** Reading what the screen shows. It stops nothing else, and going elsewhere ends it. */
    var loading by mutableStateOf(false)
        private set
    private var pass: Job? = null
    /** Reading the page below. It ends with what it belongs under. */
    private var below: Job? = null

    private fun stopReading() {
        pass?.cancel()
        pass = null
        loading = false
        below?.cancel()
        below = null
    }

    private fun reading(block: suspend (Client) -> Unit) {
        val api = client ?: return
        stopReading()
        notice = null
        loading = true
        val job = viewModelScope.launch(start = CoroutineStart.LAZY) {
            val mine = coroutineContext[Job]
            try {
                block(api)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (isActive && client === api) failed(e, sending = false)
            } finally {
                if (pass === mine) {
                    pass = null
                    loading = false
                }
            }
        }
        pass = job
        job.start()
    }

    /** Without [sending], nothing can have been sent twice by trying again. */
    private fun failed(e: Exception, sending: Boolean = true) {
        if (e is SessionUnavailable || e is IOException) captureVerified = false
        if (e is SessionUnavailable) {
            val item = sharing
            clearPrivateView()
            sharing = item
        }
        notice = when (e) {
            is Unconfirmed -> "Connection interrupted. Your post is still here, and trying again won’t post it twice."
            is SessionUnavailable -> "This phone lost access. Check the time and retry, or forget this account and sign in again."
            is android.content.ActivityNotFoundException -> "No browser could open this link. Check your default browser and try again."
            is Refused -> when (e.code) {
                "invite-used", "invite-full", "not-found", "invite-expired" -> "Ask for a fresh invite."
                "link-used" -> "This recovery link expired or was used."
                "username-taken" -> "Choose another username."
                "passkey-refused" -> "Passkey declined. Check the network and try again."
                "old-passkeys-off" -> "This network requires a shared Fatline account."
                else -> when (e.status) {
                    401, 403 -> "Access refused. Check your membership or sign in again."
                    429 -> "Network limit reached. Try again later."
                    400 -> "The network couldn’t accept that. Check the text and attachments."
                    else -> "Network request failed (HTTP ${e.status})."
                }
            }
            is IOException -> if (sending) "Connection interrupted. Refresh before resending."
                else "Couldn’t reach the network. Check your connection and try again."
            is androidx.credentials.exceptions.GetCredentialException,
            is androidx.credentials.exceptions.CreateCredentialException -> "Passkey unavailable or cancelled."
            else -> "Couldn’t verify that request. Check the address and try again."
        }
    }

    /** Synthetic state for tests. Nothing is stored or requested. */
    @androidx.annotation.VisibleForTesting
    internal fun show(
        api: Client, members: Home, shown: View,
        known: List<Membership> = listOf(Membership("", api.network.host, api.fid, members.name)),
    ) {
        networks = known
        selected = known.first()
        saved = true
        client = api
        home = members
        view = shown
    }

    fun start(raw: String?) = runAction(sending = false) {
        saved = true
        networks = io { directory.read() }
        val row = selected ?: networks.firstOrNull()
        if (raw?.startsWith("fatline://join?") == true) {
            beginAdd()
            receive(raw)
        } else if (row != null) open(row)
        else {
            saved = false
            if (raw != null) receive(raw)
        }
    }

    private fun beginAdd() {
        clearPrivateView()
        saved = false
        selected = null
    }

    fun addNetwork() {
        if (!busy && draft == null && story == null) beginAdd()
    }

    fun switchTo(row: Membership) = runAction(sending = false) {
        require(row in networks)
        open(row)
    }

    private suspend fun open(row: Membership) {
        clearPrivateView()
        selected = row
        saved = true
        val account = io { row.open(getApplication()) }
        networks = io { directory.select(row) }
        connect(account.first, account.second)
    }

    private fun alreadySaved(host: String) = networks.any { it.host == host }

    private fun checkNewHost(host: String) {
        require(!alreadySaved(host))
    }

    fun incoming(raw: String) {
        if (raw.startsWith("fatline://join?") && !busy && draft == null && story == null &&
            !waiting && destination == null && runCatching { Destination.parse(raw) }.isSuccess) {
            beginAdd()
            choose(raw)
            return
        }
        if (client != null || saved || busy) {
            notice = "Finish the current session before opening another link."
            return
        }
        runAction { receive(raw) }
    }

    private suspend fun receive(raw: String) {
        require(raw.length <= 20000)
        when {
            raw.startsWith("fatline://signedin?") -> {
                val current = requireNotNull(browserAttempt)
                // Reject unrelated callbacks without cancelling the user's genuine request.
                val account = io { current.finishBrowser(raw) }
                connect(account)
            }
            raw.startsWith("fatline://joined?") -> {
                val network = joinedNetwork(raw, requireNotNull(returnFromInvite))
                require(destination?.network === network && name != null)
                returnFromInvite = null
                // The user already confirmed this host. Drop the spent code and require a sign-in tap.
                val target = Destination(network)
                destination = target
                access = io { Access(target) }
                notice = "Back from your browser. Use the passkey you just saved to finish signing in."
            }
            raw.startsWith("fatline://join?") -> {
                require(destination == null && !waiting)
                choose(raw)
            }
            else -> error("Unsupported link")
        }
    }

    fun choose(raw: String) {
        if (busy && saved) return
        reset()
        destination = runCatching { Destination.parse(raw) }.getOrNull()
        if (destination?.network?.host?.let(::alreadySaved) == true) {
            destination = null
            notice = "Already saved. Select the network below to reopen it."
            return
        }
        if (destination == null) notice = "Enter a network like friends.example.org or paste an HTTPS invite."
    }

    fun reset() {
        destination = null
        name = null
        access = null
        browserAttempt = null
        returnFromInvite = null
        waiting = false
        notice = null
    }

    fun existingMember() = runAction {
        val target = Destination(requireNotNull(destination).network)
        reset()
        destination = target
        inspect(target)
    }

    fun check() = runAction { inspect(requireNotNull(destination)) }

    private suspend fun inspect(target: Destination) {
        val attempt = io { Access(target) }
        name = io { attempt.inspect() }
        access = attempt
    }

    fun openInvite(activity: Activity) = runAction {
        val target = requireNotNull(destination)
        require(name != null && !waiting)
        val url = "${target.network.origin}/i/${requireNotNull(target.invite)}?in=app"
        activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE))
        returnFromInvite = target.network
    }

    fun browser(activity: Activity) = runAction {
        val network = requireNotNull(destination).network
        require(name != null)
        val attempt = io { Access(Destination(network)).also { it.options() } }
        activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(attempt.browserUrl())).addCategory(Intent.CATEGORY_BROWSABLE))
        returnFromInvite = null
        browserAttempt = attempt
        waiting = true
    }

    fun native(activity: Activity, username: String?) = runAction {
        returnFromInvite = null
        browserAttempt = null
        waiting = false
        connect(passkey(activity, requireNotNull(access), username))
    }

    fun recover() = runAction { connect(io { requireNotNull(access).recover() }) }

    private suspend fun connect(account: Account, joined: Boolean = false) {
        if (selected == null) {
            checkNewHost(account.network.host)
            networks = io { directory.add(account) }
            selected = networks.first()
        }
        require(selected?.host == account.network.host && selected?.fid == account.fid)
        val api = Client(account)
        saved = true
        reset()
        client = api
        pictures = Pictures(api)
        if (!joined) io {
            api.join()
            vault.save(account, true)
        }
        bookmarks = io { vault.savedPosts(api) }
        verifyHome(api)
        val label = requireNotNull(home).name
        networks = io { directory.select(requireNotNull(selected), label) }
        selected = networks.first()
        load(View())
    }

    /** [cursor] continues [target], and without one this reads it from the start. */
    private suspend fun read(api: Client, target: View, cursor: String? = null): View {
        val (query, bookmarks) = query to bookmarks
        val more = cursor != null
        return look {
            when {
                target.thread != null -> target.copy(page = api.thread(target.thread, cursor))
                target.tab == Tab.FEED -> {
                    val result = api.timeline(!more && home?.stories == true, cursor)
                    target.copy(page = result.page, stories = if (more) target.stories else result.stories)
                }
                target.tab == Tab.ACTIVITY -> target.copy(page = api.activity(cursor))
                target.tab == Tab.LOBBY -> target.copy(lines = api.lobby())
                target.tab == Tab.MEMBERS -> target
                target.tab == Tab.SEARCH -> if (query.isBlank()) target else target.copy(page = api.search(query, cursor))
                target.tab == Tab.SAVED -> {
                    val offset = cursor?.toInt() ?: 0
                    val page = api.search("", saved = bookmarks.drop(offset).take(50))
                    target.copy(page = page.copy(next = (offset + 50).takeIf { it < bookmarks.size }?.toString()))
                }
                else -> target.copy(devices = api.devices())
            }
        }
    }

    private fun settled() {
        if (view.tab == Tab.FEED && view.thread == null) recent = view.page.items.map { it.post }
    }

    /** With [keep], posts already read stay below the newest ones, so nobody loses their place. */
    private suspend fun load(target: View, keep: Boolean = false) {
        val updated = read(requireNotNull(client), target)
        view = (if (!keep) updated else updated.copy(page = updated.page.plus(target.page))).copy(read = true)
        if (older != Older.LOADING) older = Older.READY
        settled()
        story = story?.let { old -> view.stories.find { it.ref == old.ref } }
    }

    var captureVerified by mutableStateOf(false)
        private set
    private var generation = 0
    private var foreground = true

    fun protect() {
        foreground = false
        generation++
        captureVerified = false
    }

    private suspend fun verifyHome(api: Client) {
        do {
            val attempt = generation
            val read = io { api.home() }
            if (client !== api) return
            home = read
            captureVerified = foreground && generation == attempt
            // Turned or reopened while that was read: what it allowed is from before, so ask again.
        } while (foreground && !captureVerified)
    }
    private var checking: Job? = null

    /** On screen again, or for the first time since the phone was turned. Nothing may be captured until this has passed. */
    fun revalidate() {
        foreground = true
        val api = client ?: return
        if (home == null || captureVerified) return
        checking?.cancel()
        checking = viewModelScope.launch {
            try { verifyHome(api) } catch (e: CancellationException) { throw e } catch (e: Exception) { if (client === api) failed(e) }
        }
    }

    var bookmarks by mutableStateOf<List<String>>(emptyList())
        private set
    var query by mutableStateOf("")
        private set
    var launchedAdmin by mutableStateOf(false)
        private set

    fun search(value: String) {
        if (busy) return
        query = value.trim()
        open(View(Tab.SEARCH))
    }

    fun bookmark(hash: String) = runAction {
        val updated = if (hash in bookmarks) bookmarks - hash else listOf(hash) + bookmarks
        io { vault.savePosts(requireNotNull(client), updated) }
        bookmarks = updated
        if (view.tab == Tab.SAVED && view.thread == null) load(View(Tab.SAVED))
    }

    fun manage(activity: Activity, reopen: Boolean = false) = runAction {
        val api = requireNotNull(client)
        require(captureVerified && home?.admin == true)
        val lifecycle = generation
        val intent = if (reopen) {
            require(launchedAdmin)
            verifyHome(api)
            require(captureVerified && home?.admin == true)
            Intent(Intent.ACTION_VIEW, Uri.parse("${api.network.origin}/admin/members"))
                .addCategory(Intent.CATEGORY_BROWSABLE)
        } else io { adminIntent(api.network, api.adminLink()) }
        if (foreground && lifecycle == generation && !activity.isFinishing && !activity.isDestroyed) {
            activity.startActivity(intent)
            launchedAdmin = true
        }
    }

    /** Home as it was left, for coming back to. */
    private var place: View? = null

    /** Shows where it goes at once and reads it there. Leaving before the answer arrives drops the answer. */
    private fun open(target: View, before: () -> Unit = {}) {
        if (busy) return
        before()
        view = target.copy(read = false)
        older = Older.READY
        reading { api -> show(read(api, view), view) }
    }

    /** Only the list it was read for takes an answer, though a like or a vote may have arrived in it meanwhile. */
    private fun show(updated: View, from: View) {
        if (view.list !== from.list) return
        view = updated.copy(read = true)
        if (older != Older.LOADING) older = Older.READY
        settled()
        story = story?.let { old -> view.stories.find { it.ref == old.ref } }
    }

    /** Reads again after something was sent. That it was sent stays true when this fails, so it never suggests sending it again. */
    private suspend fun reload(target: View, unseen: String, keep: Boolean = false) = try {
        load(target, keep)
    } catch (e: SessionUnavailable) { throw e } catch (_: IOException) { notice = unseen }

    fun select(tab: Tab) {
        if (busy) return
        val leaving = if (view.thread == null) view else under.firstOrNull()
        if (leaving?.tab == Tab.FEED && tab != Tab.FEED) place = leaving.takeIf { it.read }
        val back = place?.takeIf { tab == Tab.FEED && view.tab != Tab.FEED }
        if (tab == Tab.FEED) place = null
        under = emptyList()
        if (back == null) return open(View(tab))
        stopReading()
        view = back
        older = Older.READY
        // Further down there is a place to lose. At the top, what is new replaces this once it is here.
        if (!back.list.canScrollBackward) reading { api ->
            val updated = read(api, back)
            show(if (view.list.canScrollBackward) updated.copy(page = updated.page.plus(view.page)) else updated.copy(list = LazyListState()), back)
        }
    }

    fun thread(ref: Ref) {
        val from = view
        if (from.thread != ref) open(View(from.tab, thread = ref)) { under += from }
    }

    /** Back to the conversation or list this was opened from, as it was, with what was seen since. With [all], to the list. */
    fun closeThread(all: Boolean = false) {
        if (busy) return
        val seen = view.page.items.map { it.post }
        val from = if (all) under.firstOrNull() else under.lastOrNull()
        if (from == null) select(view.tab) else {
            stopReading()
            under = if (all) emptyList() else under.dropLast(1)
            view = seen.fold(from) { to, post -> to.copy(page = to.page.with(post)) }
        }
    }

    /**
     * Reads the next page under this one. The screen stays usable, and only this same list takes the answer:
     * not another tab, conversation, account or a fresh read.
     */
    fun older() {
        val api = client ?: return
        val from = view
        val cursor = from.page.next ?: return
        if (busy || loading || older == Older.LOADING) return
        older = Older.LOADING
        below = viewModelScope.launch(start = CoroutineStart.LAZY) {
            val mine = coroutineContext[Job]
            var then = Older.READY
            try {
                val next = read(api, from, cursor)
                if (client === api && view.list === from.list && view.page.next == cursor) {
                    val page = view.page.plus(next.page)
                    // A page with nothing to show doesn’t lead to another by itself.
                    if (page.items.size == view.page.items.size && page.events.size == view.page.events.size) then = Older.ASK
                    view = view.copy(page = page)
                    settled()
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (client === api && view.list === from.list) {
                    if (e is SessionUnavailable) failed(e) else then = Older.FAILED
                }
            } finally { if (below === mine || below == null) older = then }
        }.also { it.start() }
    }
    fun refresh() {
        if (busy) return
        reading { api ->
            val from = view
            verifyHome(api)
            show(read(api, from.copy(list = LazyListState())), from)
        }
    }

    var audience by mutableStateOf<List<String>?>(null)
    fun viewers(post: Post) = runAction {
        val result = io { requireNotNull(client).viewers(post) }
        if (story?.ref == post.ref) audience = result
    }

    fun show(post: Post?) {
        audience = null
        if (post == null) {
            story = null
            return
        }
        if (busy) return
        story = post
        if (!post.seen) runAction {
            io { requireNotNull(client).seen(post) }
            view = view.copy(stories = view.stories.map { if (it.ref == post.ref) it.copy(seen = true) else it })
        }
    }

    fun delete(post: Post) = runAction {
        io { requireNotNull(client).delete(post) }
        story = null
        place = null
        reload(View(view.tab), "Deleted. Couldn’t refresh, so it may still show.")
    }

    /** The feed’s posts, which say whom you talk with. */
    var recent by mutableStateOf<List<Post>>(emptyList())
        private set

    fun conversation(post: Post): List<Post> = if (view.thread != null) view.page.items.map { it.post }
        else view.page.stacks.find { stack -> stack.posts.any { it.ref == post.ref } }?.posts ?: listOf(post)

    private fun replace(post: Post) {
        view = view.copy(page = view.page.with(post), stories = view.stories.map { if (it.ref == post.ref) post else it })
        place = place?.let { it.copy(page = it.page.with(post)) }
        under = under.map { it.copy(page = it.page.with(post)) }
        if (story?.ref == post.ref) story = post
    }

    /** A tap that is still being sent, and the post as the network last had it. */
    private class Tap(val before: Post)
    private val taps = mutableMapOf<Ref, Tap>()

    /** Shows at once, then as the network has it. Only the last tap’s answer counts, and when nothing got through the post goes back. */
    private fun tap(post: Post, shown: Post, send: (Client) -> Unit) {
        val api = client ?: return
        if (busy) return
        val tap = Tap(taps[post.ref]?.before ?: post)
        taps[post.ref] = tap
        replace(shown)
        viewModelScope.launch {
            var problem: Exception? = null
            try { io { send(api) } } catch (e: CancellationException) { throw e } catch (e: Exception) { problem = e }
            val fresh = if (post.story || taps[post.ref] !== tap) null
                else try { io { api.post(post.ref.hash) } } catch (e: CancellationException) { throw e } catch (_: Exception) { null }
            if (client !== api) return@launch
            if (taps[post.ref] === tap) {
                taps -= post.ref
                if (fresh != null) replace(fresh) else if (problem != null) replace(tap.before)
            }
            problem?.let(::failed)
        }
    }

    fun like(post: Post) = tap(post, post.copy(liked = !post.liked, likes = maxOf(0, post.likes + if (post.liked) -1 else 1))) { it.like(post) }

    fun vote(post: Post, option: Int) {
        val poll = post.poll ?: return
        val fid = client?.fid ?: return
        if (poll.voted != option) tap(post, post.copy(poll = poll.voting(option, fid))) { it.vote(post, option) }
    }

    var voters by mutableStateOf<Pair<Post, List<Voter>?>?>(null)
    fun voters(post: Post) = runAction {
        voters = post to null
        try {
            val result = io { requireNotNull(client).voters(post) }
            if (voters?.first?.ref == post.ref) voters = post to result
        } finally { if (voters?.second == null) voters = null }
    }

    /** A link typed to a post here becomes a quote once that post checks out. Otherwise it stays a link. */
    suspend fun findQuote(draft: Draft, hash: String) {
        val api = client ?: return
        draft.finding = true
        try {
            val post = io { api.post(hash) }
            val link = draft.quotable(api.network)
            if (post == null) draft.unquotable += hash
            else if (link?.first?.hash == hash && draft.author == api.identity) {
                val (text, caret) = Links.removing(link.second, draft.text.text)
                draft.text = TextFieldValue(text, TextRange(caret))
                draft.quote = post
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            draft.unquotable += hash
        } finally { draft.finding = false }
    }

    private val reader = PageReader()
    private val reading = Semaphore(2)
    /** This phone reads the page itself, as the iPhone app does. Nothing about the account goes with it. */
    suspend fun readPage(draft: Draft, url: String): Preview {
        draft.page?.takeIf { it.url == url }?.let { return it }
        val page = reading.withPermit {
            withContext(Dispatchers.IO) {
                // An edited link’s page stops downloading.
                val card = reader.read(url) { isActive }
                val picture = card?.image?.let { reader.picture(it) { isActive } }
                Preview(url, card ?: LinkCard(url), picture?.let { runCatching { Photos.jpeg(it) }.getOrNull() })
            }
        }
        if (draft.link == url) draft.page = page
        return page
    }

    private val preparing = Semaphore(2)
    fun attach(draft: Draft, uris: List<Uri>, maximum: Int) {
        if (this.draft !== draft) return
        val known = draft.photos.map { it.uri }
        val added = uris.distinct().filter { it !in known }.map(::Attachment).take(maxOf(0, maximum - known.size))
        draft.photos += added
        prepare(draft, added)
    }

    private fun prepare(draft: Draft, photos: List<Attachment>) = photos.forEach { photo ->
        viewModelScope.launch {
            try {
                preparing.withPermit {
                    if (this@FatlineModel.draft !== draft || photo !in draft.photos) return@launch
                    photo.jpeg = withContext(Dispatchers.IO) { Photos.jpeg(getApplication<Application>().contentResolver, photo.uri) }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) { photo.failed = true }
        }
    }

    private fun sendPreviews(api: Client, draft: Draft, sent: Submission) {
        if (sent.links.isEmpty()) return
        // It may finish on its own network after a switch, but not once that account is gone from this phone.
        fun gone() = networks.none { it.host == api.network.host && it.fid == api.fid }
        viewModelScope.launch {
            try {
                val pages = sent.links.map { readPage(draft, it) }
                val pictures = pages.mapNotNull { page ->
                    val image = page.picture ?: return@mapNotNull null
                    if (gone()) return@launch
                    page.url to io { api.upload(image) }.substringAfterLast('/')
                }.toMap()
                if (gone()) return@launch
                if (io { api.sendPreviews(sent, pages.map { it.card }, pictures) }) {
                    val post = io { api.post(sent.ref.hash) }
                    if (post != null && client === api) replace(post)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) { /* The post is up. It shows its link without a card. */ }
        }
    }

    /**
     * A share that arrived while the app was busy, such as opening. It belongs to no account yet, so
     * opening one keeps it, and takeShare decides where it may go once that is done.
     */
    private var pending: Shared? = null
    /** A share waiting for someone to choose which network it goes to. */
    var sharing by mutableStateOf<Shared?>(null)
        private set

    fun share(item: Shared?) {
        if (item == null) {
            notice = "Fatline can share text, one link or one photo. This was something else."
            return
        }
        pending = item
        takeShare()
    }

    private fun takeShare() {
        val item = pending ?: return
        if (busy) return
        pending = null
        when {
            draft != null -> notice = "Finish or discard this post, then share again."
            destination != null || waiting -> notice = "Finish signing in, then share again."
            networks.isEmpty() -> if (notice == null) notice = "Open Fatline and sign in first, then share again."
            // Never assume: the network on screen may not be the one meant.
            networks.size > 1 || home == null -> sharing = item
            else -> begin(item)
        }
    }

    fun cancelShare() { sharing = null }

    fun shareTo(row: Membership) {
        val item = sharing ?: return
        if (busy || row !in networks) return
        sharing = null
        if (row == selected && home != null) begin(item) else runAction(sending = false) {
            try {
                open(row)
                begin(item)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // Nothing was sent. Offer the choice again beside what went wrong.
                sharing = item
                throw e
            }
        }
    }

    private fun begin(item: Shared) {
        if (item.photo != null && requireNotNull(home).pictures == 0) {
            notice = "Photos are off on ${requireNotNull(client).network.host}."
            return
        }
        story = null
        val shared = Draft(shared = item)
        draft = shared
        prepare(shared, shared.photos)
    }

    fun publish() = runAction {
        val value = requireNotNull(draft)
        val api = requireNotNull(client)
        require(value.author == api.identity)
        val content = value.content()
        val sent = try {
            val post = value.unsent?.takeIf { it.first == content }?.second ?: io {
                val images = content.photos.map { api.upload(requireNotNull(it.jpeg)) }
                if (content.options != null) api.preparePoll(content.text, content.options)
                else api.prepare(content.text, images, value.reply, value.story, content.quote, content.links, value.shared == null)
            }.also { value.unsent = content to it }
            io { api.submit(post) }
            post
        } catch (e: Refused) {
            // A server error may come after the post was saved. Any other refusal is final for these bytes.
            if (e.status < 500) value.unsent = null
            throw e
        } catch (e: SessionUnavailable) {
            throw e
        } catch (_: IOException) { throw Unconfirmed() }
        sendPreviews(api, value, sent)
        draft = null
        story = null
        under = emptyList()
        place = null
        val target = if (value.story || value.reply == null || value.reply.story) View() else view
        reload(target, "Posted. Couldn’t refresh, so it may not show yet.", keep = target === view && target.tab == Tab.FEED && target.thread == null)
    }
    /** What others said since, while the Lobby is open. False when it couldn’t be read, which is tried again and says nothing. */
    suspend fun listen(): Boolean {
        val api = client ?: return true
        val from = view
        if (busy || loading || from.tab != Tab.LOBBY || !from.read) return true
        val lines = try { look { api.lobby() } } catch (e: CancellationException) { throw e } catch (e: SessionUnavailable) {
            if (client === api) failed(e)
            return true
        } catch (_: Exception) { return false }
        if (client === api && view.list === from.list && lines != view.lines) view = view.copy(lines = lines)
        return true
    }

    fun chat(text: String, reply: Long?, sent: () -> Unit) = runAction {
        io { requireNotNull(client).chat(text.trim(), reply) }
        sent()
        reload(view, "Sent. Couldn’t refresh, so it may not show yet.")
    }
    fun mute(api: Client, member: Member) = runAction {
        require(api === client && home?.members?.get(member.fid) == member)
        io { api.setMuted(member.fid, !member.muted) }
        val tab = view.tab
        under = emptyList()
        place = null
        if (tab != Tab.ACCOUNT && tab != Tab.MEMBERS) view = View(tab)
        verifyHome(api)
        load(View(tab))
        notice = if (member.muted) "Unmuted @${member.username}." else "Muted @${member.username}."
    }

    fun report(api: Client, post: Post, note: String) = runAction {
        require(api === client && view.page.items.any { it.post.ref == post.ref })
        io { api.report(post, note) }
        notice = "Report sent to the admin of ${api.network.host}."
    }

    fun editProfile(api: Client, name: String, bio: String, done: () -> Unit) = runAction {
        require(api === client && view.tab == Tab.ACCOUNT)
        io { api.updateProfile(name, bio) }
        verifyHome(api)
        done()
        notice = "Profile saved on ${api.network.host}."
    }

    fun picture(api: Client, uri: Uri) = runAction {
        require(api === client && view.tab == Tab.ACCOUNT)
        val resolver = getApplication<Application>().contentResolver
        io { api.updatePicture(Photos.jpeg(resolver, uri)) }
        verifyHome(api)
        notice = "Picture updated on ${api.network.host}."
    }

    fun revoke(device: Device) = runAction {
        io { requireNotNull(client).revoke(device) }
        load(view)
    }
    fun signOut(local: Boolean = false) = runAction {
        val row = requireNotNull(selected)
        if (!local) io { requireNotNull(client).signOut() }
        clearPrivateView()
        networks = io { directory.remove(row) }
        selected = null
        saved = false
    }

    private fun clearPrivateView() {
        stopReading()
        screenId++
        captureVerified = false
        bookmarks = emptyList()
        query = ""
        launchedAdmin = false
        audience = null
        voters = null
        recent = emptyList()
        taps.clear()
        sharing = null
        pictures?.close()
        pictures = null
        under = emptyList()
        place = null
        client = null
        home = null
        view = View()
        draft = null
        story = null
        viewing = null
        typed = Typed()
        reset()
    }
}
