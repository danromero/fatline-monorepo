package tech.fatline.android

import android.content.ClipData
import android.content.ClipboardManager
import android.text.format.DateFormat
import android.text.format.DateUtils
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import android.content.res.Configuration
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Density
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlinx.coroutines.CancellationException
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.painter.Painter
import androidx.compose.ui.graphics.vector.rememberVectorPainter
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import kotlinx.coroutines.flow.collectLatest
import kotlin.math.roundToInt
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
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.drawscope.Stroke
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

/** As short as on the iPhone: “Now”, “5m”, “3h”, “2d”, then the day. */
internal fun shortAge(time: Long, now: Long = now()): String {
    val seconds = maxOf(0, now - time)
    return when {
        seconds < 60 -> "Now"
        seconds < 3600 -> "${seconds / 60}m"
        seconds < 86_400 -> "${seconds / 3600}h"
        seconds < 604_800 -> "${seconds / 86_400}d"
        else -> day("MMMd", time)
    }
}

/** Something like “Jan 1” or “6:42 PM”, in the order and words of this phone’s language. */
internal fun day(parts: String, time: Long): String = Locale.getDefault().let {
    SimpleDateFormat(DateFormat.getBestDateTimePattern(it, parts), it).format(Date(time * 1000))
}

/** Ages are worded by the minute, so they only need another look that often. */
internal val LocalMinute = compositionLocalOf { 0L }

@Composable
internal fun ago(time: Long): String {
    val minute = LocalMinute.current
    return remember(time, minute) { shortAge(time) }
}

/** A short age that is read out in full. */
@Composable
internal fun Ago(time: Long, before: String = "") {
    val minute = LocalMinute.current
    val full = remember(time, minute) { age(time) }
    Quiet(before + ago(time), Modifier.semantics { contentDescription = full })
}

internal val LocalPictures = compositionLocalOf<Pictures?> { null }
private val tallest = 480.dp
private const val FACE_PIXELS = 160
private const val OPAQUE = 0xFF shl 24
/** What a picture’s place is shaped like when the network didn’t say. As on the iPhone. */
private const val USUAL_RATIO = 4f / 3

/** Enough pixels on the long side to fill a picture’s place in a post, which is also what it is kept by. */
private fun pixels(config: Configuration, density: Density, ratio: Float): Int = with(density) {
    val column = (minOf(config.screenWidthDp, 680).dp - gutter * 2 - face - 12.dp).toPx()
    val width = minOf(column, tallest.toPx() * ratio)
    maxOf(width, width / ratio).roundToInt().coerceIn(1, 1600)
}

/** Draws at once when it is in memory. Otherwise it fades in over whatever is behind it, which never changes size. */
@Composable
private fun Picture(client: Client, url: String, description: String?, pixels: Int, scale: ContentScale, failed: () -> Unit = {}) {
    val kept = LocalPictures.current?.takeIf { it.client === client }
    val name = url.substringBefore('?')
    var image by remember(kept, name, pixels) { mutableStateOf(kept?.held(url, pixels)?.asImageBitmap()) }
    LaunchedEffect(kept, url, pixels) {
        if (image == null) try {
            image = (kept?.load(url, pixels) ?: withContext(Dispatchers.IO) { Photos.fetch(client, url, pixels) }).asImageBitmap()
        } catch (e: CancellationException) { throw e } catch (_: Exception) { failed() }
    }
    val shown by animateFloatAsState(if (image == null) 0f else 1f, tween(200), label = "picture")
    image?.let { Image(it, description, Modifier.fillMaxSize().graphicsLayer { alpha = shown }, contentScale = scale) }
}

