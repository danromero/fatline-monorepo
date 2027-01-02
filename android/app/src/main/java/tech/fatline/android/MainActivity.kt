package tech.fatline.android

import android.content.Intent
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import kotlinx.coroutines.launch
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.core.view.WindowCompat
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import tech.fatline.core.now
import tech.fatline.core.usernameOrNull

private val paper = Color(0xFFFDFBF7)
private val ink = Color(0xFF0A2F1D)
internal val daylight = lightColorScheme(
    primary = ink, onPrimary = paper, secondary = Color(0xFF1F7147),
    background = paper, surface = paper, surfaceContainer = paper, onBackground = ink, onSurface = ink,
    onSurfaceVariant = Color(0xFF54635A), surfaceVariant = Color(0xFFECEFE8),
    secondaryContainer = Color(0xFFD5EAD6), onSecondaryContainer = ink, outlineVariant = Color(0xFFDFE4DC),
    // Dialogs, menus and fields would otherwise be Material’s own lavender.
    surfaceContainerLowest = paper, surfaceContainerLow = paper, surfaceContainerHigh = paper, surfaceContainerHighest = Color(0xFFECEFE8),
    primaryContainer = Color(0xFFD5EAD6), onPrimaryContainer = ink, outline = Color(0xFF8A978F), surfaceTint = ink,
)
private val night = darkColorScheme(
    primary = Color(0xFFC0D8C7), onPrimary = ink, secondary = Color(0xFF8FD3A8),
    background = Color(0xFF121B16), surface = Color(0xFF121B16), surfaceContainer = Color(0xFF1C2821),
    onBackground = paper, onSurface = paper, onSurfaceVariant = Color(0xFFAAB8AF),
    surfaceVariant = Color(0xFF25342B), secondaryContainer = Color(0xFF244531), onSecondaryContainer = paper,
    outlineVariant = Color(0xFF3A493F),
    surfaceContainerLowest = Color(0xFF121B16), surfaceContainerLow = Color(0xFF172019), surfaceContainerHigh = Color(0xFF1F2C24),
    surfaceContainerHighest = Color(0xFF25342B), primaryContainer = Color(0xFF244531), onPrimaryContainer = paper,
    outline = Color(0xFF76877C), surfaceTint = paper,
)

class MainActivity : ComponentActivity() {
    private val model by viewModels<FatlineModel>()
    private fun takeLink(intent: Intent): String? {
        if (intent.action != Intent.ACTION_VIEW) return null
        val raw = intent.dataString
        if (this.intent === intent) setIntent(Intent(this, MainActivity::class.java))
        return raw
    }

    /** What another app shared, once: not again when the phone turns or the app is reopened from recents. */
    private fun takeShare(intent: Intent) {
        if (intent.action != Intent.ACTION_SEND || intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return
        val item = shared(intent, packageName)
        if (this.intent === intent) setIntent(Intent(this, MainActivity::class.java))
        model.share(item)
    }

    override fun onStop() {
        model.protect()
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        super.onStop()
    }

    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        if (level >= TRIM_MEMORY_BACKGROUND) model.pictures?.clear()
    }

    // Not onRestart: a turned phone gets a new activity, which only starts.
    override fun onStart() {
        super.onStart()
        model.revalidate()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        takeLink(intent)?.let(model::incoming)
        takeShare(intent)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        // The app draws its own paper behind the buttons. Without this the system lays a white strip over it.
        if (android.os.Build.VERSION.SDK_INT >= 29) window.isNavigationBarContrastEnforced = false
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        if (savedInstanceState == null || (model.client == null && !model.busy && model.destination == null)) {
            model.start(takeLink(intent))
        }
        if (savedInstanceState == null) takeShare(intent)
        setContent {
            MaterialTheme(colorScheme = if (isSystemInDarkTheme()) night else daylight) {
                val canCapture = model.captureVerified && model.home?.protect == false
                SideEffect {
                    if (canCapture) window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
                    else window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
                }
                // A story and an opened photo are black in light mode too, where dark clock and battery icons would vanish.
                val light = !isSystemInDarkTheme() && model.viewing == null && (model.story == null || model.draft != null)
                SideEffect {
                    WindowCompat.getInsetsController(window, window.decorView).apply {
                        isAppearanceLightStatusBars = light
                        isAppearanceLightNavigationBars = light
                    }
                }
                CompositionLocalProvider(LocalPictures provides model.pictures) {
                    key(model.screenId) { Fatline(model, this) }
                }
            }
        }
    }
}

