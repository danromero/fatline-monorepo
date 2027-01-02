package tech.fatline.android

import android.content.ClipData
import android.content.ClipboardManager
import android.text.format.DateUtils
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import tech.fatline.core.*
import tech.fatline.core.Row as Shown
import androidx.compose.foundation.layout.Row

internal fun age(time: Long) = if (now() - time in 0..59) "Just now" else DateUtils.getRelativeTimeSpanString(
    time * 1000, System.currentTimeMillis(), DateUtils.MINUTE_IN_MILLIS,
    DateUtils.FORMAT_ABBREV_RELATIVE,
).toString()

@Composable
internal fun Picture(client: Client, url: String, description: String?, avatar: Boolean = false) {
    var failed by remember(url) { mutableStateOf(false) }
    val bitmap by produceState<android.graphics.Bitmap?>(null, client, url) {
        value = withContext(Dispatchers.IO) {
            runCatching { Photos.fetch(client, url, if (avatar) 160 else 1280) }.getOrNull()
        }
        failed = value == null
    }
    val image = bitmap
    if (image != null) Image(
        bitmap = image.asImageBitmap(), contentDescription = description,
        modifier = if (avatar) Modifier.fillMaxSize() else Modifier.fillMaxWidth().heightIn(max = 480.dp)
            .clip(RoundedCornerShape(14.dp)),
        contentScale = if (avatar) ContentScale.Crop else ContentScale.Fit,
    ) else if (!avatar) {
        Box(Modifier.fillMaxWidth().height(120.dp).background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(14.dp)),
            contentAlignment = Alignment.Center) { Quiet(if (failed) "Photo unavailable" else "Loading photo…") }
    }
}

@Composable
internal fun Avatar(client: Client, member: Member?, size: Int = 42) {
    Box(
        Modifier.size(size.dp).clip(CircleShape).background(MaterialTheme.colorScheme.secondaryContainer),
        contentAlignment = Alignment.Center,
    ) {
        Text(member?.username?.take(1)?.uppercase() ?: "?", color = MaterialTheme.colorScheme.onSecondaryContainer,
            fontWeight = FontWeight.Bold, fontSize = (size * 0.44).sp)
        member?.avatar?.let { Picture(client, it, null, true) }
    }
}

@Composable
internal fun MemberList(model: FatlineModel, home: Home) {
    var filter by remember { mutableStateOf("") }
    Column {
        OutlinedTextField(filter, { filter = it }, label = { Text("Find a member") },
            modifier = Modifier.fillMaxWidth().padding(12.dp), singleLine = true)
        val results = home.members.values.filter {
            it.username.contains(filter, true) || it.display.contains(filter, true)
        }.sortedBy { it.username }
        LazyColumn {
            if (results.isEmpty()) item { Quiet("No matching members", Modifier.padding(16.dp)) }
            items(results, key = { it.fid }) { person ->
                Row(Modifier.fillMaxWidth().padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                    Avatar(requireNotNull(model.client), person)
                    Column(Modifier.weight(1f).padding(start = 12.dp)) {
                        if (person.display.isNotBlank()) Text(person.display, fontWeight = FontWeight.SemiBold)
                        Quiet("@${person.username}")
                        if (person.bio.isNotBlank()) Quiet(person.bio)
                    }
                    if (person.fid != home.me.fid) CommunityMenu(model, person, null)
                }
            }
        }
    }
}

@Composable
internal fun PostSearch(model: FatlineModel, home: Home, clock: Long) {
    var input by remember { mutableStateOf(model.query) }
    Column {
        Row(Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(input, { input = it.take(256) }, label = { Text("Search posts") },
                singleLine = true, modifier = Modifier.weight(1f))
            TextButton({ model.search(input) }, enabled = input.isNotBlank() && !model.busy) { Text("Search") }
        }
        if (model.query.isNotBlank()) {
            Quiet("Results for “${model.query}”", Modifier.padding(horizontal = 16.dp))
            Feed(model, home, clock)
        }
    }
}

