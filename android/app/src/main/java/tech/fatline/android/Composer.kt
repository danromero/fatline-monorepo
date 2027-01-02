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
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.background
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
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

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun Composer(model: FatlineModel, home: Home, draft: Draft) {
    val client = requireNotNull(model.client)
    val maximum = if (draft.story) minOf(1, home.pictures) else home.pictures
    val limit = if (draft.story) 140 else home.characters
    val multiple = rememberLauncherForActivityResult(PickMultipleVisualMedia(maxOf(2, maximum - draft.photos.size))) {
        model.attach(draft, it, maximum)
    }
    val single = rememberLauncherForActivityResult(PickVisualMedia()) {
        if (it != null) model.attach(draft, listOf(it), maximum)
    }
    val quotable = draft.quotable(client.network)?.first?.hash
    LaunchedEffect(draft, quotable) { if (quotable != null) model.findQuote(draft, quotable) else draft.finding = false }
    val link = draft.link
    LaunchedEffect(draft, link) {
        if (draft.page?.url != link) draft.page = null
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
    val focus = remember { FocusRequester() }
    LaunchedEffect(draft) { focus.requestFocus() }
    if (draft.leaving) Confirm(if (reply != null) "Discard this reply?" else if (draft.story) "Discard this story?" else "Discard this post?",
        "What you wrote will be lost.", "Discard", { draft.leaving = false }) { if (model.draft === draft) model.draft = null }
    val length = draft.length
    Column(Modifier.fillMaxSize()) {
    Row(Modifier.padding(start = 4.dp, end = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        IconButton(model::leaveDraft, enabled = !model.busy) { Icon(Icons.Default.Close, "Discard") }
        Text(label, Modifier.weight(1f).padding(start = 4.dp), fontSize = 20.sp, fontWeight = FontWeight.SemiBold)
        Button(model::publish, Modifier.heightIn(min = 44.dp).widthIn(min = 84.dp), !model.busy && draft.ready(limit)) {
            Text(if (draft.story) "Share story" else if (reply != null) "Reply" else "Post")
        }
    }
    Column(
        Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        // A network names itself, so its address shows whenever it could be mistaken for another.
        val address = client.network.host.takeIf { it != home.name && (model.networks.size > 1 || draft.shared != null) }
        Quiet("Posting to ${home.name}${address?.let { " ($it)" }.orEmpty()} as @${home.me.username}")
        if (draft.story) Quiet("Everyone here can see this for 24 hours.")
        if (reply != null) {
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Avatar(client, home.members[reply.ref.fid], 32)
                Column(Modifier.weight(1f)) {
                    Quiet("Replying to ${home.name(reply.ref.fid)}")
                    val said = Links.shown(reply)
                    if (said.isNotBlank()) Text(said, maxLines = 3, overflow = TextOverflow.Ellipsis)
                }
            }
            if (reply.story) Quiet("Your reply appears in Home until this story expires.")
        }
        Row {
            Box(Modifier.padding(top = 6.dp)) { Avatar(client, home.me, 44) }
            TextField(
                value = draft.text, onValueChange = { if (it.text.length <= 20_000) draft.text = it },
                modifier = Modifier.fillMaxWidth().focusRequester(focus),
                placeholder = { Text(if (draft.polling) "Ask a question…" else if (reply != null) "Write a reply" else "What’s new?", fontSize = 18.sp) },
                textStyle = LocalTextStyle.current.copy(fontSize = 18.sp, lineHeight = 25.sp),
                minLines = if (draft.story || draft.polling) 1 else 3, singleLine = draft.story, enabled = !model.busy, isError = length > limit,
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                colors = TextFieldDefaults.colors(focusedContainerColor = Color.Transparent, unfocusedContainerColor = Color.Transparent,
                    disabledContainerColor = Color.Transparent, errorContainerColor = Color.Transparent, focusedIndicatorColor = Color.Transparent,
                    unfocusedIndicatorColor = Color.Transparent, disabledIndicatorColor = Color.Transparent, errorIndicatorColor = Color.Transparent),
            )
        }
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
            if (draft.photos.isNotEmpty()) Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                draft.photos.forEachIndexed { index, photo ->
                    val preview by produceState<android.graphics.Bitmap?>(null, photo, photo.jpeg) {
                        value = photo.jpeg?.let { withContext(Dispatchers.IO) { runCatching { Photos.decode(it, 480) }.getOrNull() } }
                    }
                    Box(Modifier.size(140.dp).clip(RoundedCornerShape(12.dp)).background(MaterialTheme.colorScheme.surfaceVariant), contentAlignment = Alignment.Center) {
                        preview?.let { Image(it.asImageBitmap(), "Photo ${index + 1}", Modifier.fillMaxSize(), contentScale = ContentScale.Crop) }
                        if (photo.failed) Quiet("Couldn’t open this photo", Modifier.padding(12.dp))
                        else if (photo.jpeg == null) CircularProgressIndicator(Modifier.size(24.dp)
                            .semantics { contentDescription = "Preparing photo ${index + 1}" }, strokeWidth = 2.dp)
                        IconButton({ draft.photos = draft.photos - photo }, Modifier.align(Alignment.TopEnd), enabled = !model.busy) {
                            Icon(Icons.Default.Close, "Remove photo ${index + 1}", Modifier.size(26.dp)
                                .background(Color.Black.copy(alpha = 0.6f), CircleShape).padding(4.dp), tint = Color.White)
                        }
                    }
                }
            }
            draft.quote?.let { quote ->
                Attached("Remove quote", !model.busy, { draft.unquotable += quote.ref.hash; draft.quote = null }) {
                    QuoteCard(client, home, Quote(quote.ref.hash, quote), null)
                }
            }
            if (link != null) Attached("Remove link preview", !model.busy, { draft.removed += link }) {
                val page = draft.page?.takeIf { it.url == link }
                val bytes = page?.picture
                val picture by produceState<android.graphics.Bitmap?>(null, bytes) {
                    value = bytes?.let { withContext(Dispatchers.IO) { runCatching { Photos.decode(it, 640) }.getOrNull() } }
                }
                LinkCard(page?.card ?: LinkCard(link), null) {
                    picture?.let { Image(it.asImageBitmap(), null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop) }
                }
            }
        }
    }
    HorizontalDivider()
    // Rides on the keyboard, so adding and counting never need it closed. Large text moves the count to a line of its own.
    FlowRow(Modifier.fillMaxWidth().padding(start = 12.dp, end = 16.dp, top = 2.dp, bottom = 2.dp),
        horizontalArrangement = Arrangement.SpaceBetween, itemVerticalAlignment = Alignment.CenterVertically) {
        Row(Modifier.heightIn(min = 48.dp), Arrangement.spacedBy(4.dp), Alignment.CenterVertically) {
            if (!draft.polling && draft.photos.size < maximum && draft.shared == null) FilledTonalButton({
                val request = PickVisualMediaRequest(PickVisualMedia.ImageOnly)
                if (maximum - draft.photos.size == 1) single.launch(request) else multiple.launch(request)
            }, enabled = !model.busy, contentPadding = ButtonDefaults.ButtonWithIconContentPadding) {
                Icon(painterResource(R.drawable.photo), null, Modifier.size(20.dp))
                Text("Add photo", Modifier.padding(start = 8.dp), maxLines = 1)
            }
            if (draft.polling || draft.canPoll(home)) IconToggleButton(draft.polling, { draft.polling = it }, enabled = !model.busy,
                colors = IconButtonDefaults.iconToggleButtonColors(checkedContentColor = MaterialTheme.colorScheme.secondary)) {
                Icon(painterResource(R.drawable.poll), if (draft.polling) "Remove poll" else "Add poll")
            }
        }
        Text("$length / $limit", Modifier.padding(horizontal = 4.dp, vertical = 2.dp), maxLines = 1,
            fontSize = 13.sp, color = if (length > limit) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant)
    }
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
