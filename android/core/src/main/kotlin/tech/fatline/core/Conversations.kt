package tech.fatline.core

/**
 * How conversations are laid out, from NetworkThreads.swift and NetworkConversation.swift. A line in the avatar
 * column joins a reply only to what it answers. Where there is no line, the row says whom it answers.
 */
sealed interface Row {
    /** [run] continues the post as one. [replyingTo] is a FID, or [UNAVAILABLE] when what it answers isn’t here. */
    data class Item(
        val post: Post, val above: Boolean = false, val below: Boolean = false,
        val run: List<Post> = emptyList(), val replyingTo: Long? = null,
    ) : Row
    /** Faces and “N replies”, with the line dotted through it while closed. */
    data class More(val under: Ref, val count: Int, val fids: List<Long>, val open: Boolean = false) : Row
    /** “Show more” under replies opened in place. */
    data class NextPage(val under: Ref) : Row
    /** “Show more” in the chain above an opened reply. */
    data object Earlier : Row

    companion object { const val UNAVAILABLE = -1L }
}

/** Each post’s line goes on exactly when the next row takes it up. */
private fun joined(rows: List<Row>) = rows.mapIndexed { i, row ->
    val next = rows.getOrNull(i + 1)
    if (row !is Row.Item) row
    else row.copy(below = if (next is Row.Item) next.above else next != null)
}

/** One conversation in the feed, in the order the network sent it. */
data class Stack(
    val post: Post?, val run: List<Post>, val replies: List<Post>, val behind: Int = 0, val faces: List<Long> = emptyList(),
    val id: Ref,
) {
    val posts get() = listOfNotNull(post) + run + replies

    fun rows(clock: Long = 0): List<Row> {
        val live = { post: Post -> (post.ends ?: Long.MAX_VALUE) > clock }
        val root = post?.takeIf(live)
        // Without a post that checks out there is nothing for its run to continue.
        val continuing = if (root == null) emptyList() else run.filter(live)
        val rest = (if (root == null) run.filter(live) else emptyList()) + replies.filter(live)
        val rows = mutableListOf<Row>()
        if (root != null) rows += Row.Item(root, run = continuing)
        if (behind > 0) rows += Row.More(id, behind, faces)
        val above = listOfNotNull(root) + continuing
        rest.forEachIndexed { i, reply ->
            val answers = (above + rest.take(i)).find { it.ref == reply.parent }
            // Faces stand for the replies between, so the line runs through them into the first.
            val line = if (i == 0) rows.isNotEmpty() && (behind > 0 || answers != null) else reply.parent == rest[i - 1].ref
            rows += Row.Item(reply, above = line, replyingTo = when {
                line || reply.parent == null -> null
                answers != null -> answers.ref.fid
                else -> Row.UNAVAILABLE
            })
        }
        return joined(rows)
    }
}

/** A post’s own screen: what it answers above it, and under it one stack for each reply to it, oldest first. */
class Conversation(
    root: Post?, replies: List<Post>, focus: Ref, opened: Map<Ref, Int> = emptyMap(), wholeChain: Boolean = false,
) {
    val focus: Post?
    val ancestors: List<Row>
    val stacks: List<List<Row>>

    init {
        val order = compareBy<Post>({ it.time }, { it.ref.hash })
        val sorted = replies.filter { it.parent != null && it.ref != root?.ref }.distinctBy { it.ref }.sortedWith(order)
        val index = sorted.associateBy { it.ref }
        val children = sorted.groupBy { it.parent }
        this.focus = index[focus] ?: root
        val chain = generateSequence(index[focus]?.parent) { index[it]?.parent }.take(sorted.size + 1)
            .mapNotNull(index::get).toList().asReversed()
        val top = root?.takeIf { it.ref != this.focus?.ref }
        ancestors = joined(buildList {
            if (top != null) add(Row.Item(top))
            val shown = if (chain.size > 1 && !wholeChain) chain.takeLast(1).also { add(Row.Earlier) } else chain
            shown.forEach { post ->
                val previous = lastOrNull()
                val line = previous is Row.Earlier || (previous as? Row.Item)?.post?.ref == post.parent
                add(Row.Item(post, above = line, replyingTo = if (line) null else Row.UNAVAILABLE))
            }
        }).let { rows ->
            val last = rows.lastOrNull() as? Row.Item
            if (last == null) rows else rows.dropLast(1) + last.copy(below = last.post.ref == this.focus?.parent)
        }

        fun under(ref: Ref): List<Post> {
            val found = children[ref].orEmpty().toMutableList()
            var at = 0
            while (at < found.size) found += children[found[at++].ref].orEmpty()
            return found.sortedWith(order)
        }
        // A reply whose parent was deleted or didn’t check out still shows, and says so.
        val lost = if (top != null) emptyList() else sorted.filter { it.parent != focus && it.parent !in index && it.parent != root?.ref }
        stacks = (children[this.focus?.ref ?: focus].orEmpty() + lost).distinct().sortedWith(order).map { reply ->
            stack(reply, under(reply.ref), index, opened[reply.ref], reply in lost)
        }
    }

    private fun stack(reply: Post, under: List<Post>, index: Map<Ref, Post>, pages: Int?, lost: Boolean): List<Row> {
        val rows = mutableListOf<Row>(Row.Item(reply, replyingTo = if (lost) Row.UNAVAILABLE else null))
        fun add(posts: List<Post>) = posts.forEachIndexed { i, post ->
            val line = i == 0 || post.parent == posts[i - 1].ref
            rows += Row.Item(post, above = line, replyingTo = if (line || post.parent == reply.ref) null else post.parent?.fid)
        }
        if (under.size <= 2) add(under) else {
            val newest = under.last()
            val between = newest.parent?.takeIf { it != reply.ref }?.let(index::get)
            val shown = listOfNotNull(between, newest)
            val fids = under.asReversed().filter { it !in shown }.map { it.ref.fid }.distinct().take(FACES)
            rows += Row.More(reply.ref, under.size - shown.size, fids, pages != null)
            if (pages == null) add(shown) else {
                add(under.take(pages * PAGE))
                if (under.size > pages * PAGE) rows += Row.NextPage(reply.ref)
            }
        }
        return joined(rows)
    }

    companion object {
        const val PAGE = 10
        const val FACES = 5
    }
}
