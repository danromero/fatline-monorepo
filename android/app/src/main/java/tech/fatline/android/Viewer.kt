package tech.fatline.android

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChanged
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlin.math.abs
import tech.fatline.core.Client

/** A post’s photos, opened from one of them. */
internal data class Viewing(val photos: List<String>, val index: Int)

/**
 * A post’s photos over black: swipe between them, pinch or double-tap to zoom, tap to hide the button, swipe up or down to close.
 * It is drawn in the app’s own window, so the network’s screenshot rule covers it like everything else.
 */
@Composable
internal fun Viewer(client: Client, viewing: Viewing, close: () -> Unit) {
    val pager = rememberPagerState(viewing.index) { viewing.photos.size }
    var bare by remember { mutableStateOf(false) }
    var drag by remember { mutableFloatStateOf(0f) }
    MaterialTheme(colorScheme = darkColorScheme(primary = Color.White, surface = Color.Black)) {
        Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = (1f - abs(drag) / 1600f).coerceIn(0.4f, 1f)))) {
            HorizontalPager(pager, Modifier.fillMaxSize(), key = { viewing.photos[it].substringBefore('?') + it }) { page ->
                Page(client, viewing.photos[page], "Photo ${page + 1} of ${viewing.photos.size}", page == pager.currentPage,
                    { bare = !bare }, { drag = it }, close)
            }
            if (!bare) Row(Modifier.safeDrawingPadding().fillMaxWidth().padding(8.dp), verticalAlignment = Alignment.CenterVertically) {
                FilledIconButton(close, colors = IconButtonDefaults.filledIconButtonColors(Color.Black.copy(alpha = 0.5f), Color.White)) {
                    Icon(Icons.Default.Close, "Close photo")
                }
                if (viewing.photos.size > 1) Text("${pager.currentPage + 1} of ${viewing.photos.size}", Modifier.padding(start = 8.dp)
                    .background(Color.Black.copy(alpha = 0.5f), androidx.compose.foundation.shape.CircleShape)
                    .padding(horizontal = 12.dp, vertical = 6.dp).clearAndSetSemantics {}, color = Color.White)
            }
        }
    }
}

@Composable
private fun Page(client: Client, url: String, description: String, current: Boolean, tap: () -> Unit, dragged: (Float) -> Unit, close: () -> Unit) {
    var retry by remember { mutableIntStateOf(0) }
    var failed by remember { mutableStateOf(false) }
    var photo by remember { mutableStateOf<android.graphics.Bitmap?>(null) }
    // Not kept with the feed’s: one of these is as large as a dozen of those, and it goes when the viewer does.
    LaunchedEffect(url, retry) {
        failed = false
        try { photo = Photos.view(client, url) } catch (e: CancellationException) { throw e } catch (_: Exception) { failed = true }
    }
    var scale by remember { mutableFloatStateOf(1f) }
    var offset by remember { mutableStateOf(Offset.Zero) }
    var fall by remember { mutableFloatStateOf(0f) }
    LaunchedEffect(current) { if (!current) { scale = 1f; offset = Offset.Zero } }
    val latest by rememberUpdatedState(close)
    Box(
        Modifier.fillMaxSize().semantics {
            contentDescription = description
            role = Role.Image
            customActions = listOf(CustomAccessibilityAction("Close photo") { latest(); true })
        }.pointerInput(Unit) {
            detectTapGestures(onDoubleTap = {
                if (scale > 1f) { scale = 1f; offset = Offset.Zero } else {
                    scale = 2.5f
                    offset = (Offset(size.width / 2f, size.height / 2f) - it) * 1.5f
                }
            }, onTap = { tap() })
        }.pointerInput(Unit) {
            fun hold(to: Offset) = Offset(
                to.x.coerceIn(-size.width * (scale - 1) / 2, size.width * (scale - 1) / 2),
                to.y.coerceIn(-size.height * (scale - 1) / 2, size.height * (scale - 1) / 2),
            )
            awaitEachGesture {
                awaitFirstDown(requireUnconsumed = false)
                var total = Offset.Zero
                var falling = false
                try {
                    do {
                        val event = awaitPointerEvent()
                        val pan = event.calculatePan()
                        total += pan
                        if (event.changes.size > 1 || scale > 1f) {
                            scale = (scale * event.calculateZoom()).coerceIn(1f, 5f)
                            offset = hold(offset + pan)
                            if (event.changes.size > 1 || total.getDistance() > viewConfiguration.touchSlop)
                                event.changes.forEach { if (it.positionChanged()) it.consume() }
                        } else if (falling || (abs(total.y) > viewConfiguration.touchSlop && abs(total.y) > abs(total.x) && event.changes.none { it.isConsumed })) {
                            falling = true
                            fall += pan.y
                            dragged(fall)
                            event.changes.forEach { it.consume() }
                        }
                    } while (event.changes.any { it.pressed })
                    if (falling && abs(fall) > 96.dp.toPx()) latest()
                } finally {
                    fall = 0f
                    dragged(0f)
                }
            }
        },
        contentAlignment = Alignment.Center,
    ) {
        val shown = photo
        when {
            shown != null -> Image(shown.asImageBitmap(), null, Modifier.fillMaxSize().graphicsLayer {
                scaleX = scale
                scaleY = scale
                translationX = offset.x
                translationY = offset.y + fall
            }, contentScale = ContentScale.Fit)
            failed -> OutlinedButton({ retry++ }) { Text("Retry photo") }
            else -> CircularProgressIndicator()
        }
    }
}
