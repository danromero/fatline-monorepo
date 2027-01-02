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
import androidx.compose.runtime.*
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

@Composable
internal fun Lobby(model: FatlineModel, clock: Long) {
    var text by remember { mutableStateOf("") }
    var reply by remember { mutableStateOf<Line?>(null) }
    Column(Modifier.fillMaxSize().padding(horizontal = 16.dp)) {
        Quiet("Lobby messages are unsigned and disappear after 24 hours. Refresh for new messages.",
            Modifier.padding(vertical = 12.dp))
        LazyColumn(Modifier.weight(1f), reverseLayout = true) {
            items(model.view.lines.asReversed().filter { it.ends > clock }, key = { it.id }) { line ->
                Column(Modifier.fillMaxWidth().padding(vertical = 8.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text("@${line.user}", Modifier.weight(1f), fontWeight = FontWeight.SemiBold)
                        TextButton({ reply = line }) { Text("Reply") }
                    }
                    line.reply?.let { Quiet("“$it”") }
                    Text(line.text)
                }
                HorizontalDivider()
            }
        }
        reply?.let {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Quiet("Replying to @${it.user}", Modifier.weight(1f))
                IconButton({ reply = null }) { Icon(Icons.Default.Close, "Cancel reply") }
            }
        }
        Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(text, { text = it.take(1120) }, Modifier.weight(1f), singleLine = true,
                enabled = !model.busy, label = { Text("Message") }, shape = RoundedCornerShape(16.dp))
            TextButton({
                model.chat(text, reply?.id) {
                    text = ""
                    reply = null
                }
            }, enabled = !model.busy && text.isNotBlank() && characters(text) <= 280) { Text("Send") }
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
    var editing by remember(api) { mutableStateOf(false) }
    if (!editing) {
        TextButton({ editing = true }, enabled = !model.busy) { Text("Edit profile") }
        return
    }
    var name by remember(api) { mutableStateOf(home.me.display) }
    var bio by remember(api) { mutableStateOf(home.me.bio) }
    val photo = rememberLauncherForActivityResult(PickVisualMedia()) {
        if (it != null && api === model.client && editing) model.picture(api, it)
    }
    val nameCount = characters(name)
    val bioCount = characters(bio)
    Text("Profile on ${api.network.host}", fontWeight = FontWeight.Bold)
    Quiet("Your picture changes immediately. Save to update your name and bio.")
    OutlinedButton({ photo.launch(PickVisualMediaRequest(PickVisualMedia.ImageOnly)) }, enabled = !model.busy) {
        Text("Change picture")
    }
    OutlinedTextField(name, { if (it.length <= 200) name = it }, Modifier.fillMaxWidth(), enabled = !model.busy,
        label = { Text("Name") }, singleLine = true, isError = nameCount > 32,
        supportingText = { Text("$nameCount / 32") })
    OutlinedTextField(bio, { if (it.length <= 1000) bio = it }, Modifier.fillMaxWidth(), enabled = !model.busy,
        label = { Text("Bio") }, minLines = 3, isError = bioCount > 160,
        supportingText = { Text("$bioCount / 160") })
    Row {
        Button({ model.editProfile(api, name, bio) { editing = false } },
            enabled = !model.busy && nameCount <= 32 && bioCount <= 160) { Text("Save profile") }
        TextButton({ editing = false }, enabled = !model.busy) { Text("Cancel") }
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
        Avatar(api, home.me, 64)
        Text("@${home.me.username}", fontWeight = FontWeight.SemiBold, fontSize = 24.sp)
        Text(api.network.host)
        if (home.me.display.isNotBlank()) Text(home.me.display)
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
