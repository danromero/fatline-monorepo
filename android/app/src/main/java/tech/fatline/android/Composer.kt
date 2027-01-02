package tech.fatline.android

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts.PickMultipleVisualMedia
import androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import tech.fatline.core.*

@Composable
internal fun Composer(model: FatlineModel, home: Home, draft: Draft) {
    val client = requireNotNull(model.client)
    val maximum = if (draft.story) minOf(1, home.pictures) else home.pictures
    val limit = if (draft.story) 140 else home.characters
    val multiple = rememberLauncherForActivityResult(PickMultipleVisualMedia(maxOf(2, maximum - draft.photos.size))) {
        if (model.draft === draft) draft.photos = (draft.photos + it).distinct().take(maximum)
    }
    val single = rememberLauncherForActivityResult(PickVisualMedia()) {
        if (it != null && model.draft === draft) draft.photos = (draft.photos + it).distinct().take(maximum)
    }
    val quotable = draft.quotable(client.network)?.first?.hash
    LaunchedEffect(draft, quotable) { if (quotable != null) model.findQuote(draft, quotable) else draft.finding = false }
    val link = draft.link
    LaunchedEffect(draft, link) {
        // Shared links wait until they are posted. Typed ones show what the post will.
        if (link != null && draft.shared == null) {
            delay(350)
            model.readPage(draft, link)
        }
    }
    val reply = draft.reply
    val label = when {
        draft.story -> "New story"
        reply != null -> "Reply"
        else -> "New post"
    }
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(label, Modifier.weight(1f), fontSize = 24.sp, fontWeight = FontWeight.SemiBold)
            IconButton({ model.draft = null }, enabled = !model.busy) { Icon(Icons.Default.Close, "Discard") }
        }
        // A network names itself, so its address shows whenever it could be mistaken for another.
        val address = client.network.host.takeIf { it != home.name && (model.networks.size > 1 || draft.shared != null) }
        Quiet("Posting to ${home.name}${address?.let { " ($it)" }.orEmpty()} as @${home.me.username}")
        if (draft.story) Quiet("Everyone here can see this for 24 hours.")
        if (reply != null) {
            Quiet("Replying to @${home.name(reply.ref.fid)}")
            Text(Links.shown(reply), maxLines = 3, overflow = TextOverflow.Ellipsis)
            if (reply.story) Quiet("Your reply appears in Home until this story expires.")
        }
        val length = draft.length
        OutlinedTextField(
            value = draft.text, onValueChange = { if (it.text.length <= 20_000) draft.text = it },
            modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(16.dp),
            placeholder = { Text(if (draft.polling) "Ask a question…" else if (reply != null) "Write a reply" else "What’s new?") },
            minLines = if (draft.story) 1 else if (draft.polling) 2 else 5, singleLine = draft.story, enabled = !model.busy,
            isError = length > limit,
            supportingText = { Text("$length / $limit") },
        )
        if (!draft.plain) Suggestions(model, home, draft)
        if (draft.polling) draft.options.forEachIndexed { index, option ->
            OutlinedTextField(
                option, { typed ->
                    val line = typed.replace(Regex("[\\r\\n\\u2028\\u2029]+"), " ").filterNot(Char::isISOControl)
                    if (characters(line) <= Polls.OPTION_CHARACTERS) draft.options[index] = line
                }, Modifier.fillMaxWidth(), enabled = !model.busy, singleLine = true, shape = RoundedCornerShape(14.dp),
                label = { Text("Option ${index + 1}" + if (index < Polls.MIN) "" else ", if you like") },
                keyboardOptions = KeyboardOptions(imeAction = if (index < Polls.MAX - 1) ImeAction.Next else ImeAction.Done),
            )
        } else {
            draft.photos.forEachIndexed { index, uri ->
                Row(verticalAlignment = Alignment.CenterVertically) {
                    val resolver = LocalContext.current.contentResolver
                    val preview by produceState<android.graphics.Bitmap?>(null, uri) {
                        value = withContext(Dispatchers.IO) { runCatching { Photos.preview(resolver, uri) }.getOrNull() }
                    }
                    preview?.let {
                        Image(it.asImageBitmap(), null, Modifier.size(76.dp).clip(RoundedCornerShape(12.dp)), contentScale = ContentScale.Crop)
                    }
                    Text("Photo ${index + 1}", Modifier.padding(start = 12.dp).weight(1f))
                    TextButton({ draft.photos = draft.photos - uri }, enabled = !model.busy) { Text("Remove") }
                }
            }
            draft.quote?.let { quote ->
                Attached("Remove quote", !model.busy, { draft.unquotable += quote.ref.hash; draft.quote = null }) {
                    QuoteCard(client, home, Quote(quote.ref.hash, quote), null)
                }
            }
            if (link != null) Attached("Remove link preview", !model.busy, { draft.removed += link }) {
                val bytes = draft.pictures[link]
                val picture by produceState<android.graphics.Bitmap?>(null, bytes) {
                    value = bytes?.let { withContext(Dispatchers.IO) { runCatching { Photos.decode(it, 640) }.getOrNull() } }
                }
                LinkCard(draft.cards[link] ?: LinkCard(link), null) {
                    picture?.let { Image(it.asImageBitmap(), null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop) }
                }
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            if (!draft.polling && draft.photos.size < maximum && draft.shared == null) {
                OutlinedButton({
                    val request = PickVisualMediaRequest(PickVisualMedia.ImageOnly)
                    if (maximum - draft.photos.size == 1) single.launch(request) else multiple.launch(request)
                }, enabled = !model.busy) { Text("Add photo") }
            }
            if (draft.polling || draft.canPoll(home)) {
                OutlinedButton({ draft.polling = !draft.polling }, enabled = !model.busy) {
                    Text(if (draft.polling) "Remove poll" else "Add poll")
                }
            }
        }
        Button(
            model::publish, Modifier.fillMaxWidth().heightIn(min = 52.dp), !model.busy && draft.ready(limit),
        ) { Text(if (draft.story) "Share story" else if (reply != null) "Reply" else "Post") }
    }
}

/** Up to three members whose name is being typed. */
@Composable
private fun Suggestions(model: FatlineModel, home: Home, draft: Draft) {
    val field = draft.text
    val query = if (!field.selection.collapsed) null else Mentions.query(field.text, field.selection.end)
    if (query == null || model.busy) return
    val you = requireNotNull(model.client).fid
    val talked = remember(draft) { Mentions.talkedWith(model.recent, you) }
    val conversation = remember(draft) {
        draft.reply?.let { Mentions.inConversation(model.conversation(it), it.ref.fid, you) }.orEmpty()
    }
    val feedback = home.feedback && draft.reply == null && Mentions.startsPost(field.text, query)
    Column {
        Mentions.members(query.name, home.members.values, you, talked, conversation, feedback).forEach { member ->
            Row(
                Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(onClickLabel = "Mention") {
                    val (text, caret) = Mentions.complete(field.text, query, member.username)
                    draft.text = TextFieldValue(text, TextRange(caret))
                }.padding(vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Avatar(requireNotNull(model.client), member, 32)
                Text("@${member.username}", fontWeight = FontWeight.SemiBold, maxLines = 1)
                if (member.display.isNotBlank()) Quiet(member.display)
            }
        }
    }
}

@Composable
private fun Attached(remove: String, enabled: Boolean, onRemove: () -> Unit, content: @Composable () -> Unit) {
    Row(verticalAlignment = Alignment.Top) {
        Box(Modifier.weight(1f)) { content() }
        IconButton(onRemove, enabled = enabled) { Icon(Icons.Default.Close, remove) }
    }
}
