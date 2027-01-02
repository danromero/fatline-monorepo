package tech.fatline.android

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.*
import kotlinx.coroutines.delay
import androidx.lifecycle.repeatOnLifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.Lifecycle
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.draw.clip
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import tech.fatline.core.*

@Composable
internal fun Confirm(title: String, message: String, action: String, close: () -> Unit, onConfirm: () -> Unit) {
    AlertDialog(
        onDismissRequest = close,
        title = { Text(title) },
        text = { Text(message) },
        dismissButton = { TextButton(close) { Text("Cancel") } },
        confirmButton = {
            TextButton({ close(); onConfirm() }) { Text(action, color = MaterialTheme.colorScheme.error) }
        },
    )
}

/** One person’s lines, each within five minutes of the last, share a name and a face. */
private fun runs(lines: List<Line>): List<List<Line>> = lines.fold(mutableListOf<MutableList<Line>>()) { runs, line ->
    val last = runs.lastOrNull()?.last()
    if (last != null && last.fid == line.fid && line.time - last.time <= 300) runs.last() += line else runs += mutableListOf(line)
    runs
}

/** How often an open Lobby is read, as on the iPhone without its live room. */
private const val LISTEN = 5_000L
private const val LISTEN_LEAST = 60_000L

@Composable
internal fun Lobby(model: FatlineModel, clock: Long) {
    val typed = model.typed
    val client = requireNotNull(model.client)
    val owner = LocalLifecycleOwner.current
    val focus = remember { FocusRequester() }
    var left by remember { mutableStateOf(false) }
    LaunchedEffect(owner, model) {
        owner.lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            // Back from another app, it is read at once. Out of reach, it is asked for less and less.
            var wait = LISTEN
            if (left) model.listen()
            left = true
            while (true) {
                delay(wait)
                wait = if (model.listen()) LISTEN else minOf(wait * 2, LISTEN_LEAST)
            }
        }
    }
    fun answer(line: Line) {
        typed.answering = line
        focus.requestFocus()
    }
    val runs = remember(model.view.lines, clock) { runs(model.view.lines.filter { it.ends > clock }).asReversed() }
    val list = rememberLazyListState()
    // What arrives shows, unless someone has scrolled up to read.
    LaunchedEffect(runs.firstOrNull()?.first()?.id) { if (list.firstVisibleItemIndex <= 1) list.scrollToItem(0) }
    Column(Modifier.fillMaxSize()) {
        LazyColumn(Modifier.weight(1f).fillMaxWidth(), list, reverseLayout = true, contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)) {
            if (!model.view.read) item {
                Box(Modifier.fillMaxWidth().padding(24.dp), contentAlignment = Alignment.Center) {
                    if (model.loading) CircularProgressIndicator(Modifier.size(28.dp), strokeWidth = 2.5.dp)
                    else OutlinedButton(model::refresh) { Text("Try again") }
                }
            } else if (runs.isEmpty()) item {
                Quiet("Nobody’s said anything yet.", Modifier.fillMaxWidth().padding(24.dp).wrapContentWidth())
            }
            items(runs, key = { it.first().id }) { run -> Run(client, model.home?.members?.get(run.first().fid), run, ::answer) }
            item("about") {
                Quiet("Messages delete after 24 hours and aren’t signed", Modifier.fillMaxWidth().wrapContentWidth()
                    .background(MaterialTheme.colorScheme.surfaceVariant, CircleShape).padding(horizontal = 14.dp, vertical = 6.dp))
            }
        }
        typed.answering?.let {
            HorizontalDivider()
            Row(Modifier.padding(start = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f).padding(vertical = 6.dp)) {
                    Text("Replying to ${it.user}", fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                    Text(it.text, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                IconButton({ typed.answering = null }) { Icon(Icons.Default.Close, "Don’t reply") }
            }
        }
        val left = 280 - characters(typed.message)
        Row(Modifier.fillMaxWidth().padding(start = 12.dp, end = 8.dp, top = 6.dp, bottom = 8.dp), verticalAlignment = Alignment.Bottom) {
            TextField(typed.message, { typed.message = it.take(1120) }, Modifier.weight(1f).focusRequester(focus), maxLines = 5,
                placeholder = { Text("Message") }, shape = RoundedCornerShape(26.dp), isError = left < 0,
                suffix = { if (left < 40) Text("$left", fontSize = 13.sp) },
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                colors = TextFieldDefaults.colors(focusedIndicatorColor = Color.Transparent, unfocusedIndicatorColor = Color.Transparent, errorIndicatorColor = Color.Transparent,
                    focusedContainerColor = MaterialTheme.colorScheme.surfaceVariant, unfocusedContainerColor = MaterialTheme.colorScheme.surfaceVariant))
            FilledIconButton({
                model.chat(typed.message, typed.answering?.id) {
                    typed.message = ""
                    typed.answering = null
                }
            }, Modifier.padding(start = 6.dp, bottom = 4.dp).size(48.dp), enabled = !model.busy && typed.message.isNotBlank() && left >= 0) {
                Icon(Icons.AutoMirrored.Filled.Send, "Send", Modifier.size(20.dp))
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun Run(client: Client, member: Member?, run: List<Line>, answer: (Line) -> Unit) {
    val mine = run.first().fid == client.fid
    val colors = MaterialTheme.colorScheme
    Row(Modifier.fillMaxWidth().padding(start = if (mine) 48.dp else 0.dp, end = if (mine) 0.dp else 48.dp),
        horizontalArrangement = if (mine) Arrangement.End else Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.Bottom) {
        if (!mine) Avatar(client, member ?: Member(run.first().fid, run.first().user, null, ""), 32)
        Column(horizontalAlignment = if (mine) Alignment.End else Alignment.Start, verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                if (!mine) Text(run.first().user, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                Ago(run.last().time)
            }
            run.forEach { line ->
                Column(Modifier.clip(RoundedCornerShape(18.dp)).background(if (mine) colors.primary else colors.surfaceVariant)
                    .combinedClickable(onClickLabel = "Reply", onLongClickLabel = "Reply", onLongClick = { answer(line) }) { answer(line) }
                    .padding(horizontal = 14.dp, vertical = 9.dp)) {
                    val ink = if (mine) colors.onPrimary else colors.onBackground
                    line.reply?.let {
                        Text(listOfNotNull(line.answered, it).joinToString(": "), color = ink.copy(alpha = 0.75f), fontSize = 13.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    }
                    Text(line.text, color = ink, lineHeight = 21.sp)
                }
            }
        }
    }
}

@Composable
internal fun ForgetButton(model: FatlineModel) {
    var confirm by remember { mutableStateOf(false) }
    TextButton({ confirm = true }, enabled = !model.busy) { Text("Forget on this phone") }
    if (confirm) Confirm(
        "Forget ${model.selected?.host}?", "This removes only this network’s account and saved posts from this phone. Revoke the device separately from another signed-in device.",
        "Forget", { confirm = false },
    ) { model.signOut(local = true) }
}

@Composable
private fun ProfileEditor(model: FatlineModel, home: Home) {
    val api = requireNotNull(model.client)
    val typed = model.typed
    val profile = typed.profile
    if (profile == null) {
        OutlinedButton({ typed.profile = home.me.display to home.me.bio }, enabled = !model.busy) { Text("Edit profile") }
        return
    }
    val (name, bio) = profile
    val photo = rememberLauncherForActivityResult(PickVisualMedia()) {
        if (it != null && api === model.client && typed.profile != null) model.picture(api, it)
    }
    val nameCount = characters(name)
    val bioCount = characters(bio)
    Text("Profile on ${api.network.host}", fontWeight = FontWeight.Bold)
    Quiet("Your picture changes immediately. Save to update your name and bio.")
    OutlinedButton({ photo.launch(PickVisualMediaRequest(PickVisualMedia.ImageOnly)) }, enabled = !model.busy) {
        Text("Change picture")
    }
    OutlinedTextField(name, { if (it.length <= 200) typed.profile = it to bio }, Modifier.fillMaxWidth(), enabled = !model.busy,
        label = { Text("Name") }, singleLine = true, isError = nameCount > 32,
        supportingText = { Text("$nameCount / 32") })
    OutlinedTextField(bio, { if (it.length <= 1000) typed.profile = name to it }, Modifier.fillMaxWidth(), enabled = !model.busy,
        label = { Text("Bio") }, minLines = 3, isError = bioCount > 160,
        supportingText = { Text("$bioCount / 160") })
    Row {
        Button({ model.editProfile(api, name, bio) { typed.profile = null } },
            enabled = !model.busy && nameCount <= 32 && bioCount <= 160) { Text("Save profile") }
        TextButton({ typed.profile = null }, enabled = !model.busy) { Text("Cancel") }
    }
}

@Composable
internal fun AccountScreen(model: FatlineModel, home: Home) {
    var selected by remember { mutableStateOf<Device?>(null) }
    var signOut by remember { mutableStateOf(false) }
    val api = requireNotNull(model.client)
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(16.dp)) {
            Avatar(api, home.me, 64)
            Column(Modifier.weight(1f)) {
                Text(home.me.display.ifBlank { home.me.username }, fontWeight = FontWeight.SemiBold, fontSize = 22.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Quiet("@${home.me.username} on ${api.network.host}")
            }
        }
        if (home.me.bio.isNotBlank()) Quiet(home.me.bio)
        ProfileEditor(model, home)
        val muted = home.members.values.filter { it.muted }
        if (muted.isNotEmpty()) {
            Text("Muted on this network", fontWeight = FontWeight.Bold)
            muted.sortedBy { it.username }.forEach { member ->
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("@${member.username}", Modifier.weight(1f))
                    TextButton({ model.mute(api, member) }, enabled = !model.busy) { Text("Unmute") }
                }
            }
        }
        val people = if (home.members.size == 1) "1 member" else "${home.members.size} members"
        val retention = if (home.retention == "forever") "forever" else "for ${home.retention}"
        Quiet("$people · Posts kept $retention")
        HorizontalDivider()
        if (home.admin && model.captureVerified) {
            val activity = androidx.activity.compose.LocalActivity.current
            Button({ activity?.let { model.manage(it) } }, enabled = !model.busy && activity != null) {
                Text("Manage Network")
            }
            if (model.launchedAdmin) {
                Quiet("Browser says you’re signed out? Reload that page once, or reopen Members in the same browser. If needed, allow cookies for this network and try Manage Network again.")
                OutlinedButton({ activity?.let { model.manage(it, reopen = true) } }, enabled = !model.busy && activity != null) {
                    Text("Reopen Members in browser")
                }
            } else Quiet("Opens admin tools in your browser to invite friends and manage members.")
        }
        Text("Devices", fontWeight = FontWeight.SemiBold, fontSize = 20.sp)
        model.view.devices.forEach { device ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(if (device.current) "This phone" else device.name)
                    Quiet("Added ${age(device.added)} · ${if (device.signedIn) "Signed in" else "Inactive"}")
                    Quiet("Key ending ${device.key.takeLast(8)}")
                }
                if (!device.current) {
                    TextButton({ selected = device }, enabled = !model.busy) { Text("Revoke") }
                }
            }
        }
        HorizontalDivider()
        OutlinedButton({ signOut = true }, Modifier.fillMaxWidth(), !model.busy) { Text("Sign out") }
        ForgetButton(model)
    }
    selected?.let { device ->
        Confirm("Revoke device?", "End all sessions on ${device.name}, key ending ${device.key.takeLast(8)}. Its posts will remain.",
            "Revoke", { selected = null }) { model.revoke(device) }
    }
    if (signOut) Confirm(
        "Sign out of ${api.network.host}?", "Other networks stay signed in. This revokes this phone’s network key and removes local keys. You’ll need your passkey or a recovery link to return.",
        "Sign out", { signOut = false },
    ) { model.signOut() }
}