/** A post’s photo. Its place has the photo’s own shape from the start, so nothing under it moves. */
@Composable
internal fun Photo(client: Client, url: String, description: String, ratio: Float?) {
    val shape = ratio ?: USUAL_RATIO
    val config = LocalConfiguration.current
    val density = LocalDensity.current
    val pixels = remember(config, density, shape) { pixels(config, density, shape) }
    var failed by remember(url) { mutableStateOf(false) }
    Box(
        Modifier.layout { content, limits ->
            val width = minOf(limits.maxWidth, (tallest.toPx() * shape).roundToInt()).coerceAtLeast(1)
            val height = (width / shape).roundToInt().coerceAtLeast(1)
            val placed = content.measure(Constraints.fixed(width, height))
            layout(width, height) { placed.place(0, 0) }
        }.clip(RoundedCornerShape(14.dp)).background(MaterialTheme.colorScheme.surfaceVariant),
        contentAlignment = Alignment.Center,
    ) {
        if (failed) Quiet("Photo unavailable")
        Picture(client, url, description, pixels, ContentScale.Fit) { failed = true }
    }
}

@Composable
internal fun Avatar(client: Client, member: Member?, size: Int = 42) {
    val picture = remember(member?.username) { member?.let { GeneratedPicture(it.username) } }
    // So a white photo keeps its edge.
    val ring = MaterialTheme.colorScheme.onBackground.copy(alpha = if (isSystemInDarkTheme()) 0.1f else 0.18f)
    Box(
        Modifier.size(size.dp).clip(CircleShape).background(
            if (picture == null) Brush.linearGradient(List(2) { MaterialTheme.colorScheme.surfaceVariant })
            else Brush.linearGradient(listOf(Color(picture.start or OPAQUE), Color(picture.end or OPAQUE))),
        ).drawWithContent { drawContent(); drawCircle(ring, this.size.minDimension / 2 - 0.5f, style = Stroke(1f)) },
        contentAlignment = Alignment.Center,
    ) {
        // Part of a picture, so it doesn’t grow with the text size.
        val letter = with(LocalDensity.current) { (size * 0.42f).dp.toSp() }
        Text(picture?.letter ?: "?", Modifier.clearAndSetSemantics {}, color = if (picture == null) MaterialTheme.colorScheme.onSurfaceVariant else Color(0xFFFDFBF7),
            fontWeight = FontWeight.SemiBold, fontSize = letter, lineHeight = letter)
        member?.avatar?.let { Picture(client, it, null, FACE_PIXELS, ContentScale.Crop) }
    }
}

