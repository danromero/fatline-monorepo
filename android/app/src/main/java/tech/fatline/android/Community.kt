package tech.fatline.android

import androidx.compose.foundation.layout.Column
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material3.*
import androidx.compose.runtime.*
import tech.fatline.core.Member
import tech.fatline.core.Post
import tech.fatline.core.characters

@Composable
internal fun CommunityMenu(model: FatlineModel, member: Member, post: Post?,
    opened: MutableState<Boolean> = remember(member.fid, post?.ref) { mutableStateOf(false) }, more: @Composable (close: () -> Unit) -> Unit = {}) {
    val api = requireNotNull(model.client)
    val other = member.fid != api.fid && member.fid in model.home?.members.orEmpty()
    key(api, member.fid, post?.ref) {
        var menu by opened
        var confirm by remember { mutableStateOf(false) }
        var reporting by remember { mutableStateOf(false) }
        val toggle = if (member.muted) "Unmute" else "Mute"
        androidx.compose.foundation.layout.Box {
            IconButton({ menu = true }, enabled = !model.busy) {
                Icon(Icons.Default.MoreVert, if (post == null) "Options for @${member.username}" else "More for @${member.username}’s post")
            }
            DropdownMenu(menu, { menu = false }) {
                more { menu = false }
                if (other) DropdownMenuItem(text = { Text("$toggle @${member.username}") }, onClick = {
                    menu = false
                    if (member.muted) model.mute(api, member) else confirm = true
                })
                if (other && post != null) DropdownMenuItem(text = { Text("Report post") }, onClick = {
                    menu = false
                    reporting = true
                })
            }
        }
        if (confirm) Confirm("Mute @${member.username}?",
            "Hide their posts on ${api.network.host}. You can unmute them in Settings.", "Mute",
            { confirm = false }) { model.mute(api, member) }
        if (reporting && post != null) {
            var note by remember { mutableStateOf("") }
            val count = characters(note)
            val valid = count <= 280 && note.encodeToByteArray().size <= 1024
            AlertDialog(onDismissRequest = { reporting = false }, title = { Text("Report this post?") },
                text = {
                    Column {
                        Text("The admin of ${api.network.host} can see your identity, the post by @${member.username} and your note.")
                        OutlinedTextField(note, { if (it.length <= 2000) note = it }, minLines = 3,
                            label = { Text("Optional note") }, isError = !valid,
                            supportingText = { Text(if (valid) "$count / 280" else "Shorten the note to 280 characters and 1,024 bytes.") })
                    }
                },
                confirmButton = {
                    TextButton({
                        reporting = false
                        model.report(api, post, note)
                    }, enabled = valid && !model.busy) { Text("Send report") }
                },
                dismissButton = { TextButton({ reporting = false }) { Text("Cancel") } })
        }
    }
}