@Composable
internal fun Feed(model: FatlineModel, home: Home, clock: Long) {
    val view = model.view
    val client = requireNotNull(model.client)
    val items = view.page.items.filter { (it.post.ends ?: Long.MAX_VALUE) > clock }
    val opened = remember(view.thread) { mutableStateMapOf<Ref, Int>() }
    var whole by remember(view.thread) { mutableStateOf(false) }
    LazyColumn(Modifier.fillMaxSize()) {
        if (home.stories && view.tab == Tab.FEED && view.thread == null) item {
            LazyRow(Modifier.fillMaxWidth(), contentPadding = PaddingValues(horizontal = 12.dp, vertical = 12.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                item {
                    Column(
                        Modifier.width(76.dp).clickable(enabled = !model.busy) { model.draft = Draft(story = true) },
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Box(Modifier.size(54.dp).background(MaterialTheme.colorScheme.surfaceVariant, CircleShape),
                            contentAlignment = Alignment.Center) { Icon(Icons.Default.Add, null) }
                        Text("Add story", fontSize = 13.sp)
                    }
                }
                val groups = view.stories.filter { (it.ends ?: 0) > clock }.groupBy { it.ref.fid }
                items(groups.values.toList()) { stories ->
                    val member = home.members[stories.first().ref.fid]
                    val unseen = stories.firstOrNull { !it.seen }
                    Column(
                        Modifier.width(76.dp).clickable { model.show(unseen ?: stories.first()) },
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Box(Modifier.border(2.dp, if (unseen == null) MaterialTheme.colorScheme.outlineVariant
                            else MaterialTheme.colorScheme.secondary, CircleShape).padding(4.dp)) {
                            Avatar(client, member, 46)
                        }
                        Text(member?.username ?: "Member", fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
            HorizontalDivider()
        }
        if (view.page.hidden > 0) item {
            Quiet("${view.page.hidden} unavailable or unverified posts hidden.", Modifier.padding(16.dp))
        }
        if (items.isEmpty() && view.page.events.isEmpty() && !model.busy) item {
            Column(Modifier.fillMaxWidth().padding(32.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                Text(when (view.tab) {
                    Tab.ACTIVITY -> "All caught up"
                    Tab.SEARCH -> "No matching posts"
                    Tab.SAVED -> "No saved posts to show"
                    else -> "No posts here yet"
                }, fontSize = 20.sp)
                if (view.tab == Tab.FEED && view.thread == null) {
                    Spacer(Modifier.height(12.dp))
                    Button(onClick = { model.draft = Draft() }) { Text("Start a conversation") }
                }
            }
        }
        // A rule only ever goes between conversations. Inside one, the line says what answers what.
        fun rows(rows: List<Shown>) = items(rows) { row ->
            when (row) {
                is Shown.Item -> PostRow(model, home, row)
                is Shown.More -> Line(true, !row.open, {
                    if (view.thread == null) model.thread(row.under)
                    else if (row.open) opened.remove(row.under) else opened[row.under] = 1
                }, !model.busy) {
                    val text = if (row.open) "Hide replies" else if (row.count == 1) "1 reply" else "${row.count} replies"
                    if (!row.open) Faces(client, home, row.fids)
                    Quiet(text)
                }
                is Shown.NextPage -> Line(true, true, { opened[row.under] = (opened[row.under] ?: 1) + 1 }) { Quiet("Show more") }
                Shown.Earlier -> Line(true, true, { whole = true }) { Quiet("Show more") }
            }
        }
        val rule: () -> Unit = { item { HorizontalDivider() } }
        when {
            view.thread != null -> {
                val root = items.firstOrNull { !it.nested }?.post
                val shown = Conversation(root, items.filter { it.nested }.map { it.post }, view.thread, opened, whole)
                rows(shown.ancestors)
                shown.focus?.let { focus ->
                    rows(listOf(Shown.Item(focus, above = (shown.ancestors.lastOrNull() as? Shown.Item)?.below == true,
                        replyingTo = Shown.UNAVAILABLE.takeIf { focus.parent != null && shown.ancestors.none { row -> row is Shown.Item && row.post.ref == focus.parent } })))
                    rule()
                }
                shown.stacks.forEachIndexed { index, stack ->
                    if (index > 0) rule()
                    rows(stack)
                }
            }
            view.page.stacks.isNotEmpty() -> view.page.stacks.map { it.rows(clock) }.filter { it.isNotEmpty() }.forEach {
                rows(it)
                rule()
            }
            else -> (if (view.tab == Tab.ACTIVITY) view.page.activityRows(items) else items).forEach { entry ->
                item {
                    if (entry is Entry) PostRow(model, home, Shown.Item(entry.post), entry.label, entry.at)
                    else ActivityNotice(entry, home, client) {
                        model.select(if (entry is BrowserSignIn) Tab.ACCOUNT else Tab.MEMBERS)
                    }
                }
                rule()
            }
        }
        if (view.page.next != null) item {
            TextButton(model::more, Modifier.fillMaxWidth(), !model.busy) { Text("Show more") }
        }
        item { Spacer(Modifier.height(32.dp)) }
    }
    model.voters?.let { (post, voters) -> Voters(model, post, voters) }
}

private val gutter = 16.dp
private val face = 44.dp
private val above = 12.dp

/** The line between an answer and what it answers, down the middle of the avatars. */
@Composable
private fun Modifier.thread(before: Boolean, after: Boolean): Modifier {
    val color = MaterialTheme.colorScheme.outlineVariant
    return drawBehind {
        val middle = (gutter + face / 2).toPx()
        val x = if (layoutDirection == LayoutDirection.Rtl) size.width - middle else middle
        val gap = 4.dp.toPx()
        val top = above.toPx()
        if (before) drawLine(color, Offset(x, 0f), Offset(x, top - gap), 2.dp.toPx())
        if (after) drawLine(color, Offset(x, top + face.toPx() + gap), Offset(x, size.height), 2.dp.toPx())
    }
}

/** Faces and “3 replies”, or “Show more”, in the text column with the line running past. */
@Composable
private fun Line(line: Boolean, dotted: Boolean, open: () -> Unit, enabled: Boolean = true, content: @Composable RowScope.() -> Unit) {
    val color = MaterialTheme.colorScheme.outlineVariant
    Row(
        Modifier.fillMaxWidth().drawBehind {
            val middle = (gutter + face / 2).toPx()
            val x = if (layoutDirection == LayoutDirection.Rtl) size.width - middle else middle
            val dots = if (dotted) PathEffect.dashPathEffect(floatArrayOf(2.dp.toPx(), 4.dp.toPx())) else null
            if (line) drawLine(color, Offset(x, 0f), Offset(x, size.height), 2.dp.toPx(), pathEffect = dots)
        }.clickable(enabled = enabled, onClick = open).heightIn(min = 48.dp).padding(start = gutter + face + 12.dp, end = gutter),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp), content = content,
    )
}

/** Posts and replies look the same and line up. What joins them is the line, or “Replying to” where there is none. */
@Composable
internal fun PostRow(model: FatlineModel, home: Home, row: Shown.Item, label: String? = null, at: Long = row.post.time) {
    val client = requireNotNull(model.client)
    val post = row.post
    val open = !model.busy && model.view.thread != post.ref
    Row(
        Modifier.fillMaxWidth().thread(row.above, row.below).clickable(enabled = open) { model.thread(post.ref) }
            .padding(start = gutter, end = gutter, top = above, bottom = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Avatar(client, home.members[post.ref.fid], 44)
        Column(Modifier.weight(1f)) {
            label?.let { Quiet(it) }
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("@" + home.name(post.ref.fid), Modifier.weight(1f),
                    fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Quiet(age(at))
            }
            row.replyingTo?.let { Quiet(if (it == Shown.UNAVAILABLE) "Replying to an unavailable post" else "Replying to @${home.name(it)}") }
            if (post.storyReply) Quiet("Reply to a story")
            post.ends?.let { Quiet("Expires " + age(it)) }
            PostContent(model, home, post)
            row.run.forEach { PostContent(model, home, it, Modifier.padding(top = 12.dp)) }
            Actions(model, home, post, row.run)
        }
    }
}

private fun linked(text: String) = buildAnnotatedString {
    append(text)
    Links.find(text).filter { it.url.startsWith("https://") }.forEach {
        addLink(LinkAnnotation.Url(it.url, TextLinkStyles(SpanStyle(textDecoration = TextDecoration.Underline))), it.start, it.end)
    }
}

@Composable
private fun ActivityNotice(row: ActivityRow, home: Home, client: Client, open: () -> Unit) {
    Row(Modifier.fillMaxWidth().clickable(onClick = open).padding(16.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        when (row) {
            is Joined -> {
                val people = row.people
                Avatar(client, home.members[people.first().fid], 36)
                val names = when (people.size) {
                    1 -> "@${people.first().name}"
                    2 -> "@${people.first().name} and @${people.last().name}"
                    else -> "@${people.first().name} and ${people.size - 1} others"
                }
                Text("$names joined", Modifier.weight(1f), fontWeight = FontWeight.Medium)
            }
            is BrowserSignIn -> {
                Icon(Icons.Default.AccountCircle, null, Modifier.size(36.dp))
                Column(Modifier.weight(1f)) {
                    Text("${row.name} signed in", fontWeight = FontWeight.Medium)
                    Quiet(row.ended?.let { "Signed out ${age(it)}" } ?: "Review devices in Settings")
                }
            }
            else -> return
        }
        Quiet(age(row.at))
    }
}

@Composable
private fun PostContent(model: FatlineModel, home: Home, post: Post, modifier: Modifier = Modifier) = Column(modifier) {
    val client = requireNotNull(model.client)
    val browser = LocalUriHandler.current
    fun open(url: String) { runCatching { browser.openUri(url) }.onFailure { model.notice = "No browser could open this link." } }
    val text = Links.shown(post)
    if (text.isNotEmpty()) Text(remember(text) { linked(text) }, Modifier.padding(top = 4.dp), fontSize = 16.sp, lineHeight = 22.sp)
    post.poll?.let { PollBars(client, home, it, { option -> model.vote(post, option) }) { model.voters(post) } }
    post.images.forEachIndexed { index, url ->
        Spacer(Modifier.height(8.dp))
        Picture(client, url, "Photo ${index + 1} of ${post.images.size}")
    }
    post.quotes.forEach {
        Spacer(Modifier.height(8.dp))
        QuoteCard(client, home, it) { ref -> if (!model.busy) model.thread(ref) }
    }
    post.links.filter { it.hasPreview }.forEach { card ->
        Spacer(Modifier.height(8.dp))
        LinkCard(card, { open(card.url) }) { card.image?.let { Picture(client, it, null, true) } }
    }
    Links.loose(post).forEach { Quiet(it, Modifier.clickable { open(it) }.padding(top = 6.dp)) }
}

@Composable
private fun Actions(model: FatlineModel, home: Home, post: Post, run: List<Post>) {
    val mine = post.ref.fid == model.client?.fid
    var confirm by remember(post.ref) { mutableStateOf(false) }
    val clipboard = LocalContext.current.getSystemService(ClipboardManager::class.java)
    val quiet = MaterialTheme.colorScheme.onSurfaceVariant
    // A run’s own next post isn’t an answer to it, and a reply answers where the run ends.
    val replies = maxOf(0, post.replies + run.sumOf { it.replies } - run.size)
    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
        TextButton({ model.draft = Draft(reply = run.lastOrNull() ?: post) }, enabled = !model.busy,
            modifier = Modifier.defaultMinSize(minWidth = 1.dp), contentPadding = PaddingValues(end = 12.dp)) {
            Text(if (replies == 0) "Reply" else "Reply · $replies", Modifier.semantics {
                if (replies > 0) contentDescription = if (replies == 1) "Reply, 1 reply" else "Reply, $replies replies"
            }, color = quiet)
        }
        IconToggleButton(post.liked, { model.like(post) }, enabled = !model.busy) {
            Icon(if (post.liked) Icons.Default.Favorite else Icons.Default.FavoriteBorder,
                if (post.liked) "Unlike" else "Like", Modifier.size(20.dp),
                tint = if (post.liked) MaterialTheme.colorScheme.error else quiet)
        }
        if (post.likes > 0) Quiet(post.likes.toString())
        Spacer(Modifier.weight(1f))
        val author = home.members[post.ref.fid] ?: Member(post.ref.fid, home.name(post.ref.fid), null, "")
        CommunityMenu(model, author, post) { close ->
            DropdownMenuItem({ Text("Copy link") }, {
                close()
                model.client?.let { clipboard.setPrimaryClip(ClipData.newPlainText("Post link", "${it.network.origin}/p/${post.ref.hash}")) }
            })
            DropdownMenuItem({ Text(if (post.ref.hash in model.bookmarks) "Remove from saved" else "Save post") },
                { close(); model.bookmark(post.ref.hash) })
            if (mine) DropdownMenuItem({ Text("Delete", color = MaterialTheme.colorScheme.error) }, { close(); confirm = true })
        }
    }
    if (confirm) Confirm("Delete this post?", "Everyone will lose access to this post.", "Delete",
        { confirm = false }) { model.delete(post) }
}