@Composable
internal fun Quiet(text: String, modifier: Modifier = Modifier) {
    Text(text, modifier, color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 14.sp, lineHeight = 20.sp)
}

@OptIn(ExperimentalMaterial3Api::class, androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
private fun Fatline(model: FatlineModel, activity: MainActivity) {
    val scope = rememberCoroutineScope()
    val home = model.home
    val view = model.view
    val overlay = model.draft != null || model.story != null || model.viewing != null
    var clock by remember { mutableLongStateOf(now()) }
    LaunchedEffect(Unit) {
        while (true) {
            kotlinx.coroutines.delay(5000)
            clock = now()
        }
    }
    val back: () -> Unit = {
        if (!model.busy) when {
            model.viewing != null -> model.viewing = null
            model.draft != null -> model.leaveDraft()
            model.story != null -> model.show(null)
            view.thread != null -> model.closeThread()
            model.destination != null -> model.reset()
            home == null && !model.saved && model.networks.isNotEmpty() -> model.switchTo(model.networks.first())
            view.tab != Tab.FEED -> model.select(Tab.FEED)
        }
    }
    BackHandler((home == null && !model.saved && model.networks.isNotEmpty()) || overlay || view.thread != null || model.destination != null || view.tab != Tab.FEED) { back() }
    if (model.sharing != null) SharePicker(model)
    if (home != null && model.draft == null && model.story != null) {
        Story(model, home, requireNotNull(model.story), clock)
        return
    }
    // The list stays where it is under a photo, but only the photo is read out.
    Surface(if (model.viewing == null) Modifier.fillMaxSize() else Modifier.fillMaxSize().clearAndSetSemantics {}) {
        Column(Modifier.safeDrawingPadding().imePadding().wrapContentWidth().widthIn(max = 680.dp).fillMaxSize()) {
            Box(Modifier.fillMaxWidth().height(3.dp)) {
                if (model.busy || model.loading) LinearProgressIndicator(Modifier.fillMaxSize(), gapSize = 0.dp)
            }
            model.notice?.let { message ->
                Row(
                    Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant)
                        .semantics { liveRegion = LiveRegionMode.Polite }.padding(start = 16.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(message, Modifier.weight(1f), fontSize = 14.sp)
                    IconButton(onClick = { model.notice = null }) { Icon(Icons.Default.Close, "Dismiss message") }
                }
            }
            when {
                home == null && model.saved && model.busy -> Opening(model.selected)
                home == null -> Welcome(model, activity)
                model.draft != null -> Composer(model, home, requireNotNull(model.draft))
                else -> {
                    Row(
                        Modifier.fillMaxWidth().heightIn(min = 60.dp).padding(horizontal = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        if (view.thread != null || view.tab in listOf(Tab.MEMBERS, Tab.SEARCH, Tab.SAVED, Tab.ACCOUNT)) {
                            IconButton(onClick = { back() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") }
                        } else {
                            var open by remember { mutableStateOf(false) }
                            Box {
                                IconButton({ open = true }) { Icon(Icons.Default.Menu, "Network menu") }
                                DropdownMenu(expanded = open, onDismissRequest = { open = false },
                                    properties = androidx.compose.ui.window.PopupProperties(focusable = true,
                                        securePolicy = androidx.compose.ui.window.SecureFlagPolicy.SecureOn)) {
                                    model.networks.forEach { row ->
                                        DropdownMenuItem(
                                            text = { NetworkLabel(row, row == model.selected) },
                                            enabled = !model.busy,
                                            onClick = {
                                                open = false
                                                if (row != model.selected) model.switchTo(row)
                                            },
                                        )
                                    }
                                    DropdownMenuItem(text = { Text("Add Network") }, enabled = !model.busy,
                                        onClick = { open = false; model.addNetwork() })
                                    HorizontalDivider()
                                    listOf(Tab.MEMBERS, Tab.SAVED, Tab.ACCOUNT).forEach { entry ->
                                        DropdownMenuItem(text = { Text(entry.title) }, enabled = !model.busy,
                                            onClick = { open = false; model.select(entry) })
                                    }
                                }
                            }
                        }
                        Column(Modifier.weight(1f)) {
                            val title = when {
                                view.thread != null -> "Conversation"
                                view.tab == Tab.FEED -> home.name
                                else -> view.tab.title
                            }
                            Text(title, fontWeight = FontWeight.SemiBold, fontSize = 20.sp,
                                maxLines = 1, overflow = TextOverflow.Ellipsis)
                            val host = requireNotNull(model.client).network.host
                            Text(if (title == host) "@${home.me.username}" else host,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                fontSize = 12.sp, lineHeight = 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        if (view.tab == Tab.FEED && view.thread == null) {
                            IconButton({ model.select(Tab.SEARCH) }, enabled = !model.busy) {
                                Icon(Icons.Default.Search, "Search")
                            }
                        }
                        // Pulling a list down reads it again. This is for everyone who can’t, or whose screen has no top to pull.
                        IconButton(onClick = model::refresh, enabled = !model.busy && !model.loading) { Icon(Icons.Default.Refresh, "Refresh") }
                    }
                    HorizontalDivider()
                    var pulled by remember { mutableStateOf(false) }
                    LaunchedEffect(model.loading) { if (!model.loading) pulled = false }
                    PullToRefreshBox(pulled && model.loading, { if (!model.busy && !model.loading) { pulled = true; model.refresh() } },
                        Modifier.weight(1f).fillMaxWidth()) {
                        key(view.tab, view.thread) {
                            when (view.tab) {
                                Tab.MEMBERS -> MemberList(model, home)
                                Tab.SEARCH -> if (view.thread == null) PostSearch(model, home, clock) else Feed(model, home, clock)
                                Tab.ACCOUNT -> AccountScreen(model, home)
                                Tab.LOBBY -> Lobby(model, clock)
                                else -> Feed(model, home, clock)
                            }
                        }
                        if (view.tab == Tab.FEED && view.thread == null) FloatingActionButton(
                            { model.draft = Draft() }, Modifier.align(Alignment.BottomEnd).padding(16.dp), shape = CircleShape,
                            containerColor = MaterialTheme.colorScheme.primary,
                        ) { Icon(Icons.Default.Edit, "New post") }
                    }
                    view.page.items.firstOrNull { it.post.ref == view.thread }?.post?.let { opened ->
                        HorizontalDivider()
                        ReplyBar(requireNotNull(model.client), home) { model.draft = Draft(reply = opened) }
                    }
                    // While typing, the room goes to what is being read.
                    if (!WindowInsets.isImeVisible) {
                        HorizontalDivider()
                        NavigationBar(containerColor = MaterialTheme.colorScheme.surface, windowInsets = WindowInsets(0, 0, 0, 0), tonalElevation = 0.dp) {
                            listOfNotNull(Tab.FEED, Tab.ACTIVITY, Tab.LOBBY.takeIf { home.lobby }).forEach { tab ->
                                val icon = when (tab) {
                                    Tab.FEED -> Icons.Default.Home
                                    Tab.ACTIVITY -> Icons.Default.Notifications
                                    Tab.LOBBY -> Icons.Default.Face
                                    else -> error("Not a home tab")
                                }
                                NavigationBarItem(
                                    selected = view.tab == tab,
                                    onClick = {
                                        // Tapping where you already are goes back, then up, then reads again.
                                        if (view.tab != tab) model.select(tab)
                                        else if (view.thread != null) model.closeThread(all = true)
                                        else if (view.list.canScrollBackward) scope.launch { view.list.animateScrollToItem(0) }
                                        else model.refresh()
                                    },
                                    icon = { Icon(icon, null) },
                                    label = { Text(tab.title) },
                                )
                            }
                        }
                    }
                }
            }
        }
    }
    val client = model.client
    model.viewing?.let { if (client != null) Viewer(client, it) { model.viewing = null } }
}

/** A saved network on its way, laid out as it will be. Before its name is known there is only the background. */
@Composable
internal fun Opening(row: Membership?) {
    if (row == null) return
    Row(Modifier.fillMaxWidth().heightIn(min = 60.dp).padding(start = 56.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Column {
            Text(row.name, fontWeight = FontWeight.SemiBold, fontSize = 20.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(if (row.name == row.host) "Opening…" else row.host, color = MaterialTheme.colorScheme.onSurfaceVariant,
                fontSize = 12.sp, lineHeight = 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
    HorizontalDivider()
    Box(Modifier.fillMaxWidth().padding(40.dp), contentAlignment = Alignment.Center) {
        CircularProgressIndicator(Modifier.size(28.dp).semantics { contentDescription = "Opening ${row.name}" }, strokeWidth = 2.5.dp)
    }
}

/** Answers the opened post from anywhere in its conversation. */
@Composable
internal fun ReplyBar(client: tech.fatline.core.Client, home: tech.fatline.core.Home, tap: () -> Unit) = Row(
    Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).clip(CircleShape)
        .background(MaterialTheme.colorScheme.surfaceVariant)
        .clickable(role = androidx.compose.ui.semantics.Role.Button, onClick = tap).heightIn(min = 48.dp).padding(horizontal = 8.dp),
    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp),
) {
    Avatar(client, home.me, 32)
    Text("Post your reply", color = MaterialTheme.colorScheme.onSurfaceVariant)
}

/** Where a share goes, by exact host. Nothing is read or sent until someone chooses, writes and posts. */
@Composable
internal fun SharePicker(model: FatlineModel) {
    AlertDialog(
        onDismissRequest = model::cancelShare, title = { Text("Share to which network?") },
        properties = androidx.compose.ui.window.DialogProperties(securePolicy = androidx.compose.ui.window.SecureFlagPolicy.SecureOn),
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                model.notice?.let { Quiet(it) }
                model.networks.forEach { row ->
                    OutlinedButton({ model.shareTo(row) }, Modifier.fillMaxWidth(), !model.busy) {
                        NetworkLabel(row, row == model.selected && model.home != null)
                    }
                }
            }
        },
        confirmButton = {}, dismissButton = { TextButton(model::cancelShare) { Text("Cancel") } },
    )
}

@Composable
private fun NetworkLabel(row: Membership, current: Boolean) {
    Column(Modifier.padding(vertical = 6.dp)) {
        if (current) Text("Current network", fontSize = 12.sp, color = MaterialTheme.colorScheme.primary)
        if (row.name != row.host) Text(row.name, fontWeight = FontWeight.SemiBold, maxLines = 1,
            overflow = TextOverflow.Ellipsis)
        Text(row.host, fontSize = 14.sp)
    }
}

@Composable
private fun Welcome(model: FatlineModel, activity: MainActivity) {
    val target = model.destination
    var input by remember(target) { mutableStateOf("") }
    var username by remember(target) { mutableStateOf("") }
    val enabled = !model.busy
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 28.dp, vertical = 40.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Image(painterResource(R.drawable.mark), null, Modifier.size(64.dp))
        Text("Fatline", fontSize = 38.sp, fontWeight = FontWeight.Bold, letterSpacing = (-1).sp)
        if (model.saved) {
            Quiet("Couldn’t open ${model.selected?.host ?: "the saved account"}.")
            if (enabled) {
                Button(onClick = { model.start(null) }) { Text("Try again") }
                model.selected?.let {
                    Text(it.host, fontWeight = FontWeight.Bold)
                    ForgetButton(model)
                }
            }
        } else if (target == null) {
            Text("A private place for friends.", fontSize = 21.sp, lineHeight = 27.sp)
            Quiet("Enter the address where your friends are, or paste the invitation they sent.")
            OutlinedTextField(
                value = input, onValueChange = { input = it.take(768) },
                label = { Text("Network or invite link") }, placeholder = { Text("friends.example.org") },
                modifier = Modifier.fillMaxWidth(), singleLine = true, shape = RoundedCornerShape(16.dp),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
            )
            Button({ model.choose(input) }, Modifier.fillMaxWidth().heightIn(min = 54.dp), enabled && input.isNotBlank()) {
                Text("Continue")
            }
            Quiet("Each network has its own passkey. Only join a server you trust with your posts and photos.")
        } else {
            Text(target.network.host, fontWeight = FontWeight.SemiBold, fontSize = 22.sp)
            if (model.name == null) {
                Quiet(when {
                    target.invite != null -> "Check this address before sending it your invite code. Checking won’t use the invite."
                    target.recovery != null -> "Check this address before using a one-time recovery link."
                    else -> "Check the address before connecting. The network operator can read what you share."
                })
                Button(model::check, Modifier.fillMaxWidth(), enabled) {
                    Text(if (target.invite == null && target.recovery == null) "Continue to sign in" else "Check network")
                }
                if (target.invite != null) {
                    TextButton(model::existingMember, enabled = enabled) { Text("Already joined? Sign in instead") }
                }
            } else {
                if (model.name != target.network.host) Quiet(model.name.orEmpty())
                if (target.recovery != null) {
                    Quiet("Use this link only if you asked the admin for it. This will sign you in and spend the link.")
                    Button(model::recover, Modifier.fillMaxWidth(), enabled) { Text("Use recovery link") }
                } else {
                    val native = android.os.Build.VERSION.SDK_INT >= 34 && BuildConfig.PASSKEY_HOST == target.network.host
                    if (target.invite != null && native) {
                        val normalized = usernameOrNull(username)
                        OutlinedTextField(
                            username, { username = it.take(64) },
                            label = { Text("Choose a username") }, singleLine = true, enabled = enabled,
                            supportingText = { Text(if (normalized != null) "You’ll be @$normalized"
                                else "Use 1–20 letters or numbers. Hyphens can go in the middle.") },
                            isError = username.isNotBlank() && normalized == null,
                        )
                        Button({ model.native(activity, requireNotNull(normalized)) },
                            Modifier.fillMaxWidth(), enabled && normalized != null) {
                            Text("Create account with passkey")
                        }
                    } else if (target.invite != null && !model.waiting) {
                        Quiet("Open your invite in the browser, choose a username and save your passkey. Tap Back to Fatline when you’re done.")
                        Button({ model.openInvite(activity) }, Modifier.fillMaxWidth(), enabled) { Text("Join in browser") }
                        Quiet("If this network asks for a computer, use the original invite there. Save the passkey in a provider you can access on this phone.")
                        HorizontalDivider()
                        Text("Already a member?", fontWeight = FontWeight.SemiBold)
                    }
                    if (native) {
                        Button({ model.native(activity, null) }, Modifier.fillMaxWidth(), enabled) { Text("Sign in with passkey") }
                    }
                    Quiet(if (model.waiting) "Finish signing in in your browser. Choose Fatline if Android asks which app to open."
                        else "Use your network passkey in your browser. If you saved it on another device, choose that device when prompted.")
                    Button({ model.browser(activity) }, Modifier.fillMaxWidth(), enabled) {
                        Text(if (model.waiting) "Restart browser sign-in" else "Sign in with browser")
                    }
                }
            }
            TextButton(model::reset, enabled = enabled) { Text("Use another address") }
        }
        if (model.networks.isNotEmpty() && enabled) {
            HorizontalDivider()
            Text("Saved networks", fontWeight = FontWeight.SemiBold)
            model.networks.filter { it != model.selected }.forEach { row ->
                OutlinedButton({ model.switchTo(row) }, Modifier.fillMaxWidth()) { NetworkLabel(row, false) }
            }
            if (model.saved) TextButton(model::addNetwork) { Text("Add Network") }
        }
    }
}
