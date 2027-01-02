package tech.fatline.core

import org.json.JSONObject

sealed interface ActivityRow { val at: Long }
data class Join(val fid: Long, val name: String, override val at: Long) : ActivityRow
data class BrowserSignIn(val key: String, val name: String, override val at: Long, val ended: Long?) : ActivityRow
data class Joined(val people: List<Join>) : ActivityRow { override val at = people.first().at }

// All three arrays come from the same authenticated Activity response. Never infer joins from
// the roster or browser history from a different endpoint.
private val browserName = Regex("(Chrome|Safari|Firefox|Edge|A browser)( on (Mac|Windows|Chromebook|Linux))?|Fatline for Mac")
private val handle = Regex("[a-zA-Z0-9_-]{1,64}|![0-9]{1,20}")

private fun JSONObject.positive(field: String): Long? {
    val value = opt(field)
    return if (value is Long || value is Int) (value as Number).toLong().takeIf { it > 0 } else null
}

internal fun JSONObject.objects(field: String): List<JSONObject> {
    val rows = optJSONArray(field) ?: return emptyList()
    return (0 until rows.length()).mapNotNull { rows.optJSONObject(it) }
}

private fun JSONObject.actorName(): String? = (opt("username") as? String)?.takeIf(handle::matches)

internal fun activityPage(
    result: JSONObject, viewer: Long, ownKey: String, first: Boolean, verify: (JSONObject) -> Post?,
): Page {
    val events = buildList<ActivityRow> {
        if (first) for (row in result.objects("browsers")) {
            val key = row.opt("key") as? String ?: continue
            if (key == ownKey || !key.matches(Regex("0x[0-9a-f]{64}"))) continue
            val added = row.positive("added") ?: continue
            if (!row.has("ended")) continue
            val ended = if (row.isNull("ended")) null else row.positive("ended") ?: continue
            val name = (row.opt("label") as? String)?.trim()?.takeIf(browserName::matches) ?: "A browser"
            add(BrowserSignIn(key, name, added, ended))
        }
        for (row in result.objects("joins")) {
            val id = row.positive("fid") ?: continue
            if (id != viewer) add(Join(id, row.actorName() ?: continue, row.positive("time") ?: continue))
        }
    }
    val posts = result.objects("items").mapNotNull { row ->
        val label = when (row.opt("kind")) {
            "reply" -> "Replied to you"
            "mention" -> "Mentioned you"
            "storyReply" -> "Replied to your story"
            "quote" -> "Quoted you"
            "like" -> {
                val people = row.objects("likers").mapNotNull { it.actorName() }.take(3)
                if (people.isEmpty()) return@mapNotNull null
                "Liked by " + people.joinToString { "@$it" }
            }
            else -> return@mapNotNull null
        }
        val post = verify(row.optJSONObject("post") ?: return@mapNotNull null) ?: return@mapNotNull null
        val at = if (row.opt("kind") == "like") row.positive("time") ?: return@mapNotNull null else post.time
        Entry(post, label, at = at)
    }
    return Page(posts, result.opt("next") as? String, 0, events, result.positive("seen"))
}

fun Page.activityRows(visible: List<Entry> = items): List<ActivityRow> {
    val sorted = (visible + events).sortedWith(compareByDescending<ActivityRow> { it.at }.thenBy {
        when (it) { is Entry -> 0; is BrowserSignIn -> 1; else -> 2 }
    })
    val groups = mutableListOf<ActivityRow>()
    val pending = mutableListOf<Join>()
    fun flush() {
        if (pending.isNotEmpty()) groups.add(Joined(pending.toList()))
        pending.clear()
    }
    for (row in sorted) {
        if (row is Join) {
            if (seen != null && row.at <= seen && (pending.firstOrNull()?.at ?: 0) > seen) flush()
            pending.add(row)
        } else {
            flush()
            groups.add(row)
        }
    }
    flush()
    return groups
}