@Composable
internal fun MemberList(model: FatlineModel, home: Home) {
    val typed = model.typed
    val filter = typed.member
    Column {
        SearchField(filter, { typed.member = it }, "Find a member", Modifier.fillMaxWidth().padding(12.dp))
        val results = home.members.values.filter {
            it.username.contains(filter, true) || it.display.contains(filter, true)
        }.sortedBy { it.username }
        LazyColumn {
            if (results.isEmpty()) item { Quiet("No matching members", Modifier.padding(16.dp)) }
            items(results, key = { it.fid }) { person ->
                Row(Modifier.fillMaxWidth().heightIn(min = 60.dp).padding(start = 16.dp, end = 4.dp, top = 8.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Avatar(requireNotNull(model.client), person, 44)
                    Column(Modifier.weight(1f).padding(start = 12.dp)) {
                        Text(person.display.ifBlank { person.username }, fontWeight = FontWeight.SemiBold)
                        if (person.display.isNotBlank()) Quiet("@${person.username}")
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
    val typed = model.typed
    val input = typed.search ?: model.query
    val keyboard = LocalSoftwareKeyboardController.current
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { if (model.query.isBlank()) focus.requestFocus() }
    Column {
        SearchField(input, { typed.search = it.take(256) }, "Search posts", Modifier.fillMaxWidth().padding(12.dp).focusRequester(focus)) {
            if (input.isNotBlank() && !model.busy) {
                keyboard?.hide()
                model.search(input)
            }
        }
        if (model.query.isNotBlank()) {
            Quiet("Results for “${model.query}”", Modifier.padding(horizontal = 16.dp))
            Feed(model, home, clock)
        }
    }
}

@Composable
private fun SearchField(text: String, change: (String) -> Unit, hint: String, modifier: Modifier, go: () -> Unit = {}) = TextField(
    text, change, modifier, singleLine = true, shape = CircleShape, placeholder = { Text(hint) },
    leadingIcon = { Icon(Icons.Default.Search, null) },
    trailingIcon = { if (text.isNotEmpty()) IconButton({ change("") }) { Icon(Icons.Default.Close, "Clear") } },
    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search), keyboardActions = KeyboardActions(onSearch = { go() }),
    colors = TextFieldDefaults.colors(focusedIndicatorColor = Color.Transparent, unfocusedIndicatorColor = Color.Transparent,
        focusedContainerColor = MaterialTheme.colorScheme.surfaceVariant, unfocusedContainerColor = MaterialTheme.colorScheme.surfaceVariant),
)

/** One line of a list. Its [key] names what it shows and never where it is, so a page added below moves nothing. */
private class Placed(val key: String, val type: String, val row: Any? = null)

private fun key(row: Shown) = when (row) {
    is Shown.Item -> "post ${row.post.ref.fid} ${row.post.ref.hash}"
    is Shown.More -> "replies ${row.under.hash}"
    is Shown.NextPage -> "next ${row.under.hash}"
    Shown.Earlier -> "earlier"
}

private fun posts(row: Any?) = when (row) {
    is Shown.Item -> listOf(row.post) + row.run
    is Entry -> listOf(row.post)
    else -> emptyList()
}

/** A rule only ever goes between conversations. Inside one, the line says what answers what. */
private fun place(view: View, items: List<Entry>, clock: Long, opened: Map<Ref, Int>, whole: Boolean): List<Placed> = buildList {
    // The list stops the app over a repeated key, and a network could send a post twice.
    val used = mutableSetOf<String>()
    fun put(key: String, type: String, row: Any? = null) {
        var name = key
        var copy = 2
        while (!used.add(name)) name = "$key ${copy++}"
        add(Placed(name, type, row))
    }
    fun type(row: Any?) = posts(row).firstOrNull()?.let { if (it.images.isEmpty()) "post" else "photo" } ?: "line"
    fun rows(rows: List<Shown>, of: String = "") = rows.forEach { put(of + key(it), type(it), it) }
    fun rule() = put("rule after ${last().key}", "rule")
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
        view.page.stacks.isNotEmpty() -> view.page.stacks.forEach { stack ->
            val rows = stack.rows(clock)
            if (rows.isNotEmpty()) {
                rows(rows, "${stack.id.hash} ")
                rule()
            }
        }
        else -> (if (view.tab == Tab.ACTIVITY) view.page.activityRows(items) else items).forEach { entry ->
            put(when (entry) {
                is Entry -> "post ${entry.post.ref.fid} ${entry.post.ref.hash} ${entry.label}"
                is Joined -> "joined ${entry.people.first().fid} ${entry.at}"
                else -> "event ${entry.at}"
            }, type(entry), entry)
            rule()
        }
    }
}

/** Lines left below the screen when the next page is read: about half a page, or a few hard flicks. */
private const val LINES_AHEAD = 60
/** As on the iPhone: a few conversations’ pictures, one at a time. */
private const val PICTURES_AHEAD = 12

@Composable
internal fun Feed(model: FatlineModel, home: Home, clock: Long) {
    val view = model.view
    val client = requireNotNull(model.client)
    val opened = view.opened
    var whole by view.whole
    // The clock ticks every second. Only something expiring changes what is here.
    val ended = view.page.items.count { (it.post.ends ?: Long.MAX_VALUE) <= clock }
    val endedStories = view.stories.count { (it.ends ?: 0) <= clock }
    val items = remember(view.page, ended) { view.page.items.filter { (it.post.ends ?: Long.MAX_VALUE) > clock } }
    val rings = remember(view.stories, endedStories) {
        view.stories.filter { (it.ends ?: 0) > clock }.groupBy { it.ref.fid }.values.toList()
    }
    val pages = opened.toMap()
    val lines = remember(view.page, view.thread, view.tab, ended, pages, whole) { place(view, items, clock, pages, whole) }
    val stories = home.stories && view.tab == Tab.FEED && view.thread == null
    val before = (if (stories) 1 else 0) + if (view.page.hidden > 0) 1 else 0
    // Replies come in an order of their own, so a conversation still asks.
    val automatic = view.thread == null
    LaunchedEffect(view.list, lines, before, automatic) {
        if (automatic) snapshotFlow {
            val last = view.list.layoutInfo.visibleItemsInfo.lastOrNull()?.index
            last != null && lines.size - (last - before) < LINES_AHEAD && !model.busy && !model.loading && model.older == Older.READY
        }.collect { if (it) model.older() }
    }
    val pictures = LocalPictures.current
    val config = LocalConfiguration.current
    val density = LocalDensity.current
    LaunchedEffect(view.list, lines, before, pictures, config, density) {
        if (pictures != null) snapshotFlow { view.list.layoutInfo.visibleItemsInfo.lastOrNull()?.index }.collectLatest { last ->
            if (last == null) return@collectLatest
            lines.drop(maxOf(0, last - before + 1)).take(PICTURES_AHEAD).flatMap { posts(it.row) }.flatMap { post ->
                listOfNotNull(home.members[post.ref.fid]?.avatar?.let { it to FACE_PIXELS }) +
                    post.images.map { it to pixels(config, density, post.ratios[it] ?: USUAL_RATIO) }
            }.distinct().take(PICTURES_AHEAD).forEach { (url, size) ->
                try { pictures.load(url, size) } catch (e: CancellationException) { throw e } catch (_: Exception) { /* Its row says so. */ }
            }
        }
    }
    CompositionLocalProvider(LocalMinute provides clock / 60) {
    LazyColumn(Modifier.fillMaxSize(), view.list) {
        if (stories) item("stories", "stories") {
            LazyRow(Modifier.fillMaxWidth(), contentPadding = PaddingValues(horizontal = 12.dp, vertical = 12.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                val mine = rings.firstOrNull { it.first().ref.fid == home.me.fid }
                item("you") {
                    val add = { model.draft = Draft(story = true) }
                    Box {
                        Ring(client, home.me, "You", mine?.any { !it.seen }, if (mine == null) "Add to your story" else "Your story") {
                            if (mine == null) add() else model.show(mine.firstOrNull { !it.seen } ?: mine.first())
                        }
                        // The corner adds another when there is one to watch.
                        Box(Modifier.padding(start = 39.dp, top = 27.dp).size(30.dp).then(if (mine == null) Modifier.clearAndSetSemantics {}
                            else Modifier.clip(CircleShape).clickable(onClickLabel = "Add to your story", role = Role.Button, onClick = add)),
                            contentAlignment = Alignment.Center) {
                            Icon(Icons.Default.Add, if (mine == null) null else "Add to your story", Modifier.size(22.dp)
                                .background(MaterialTheme.colorScheme.background, CircleShape).padding(2.dp)
                                .background(MaterialTheme.colorScheme.primary, CircleShape).padding(2.dp), tint = MaterialTheme.colorScheme.onPrimary)
                        }
                    }
                }
                items(rings.filter { it !== mine }, key = { it.first().ref.fid }) { stories ->
                    val name = home.members[stories.first().ref.fid]?.username ?: "Member"
                    val unseen = stories.firstOrNull { !it.seen }
                    Ring(client, home.members[stories.first().ref.fid], name, unseen != null, "$name’s story" + if (unseen == null) ", seen" else "") {
                        model.show(unseen ?: stories.first())
                    }
                }
            }
            HorizontalDivider()
        }
        if (view.page.hidden > 0) item("hidden", "hidden") {
            Quiet("${view.page.hidden} unavailable or unverified posts hidden.", Modifier.padding(16.dp))
        }
        if (!view.read) item("reading", "empty") {
            Box(Modifier.fillMaxWidth().padding(40.dp), contentAlignment = Alignment.Center) {
                if (model.loading) CircularProgressIndicator(Modifier.size(28.dp).semantics { contentDescription = "Loading" }, strokeWidth = 2.5.dp)
                else Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Text("Couldn’t load this", fontSize = 20.sp)
                    OutlinedButton(model::refresh, Modifier.padding(top = 12.dp)) { Text("Try again") }
                }
            }
        } else if (items.isEmpty() && view.page.events.isEmpty() && !model.busy && !model.loading) item("empty", "empty") {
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
        items(lines, { it.key }, { it.type }) { line ->
            when (val row = line.row) {
                null -> HorizontalDivider()
                is Shown.Item -> PostRow(model, home, row, thread = view.thread)
                is Shown.More -> Line(true, !row.open, {
                    if (view.thread == null) model.thread(row.under)
                    else if (row.open) opened.remove(row.under) else opened[row.under] = 1
                }, !model.busy) {
                    val text = if (row.open) "Hide replies" else if (row.count == 1) "1 reply" else "${row.count} replies"
                    Faces(client, home, row.fids, 2.dp)
                    Text(text, fontWeight = FontWeight.SemiBold)
                }
                is Shown.NextPage -> Line(true, true, { opened[row.under] = (opened[row.under] ?: 1) + 1 }) { Quiet("Show more") }
                Shown.Earlier -> Line(true, true, { whole = true }) { Quiet("Show more") }
                is Entry -> PostRow(model, home, remember(row) { Shown.Item(row.post) }, row.label, row.at)
                is ActivityRow -> ActivityNotice(row, home, client) {
                    model.select(if (row is BrowserSignIn) Tab.ACCOUNT else Tab.MEMBERS)
                }
            }
        }
        if (view.page.next != null) item("older", "older") {
            Box(Modifier.fillMaxWidth().height(56.dp), contentAlignment = Alignment.Center) {
                val state = model.older
                if (state == Older.LOADING || (automatic && state == Older.READY)) {
                    CircularProgressIndicator(Modifier.size(22.dp).semantics { contentDescription = "Loading more posts" }, strokeWidth = 2.dp)
                } else TextButton(model::older, Modifier.fillMaxWidth(), !model.busy) {
                    Text(if (state == Older.FAILED) "Couldn’t load more. Try again" else "Show more")
                }
            }
        }
        // Room to scroll the last post clear of New post.
        item("end", "end") { Spacer(Modifier.height(88.dp)) }
    }
    }
    model.voters?.let { (post, voters) -> Voters(model, post, voters) }
}

/** A face in the stories row. [unseen] is null for you without a story, which has no ring. */
@Composable
private fun Ring(client: Client, member: Member?, name: String, unseen: Boolean?, description: String, tap: () -> Unit) = Column(
    Modifier.width(76.dp).clip(RoundedCornerShape(12.dp)).clickable(role = Role.Button, onClick = tap)
        .clearAndSetSemantics { contentDescription = description; onClick { tap(); true } },
    horizontalAlignment = Alignment.CenterHorizontally,
) {
    Box(Modifier.border(2.dp, when (unseen) {
        null -> Color.Transparent
        true -> MaterialTheme.colorScheme.secondary
        false -> MaterialTheme.colorScheme.outlineVariant
    }, CircleShape).padding(4.dp)) { Avatar(client, member, 48) }
    Text(name, Modifier.padding(top = 2.dp), fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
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
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun PostRow(model: FatlineModel, home: Home, row: Shown.Item, label: String? = null, at: Long = row.post.time, thread: Ref? = null) {
    val client = requireNotNull(model.client)
    val post = row.post
    val menu = remember(post.ref) { mutableStateOf(false) }
    val opened = thread == post.ref
    val about = @Composable {
        row.replyingTo?.let { Quiet(if (it == Shown.UNAVAILABLE) "Replying to an unavailable post" else "Replying to ${home.name(it)}") }
        if (post.storyReply) Quiet("Reply to a story")
        post.ends?.let { Quiet("Expires " + age(it)) }
    }
    val name = @Composable { modifier: Modifier ->
        Text(home.name(post.ref.fid), modifier, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
    if (opened) Column(Modifier.fillMaxWidth().thread(row.above, false).padding(start = gutter, end = gutter, top = above)) {
        // The post this screen is about has the whole width, and says exactly when.
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Avatar(client, home.members[post.ref.fid], 44)
            Column(Modifier.weight(1f)) { name(Modifier); about() }
        }
        Spacer(Modifier.height(8.dp))
        PostContent(model, home, post)
        row.run.forEach { PostContent(model, home, it, Modifier.padding(top = 12.dp)) }
        Quiet(remember(at) { "${day("jmm", at)} · ${day("yMMMd", at)}" }, Modifier.padding(top = 10.dp))
        Actions(model, home, post, row.run, menu)
    } else Row(
        Modifier.fillMaxWidth().thread(row.above, row.below).combinedClickable(enabled = !model.busy, onLongClickLabel = "More",
            onLongClick = { menu.value = true }) { model.thread(post.ref) }
            .padding(start = gutter, end = gutter, top = above),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Avatar(client, home.members[post.ref.fid], 44)
        Column(Modifier.weight(1f)) {
            label?.let { Quiet(it) }
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                name(Modifier.weight(1f))
                Ago(at)
            }
            about()
            PostContent(model, home, post)
            row.run.forEach { PostContent(model, home, it, Modifier.padding(top = 12.dp)) }
            Actions(model, home, post, row.run, menu)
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
                    1 -> people.first().name
                    2 -> "${people.first().name} and ${people.last().name}"
                    else -> "${people.first().name} and ${people.size - 1} others"
                }
                Text("$names joined", Modifier.weight(1f), fontWeight = FontWeight.Medium)
            }
            is BrowserSignIn -> {
                Icon(Icons.Default.AccountCircle, null, Modifier.size(36.dp))
                Column(Modifier.weight(1f)) {
                    Text("${row.name} signed in", fontWeight = FontWeight.Medium)
                    Quiet(row.ended?.let { "Signed out ${ago(it)}" } ?: "Review devices in Settings")
                }
            }
            else -> return
        }
        Ago(row.at)
    }
}

@Composable
private fun PostContent(model: FatlineModel, home: Home, post: Post, modifier: Modifier = Modifier) = Column(modifier) {
    val client = requireNotNull(model.client)
    val browser = LocalUriHandler.current
    fun open(url: String) { runCatching { browser.openUri(url) }.onFailure { model.notice = "No browser could open this link." } }
    val text = remember(post) { Links.shown(post) }
    if (text.isNotEmpty()) Text(remember(text) { linked(text) }, Modifier.padding(top = 4.dp), fontSize = 16.sp, lineHeight = 22.sp)
    post.poll?.let { PollBars(client, home, it, { option -> model.vote(post, option) }) { model.voters(post) } }
    post.images.forEachIndexed { index, url ->
        Spacer(Modifier.height(8.dp))
        Box(Modifier.clickable(onClickLabel = "Open photo") { model.viewing = Viewing(post.images, index) }) {
            Photo(client, url, "Photo ${index + 1} of ${post.images.size}", post.ratios[url])
        }
    }
    post.quotes.forEach {
        Spacer(Modifier.height(8.dp))
        QuoteCard(client, home, it) { ref -> if (!model.busy) model.thread(ref) }
    }
    post.links.filter { it.hasPreview }.forEach { card ->
        Spacer(Modifier.height(8.dp))
        LinkCard(card, { open(card.url) }) {
            card.image?.let {
                val config = LocalConfiguration.current
                val density = LocalDensity.current
                Picture(client, it, null, if (card.wide) pixels(config, density, 1.91f) else FACE_PIXELS * 2, ContentScale.Crop)
            }
        }
    }
    remember(post) { Links.loose(post) }.forEach { Quiet(it, Modifier.clickable { open(it) }.padding(top = 6.dp)) }
}

/** An icon and its count, which is hidden at none. The icon starts on the text’s edge; the touch area reaches past it. */
@Composable
private fun Action(icon: Painter, name: String, count: Int = 0, counted: String? = null, tint: Color, enabled: Boolean, tap: () -> Unit) = Row(
    Modifier.clip(CircleShape).clickable(enabled, role = Role.Button, onClick = tap)
        .semantics(mergeDescendants = true) { contentDescription = name; counted?.let { stateDescription = it } }
        .heightIn(min = 44.dp).widthIn(min = 48.dp).padding(horizontal = 12.dp),
    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp),
) {
    Icon(icon, null, Modifier.size(20.dp), tint = tint)
    if (count > 0) Text("$count", Modifier.clearAndSetSemantics {}, color = tint, fontSize = 13.sp)
}

@Composable
private fun Actions(model: FatlineModel, home: Home, post: Post, run: List<Post>, menu: MutableState<Boolean>) {
    val mine = post.ref.fid == model.client?.fid
    var confirm by remember(post.ref) { mutableStateOf(false) }
    val clipboard = LocalContext.current.getSystemService(ClipboardManager::class.java)
    val touch = LocalHapticFeedback.current
    val quiet = MaterialTheme.colorScheme.onSurfaceVariant
    // A run’s own next post isn’t an answer to it, and a reply answers where the run ends.
    val replies = maxOf(0, post.replies + run.sumOf { it.replies } - run.size)
    val kept = post.ref.hash in model.bookmarks
    Row(Modifier.fillMaxWidth().offset(x = (-12).dp), verticalAlignment = Alignment.CenterVertically) {
        Action(painterResource(R.drawable.bubble), "Reply", replies, if (replies == 1) "1 reply" else "$replies replies", quiet, !model.busy) {
            model.draft = Draft(reply = run.lastOrNull() ?: post)
        }
        Action(rememberVectorPainter(if (post.liked) Icons.Default.Favorite else Icons.Default.FavoriteBorder), if (post.liked) "Unlike" else "Like",
            post.likes, if (post.likes == 1) "1 like" else "${post.likes} likes", if (post.liked) MaterialTheme.colorScheme.error else quiet, !model.busy) {
            touch.performHapticFeedback(if (post.liked) HapticFeedbackType.ToggleOff else HapticFeedbackType.ToggleOn)
            model.like(post)
        }
        Spacer(Modifier.weight(1f))
        Box(Modifier.offset(x = 24.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Action(painterResource(if (kept) R.drawable.bookmarked else R.drawable.bookmark), if (kept) "Remove from saved" else "Save post",
                    tint = if (kept) MaterialTheme.colorScheme.secondary else quiet, enabled = !model.busy) { model.bookmark(post.ref.hash) }
                val author = home.members[post.ref.fid] ?: Member(post.ref.fid, home.name(post.ref.fid), null, "")
                CommunityMenu(model, author, post, menu) { close ->
                    DropdownMenuItem({ Text("Copy link") }, {
                        close()
                        model.client?.let { clipboard.setPrimaryClip(ClipData.newPlainText("Post link", "${it.network.origin}/p/${post.ref.hash}")) }
                    })
                    if (mine) DropdownMenuItem({ Text("Delete", color = MaterialTheme.colorScheme.error) }, { close(); confirm = true })
                }
            }
        }
    }
    if (confirm) Confirm("Delete this post?", "Everyone will lose access to this post.", "Delete",
        { confirm = false }) { model.delete(post) }
}
