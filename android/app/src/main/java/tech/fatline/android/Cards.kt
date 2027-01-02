package tech.fatline.android

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import tech.fatline.core.*

private val shape = RoundedCornerShape(14.dp)

internal fun Home.name(fid: Long) = if (fid == 0L) "feedback" else members[fid]?.username ?: fid.toString()

/** A bar for each option: who chose it, how many, and yours darker. Tapping another bar moves your vote. */
@Composable
internal fun PollBars(client: Client, home: Home, poll: Poll, vote: (Int) -> Unit, voters: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    Column(Modifier.padding(top = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        poll.options.forEachIndexed { index, option ->
            val mine = poll.voted == index
            val share = if (poll.total == 0) 0f else poll.counts[index].toFloat() / poll.total
            val fill = if (mine) colors.secondaryContainer else colors.surfaceVariant
            val weight = if (mine) FontWeight.SemiBold else FontWeight.Normal
            Row(
                Modifier.fillMaxWidth().clip(shape)
                    .drawBehind { drawRoundRect(fill, size = Size(size.width * share, size.height), cornerRadius = CornerRadius(14.dp.toPx())) }
                    .then(if (poll.voted == null) Modifier.border(1.dp, colors.outlineVariant, shape) else Modifier)
                    .selectable(mine) { vote(index) }
                    .semantics { stateDescription = Polls.countText(poll.counts[index]) }
                    .heightIn(min = 48.dp).padding(horizontal = 12.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(option, Modifier.weight(1f), fontSize = 16.sp, fontWeight = weight)
                Faces(client, home, poll.fids[index])
                Text("${poll.counts[index]}", Modifier.clearAndSetSemantics {}, fontWeight = weight)
            }
        }
        if (poll.total == 0) Quiet(Polls.countText(0)) else
            Quiet(Polls.countText(poll.total), Modifier.clickable(onClickLabel = "Show who voted", onClick = voters)
                .heightIn(min = 40.dp).wrapContentHeight())
    }
}

private fun Modifier.selectable(selected: Boolean, onClick: () -> Unit) =
    clickable(role = androidx.compose.ui.semantics.Role.RadioButton, onClick = onClick).semantics { this.selected = selected }

@Composable
internal fun Faces(client: Client, home: Home, fids: List<Long>, ring: Dp = 0.dp) {
    // A ring of the page’s color keeps overlapping faces apart.
    if (fids.isNotEmpty()) Row(Modifier.offset(x = -ring).clearAndSetSemantics {}, horizontalArrangement = Arrangement.spacedBy((-6).dp - ring * 2)) {
        fids.forEach { Box(Modifier.background(MaterialTheme.colorScheme.background, CircleShape).padding(ring)) { Avatar(client, home.members[it], 22) } }
    }
}

/** Who chose each option, newest first, with you first in yours. */
@Composable
internal fun Voters(model: FatlineModel, post: Post, voters: List<Voter>?) {
    val poll = post.poll ?: return
    val you = requireNotNull(model.client).fid
    AlertDialog(
        onDismissRequest = { model.voters = null }, title = { Text(Polls.countText(poll.total)) },
        confirmButton = { TextButton({ model.voters = null }) { Text("Done") } },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                poll.options.forEachIndexed { index, option ->
                    Row(Modifier.padding(top = 12.dp).semantics(mergeDescendants = true) { heading() }) {
                        Text(option, Modifier.weight(1f), fontWeight = FontWeight.SemiBold)
                        Text("${poll.counts[index]}")
                    }
                    voters.orEmpty().filter { it.option == index }.sortedByDescending { it.fid == you }.forEach {
                        Text(if (it.fid == you) "You" else "@${it.username}", Modifier.padding(top = 6.dp))
                    }
                }
                if (voters == null) Quiet("Loading…", Modifier.padding(top = 12.dp))
            }
        },
    )
}

@Composable
private fun Card(open: (() -> Unit)?, content: @Composable ColumnScope.() -> Unit) = Column(
    Modifier.fillMaxWidth().clip(shape).background(MaterialTheme.colorScheme.surfaceVariant)
        .then(if (open != null) Modifier.clickable(onClick = open) else Modifier), content = content,
)

@Composable
internal fun QuoteCard(client: Client, home: Home, quote: Quote, open: ((Ref) -> Unit)?) {
    val post = quote.post
    Card(if (post == null || open == null) null else ({ open(post.ref) })) {
        if (post == null) Quiet("Quoted post unavailable", Modifier.padding(12.dp)) else {
            Column(Modifier.padding(12.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Avatar(client, home.members[post.ref.fid], 20)
                    Text(home.name(post.ref.fid), Modifier.weight(1f, fill = false), fontSize = 14.sp,
                        fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Ago(post.time, "· ")
                }
                if (post.text.isNotBlank()) Text(post.text, Modifier.padding(top = 4.dp), fontSize = 16.sp, lineHeight = 22.sp,
                    maxLines = 6, overflow = TextOverflow.Ellipsis)
                post.images.firstOrNull()?.let {
                    Spacer(Modifier.height(8.dp))
                    Photo(client, it, if (post.images.size == 1) "Quoted photo" else "First of ${post.images.size} quoted photos", post.ratios[it])
                }
            }
        }
    }
}

/** A page as it describes itself, with the address it really goes to. A post on X reads as a quoted post does. */
@Composable
internal fun LinkCard(card: LinkCard, open: (() -> Unit)?, picture: @Composable () -> Unit) {
    val post = XPost.of(card)
    val image = @Composable { modifier: Modifier ->
        Box(modifier.background(MaterialTheme.colorScheme.outlineVariant)) { picture() }
    }
    Card(open) {
        if (post != null) Column(Modifier.padding(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                val small = card.image != null && !card.wide
                if (small) image(Modifier.size(20.dp).clip(androidx.compose.foundation.shape.CircleShape))
                Text(post.name, Modifier.weight(1f, fill = false), fontSize = 14.sp, fontWeight = FontWeight.SemiBold,
                    maxLines = 1, overflow = TextOverflow.Ellipsis)
                Quiet("@${post.handle} · ${card.host}")
            }
            card.description?.let { Text(it, Modifier.padding(top = 4.dp), fontSize = 16.sp, lineHeight = 22.sp, maxLines = 8, overflow = TextOverflow.Ellipsis) }
            if (card.wide) image(Modifier.padding(top = 8.dp).fillMaxWidth().aspectRatio(1.91f).clip(shape))
        } else {
            if (card.wide) image(Modifier.fillMaxWidth().aspectRatio(1.91f))
            Row(Modifier.padding(12.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                if (card.image != null && !card.wide) image(Modifier.size(64.dp).clip(RoundedCornerShape(10.dp)))
                Column(Modifier.weight(1f)) {
                    card.title?.let { Text(it, fontWeight = FontWeight.SemiBold, maxLines = 2, overflow = TextOverflow.Ellipsis) }
                    card.description?.let { Text(it.replace('\n', ' '), fontSize = 14.sp, maxLines = 2, overflow = TextOverflow.Ellipsis) }
                    Quiet(card.host)
                }
            }
        }
    }
}
