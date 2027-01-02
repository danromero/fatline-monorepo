package tech.fatline.android

import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.*
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import tech.fatline.core.*
import kotlin.math.abs

@Composable
internal fun Story(model: FatlineModel, home: Home, post: Post, clock: Long) {
    val live = model.view.stories.filter { (it.ends ?: 0) > clock }
    val index = live.indexOfFirst { it.ref == post.ref }
    if (index < 0) {
        LaunchedEffect(Unit) { model.show(null) }
        return
    }
    val client = requireNotNull(model.client)
    val mine = post.ref.fid == client.fid
    val member = home.members[post.ref.fid]
    val groups = live.groupBy { it.ref.fid }.values.toList()
    val person = groups.indexOfFirst { it.first().ref.fid == post.ref.fid }
    val group = groups[person]
    val position = group.indexOfFirst { it.ref == post.ref }
    val view = LocalView.current
    var paused by remember { mutableStateOf(false) }
    fun step(delta: Int) {
        model.show(live.getOrNull((index + delta).coerceAtLeast(0)))
    }
    fun personStep(delta: Int) {
        val target = groups.getOrNull(person + delta)
        if (target != null) model.show(target.firstOrNull { !it.seen } ?: target.first())
        else if (delta > 0) model.show(null)
    }
    fun reply() { if (!model.busy && !mine) model.draft = Draft(reply = post) }

    key(post.ref) {
        var held by remember { mutableStateOf(false) }
        var confirm by remember { mutableStateOf(false) }
        var progress by remember { mutableFloatStateOf(0f) }
        var retry by remember { mutableIntStateOf(0) }
        var failed by remember { mutableStateOf(false) }
        val url = post.images.firstOrNull()
        val photo by produceState<android.graphics.Bitmap?>(null, url, retry) {
            if (url != null) {
                failed = false
                value = withContext(Dispatchers.IO) { runCatching { Photos.fetch(client, url, 2048) }.getOrNull() }
                failed = value == null
            }
        }
        val running = (url == null || photo != null) && !paused && !held && !confirm &&
            !model.busy && model.audience == null && model.notice == null
        val advance by rememberUpdatedState { step(1) }
        LaunchedEffect(running) {
            if (!running) return@LaunchedEffect
            var last = withFrameNanos { it }
            while (progress < 1f) {
                val tick = withFrameNanos { it }
                if (view.hasWindowFocus()) progress += (tick - last).coerceAtMost(100_000_000L) / 5_000_000_000f
                last = tick
            }
            if (!model.busy && !held && !paused) advance()
        }
        MaterialTheme(colorScheme = darkColorScheme(primary = Color.White, surface = Color.Black)) {
            Surface(Modifier.fillMaxSize(), color = Color.Black, contentColor = Color.White) {
                Column(Modifier.safeDrawingPadding()) {
                    Row(Modifier.fillMaxWidth().padding(12.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        group.indices.forEach { i ->
                            LinearProgressIndicator(
                                progress = { if (i < position) 1f else if (i == position) progress.coerceIn(0f, 1f) else 0f },
                                modifier = Modifier.weight(1f).height(3.dp).clearAndSetSemantics {},
                                color = Color.White, trackColor = Color.DarkGray, gapSize = 0.dp, drawStopIndicator = {},
                            )
                        }
                    }
                    Row(Modifier.padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                        Avatar(client, member, 36)
                        Column(Modifier.weight(1f).padding(start = 10.dp)) {
                            Text("@" + (member?.username ?: "member"), maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text("${age(post.time)} · ${position + 1} of ${group.size}", color = Color.LightGray, fontSize = 13.sp)
                        }
                        TextButton({ paused = !paused }) { Text(if (paused) "Play" else "Pause") }
                        IconButton({ model.show(null) }) { Icon(Icons.Default.Close, "Close story") }
                    }
                    model.notice?.let { message ->
                        TextButton({ model.notice = null }) { Text("$message · Dismiss") }
                    }
                    Box(Modifier.fillMaxWidth().weight(1f).semantics {
                        contentDescription = if (url == null) "Story" else "Story photo"
                        customActions = listOf(
                            CustomAccessibilityAction("Previous story") { step(-1); true },
                            CustomAccessibilityAction("Next story") { step(1); true },
                        )
                    }.pointerInput(index, live.size) {
                        val threshold = 56.dp.toPx()
                        awaitEachGesture {
                            val down = awaitFirstDown()
                            held = true
                            try {
                                val up = waitForUpOrCancellation() ?: return@awaitEachGesture
                                val d = up.position - down.position
                                when {
                                    abs(d.y) > threshold && abs(d.y) > abs(d.x) ->
                                        if (d.y > 0) model.show(null) else reply()
                                    abs(d.x) > threshold -> personStep(if (d.x < 0) 1 else -1)
                                    d.getDistance() < viewConfiguration.touchSlop && up.uptimeMillis - down.uptimeMillis < 300 ->
                                        step(if (down.position.x < size.width / 3f) -1 else 1)
                                }
                            } finally { held = false }
                        }
                    }, contentAlignment = Alignment.Center) {
                        when {
                            photo != null -> Image(requireNotNull(photo).asImageBitmap(), null,
                                Modifier.fillMaxSize(), contentScale = ContentScale.Fit)
                            failed -> OutlinedButton({ retry++ }) { Text("Retry photo") }
                            url != null -> CircularProgressIndicator()
                            else -> Text(post.text, Modifier.padding(24.dp).verticalScroll(rememberScrollState()), fontSize = 26.sp, lineHeight = 34.sp)
                        }
                    }
                    if (url != null && post.text.isNotBlank()) {
                        Text(post.text, Modifier.fillMaxWidth().heightIn(max = 130.dp).verticalScroll(rememberScrollState())
                            .padding(16.dp), fontSize = 18.sp, lineHeight = 24.sp)
                    }
                    Row(Modifier.fillMaxWidth().padding(8.dp), verticalAlignment = Alignment.CenterVertically) {
                        if (mine) {
                            TextButton({ model.viewers(post) }, enabled = !model.busy) { Text("${post.views} views") }
                            IconButton({ confirm = true }, enabled = !model.busy) { Icon(Icons.Default.Delete, "Delete story") }
                        } else {
                            OutlinedButton({ reply() }, Modifier.weight(1f), enabled = !model.busy) { Text("Reply") }
                        }
                        Spacer(Modifier.weight(if (mine) 1f else 0.06f))
                        if (post.likes > 0) Text(post.likes.toString())
                        IconToggleButton(post.liked, { model.like(post) }, enabled = !model.busy) {
                            Icon(if (post.liked) Icons.Default.Favorite else Icons.Default.FavoriteBorder,
                                if (post.liked) "Unlike" else "Like", tint = if (post.liked) Color(0xFFFF7187) else Color.White)
                        }
                    }
                }
            }
            if (confirm) Confirm("Delete story?", "This removes the story for everyone.", "Delete",
                { confirm = false }) { model.delete(post) }
            model.audience?.let { people ->
                AlertDialog(onDismissRequest = { model.audience = null }, title = { Text("Story viewers") },
                    text = { Text(people.joinToString("\n").ifEmpty { "No views yet" }, Modifier.verticalScroll(rememberScrollState())) },
                    confirmButton = { TextButton({ model.audience = null }) { Text("Done") } })
            }
        }
    }
}
