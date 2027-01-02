package tech.fatline.android

import android.content.ContentResolver
import android.content.Intent
import android.net.Uri
import android.os.Parcelable
import androidx.compose.runtime.*
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import tech.fatline.core.*

/** What another app sent: some text, one web link, or one photo with its caption. */
internal data class Shared(val text: String = "", val link: String? = null, val photo: Uri? = null)

/** Null when it isn’t something a post can hold. Any app can send this, so nothing in it is trusted. */
internal fun shared(intent: Intent, own: String): Shared? = runCatching {
    if (intent.action != Intent.ACTION_SEND) return null
    val type = intent.type?.lowercase() ?: return null
    val words = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()
    when {
        type == "text/plain" -> words?.let(SharedText::parse)?.let { Shared(it.text, it.link) }
        type.startsWith("image/") -> {
            @Suppress("DEPRECATION") val photo = intent.getParcelableExtra<Parcelable>(Intent.EXTRA_STREAM) as? Uri
            val from = photo?.authority
            // file:// and this app’s own files would be read with this app’s access, not the sender’s.
            if (photo?.scheme != ContentResolver.SCHEME_CONTENT || from.isNullOrEmpty() || '@' in from ||
                from == own || from.startsWith("$own.")) null
            else Shared(words?.trim()?.takeIf { it.length <= 20_000 }.orEmpty(), photo = photo)
        }
        else -> null
    }
}.getOrNull()

/** Exactly what would be signed. While it is unchanged, a retry sends the same signed post. */
internal data class Content(
    val text: String, val photos: List<Uri>, val options: List<String>?, val quote: Ref?, val links: List<String>,
)

/** Something being written. The model holds it, so turning the phone keeps it, and it belongs to one account. */
internal class Draft(val story: Boolean = false, val reply: Post? = null, val shared: Shared? = null) {
    var author: Identity? = null
    var text by mutableStateOf(shared?.text.orEmpty().let { TextFieldValue(it, TextRange(it.length)) })
    var photos by mutableStateOf(listOfNotNull(shared?.photo))
    var polling by mutableStateOf(false)
    val options = mutableStateListOf(*Array(Polls.MAX) { "" })
    var quote by mutableStateOf<Post?>(null)
    /** Looking up a post whose link was typed, which becomes a quote. */
    var finding by mutableStateOf(false)
    val unquotable = mutableStateListOf<String>()
    val removed = mutableStateListOf<String>()
    val cards = mutableStateMapOf<String, LinkCard>()
    val pictures = mutableStateMapOf<String, ByteArray>()
    var unsent: Pair<Content, Submission>? = null

    /** As on iPhone, shared text is posted as it came: no poll, quote or mentions. */
    val plain get() = story || shared != null || reply?.story == true
    val kept get() = options.map(String::trim).filter(String::isNotEmpty)
    val length get() = characters(if (polling) Polls.draft(text.text.trim(), kept) else text.text.trim())
    val link get() = (shared?.link ?: Links.card(text.text).takeIf { !story && !polling && reply == null })?.takeIf { it !in removed }

    fun canPoll(home: Home) = home.polls && reply == null && !plain && photos.isEmpty() && quote == null

    fun quotable(network: Network) = if (plain || polling || quote != null) null else
        Links.quote(text.text, network)?.takeIf { it.first.hash !in unquotable }

    fun content() = Content(
        text.text.trim(), if (polling) emptyList() else photos, if (polling) kept else null, quote?.ref, listOfNotNull(link),
    )

    fun ready(limit: Int): Boolean {
        val words = text.text.isNotBlank()
        if (finding || length > limit) return false
        return if (polling) words && options.take(Polls.MIN).all(String::isNotBlank)
        else words || photos.isNotEmpty() || quote != null || link != null
    }
}
