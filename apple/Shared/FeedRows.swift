import ImageIO
import SwiftUI

@MainActor
private enum CastDateCache {
    private static let limit = 512
    private static var locale = Locale.current
    private static var timeZone = TimeZone.current
    private static var fullDates: [Int64: String] = [:]
    private static var monthDays: [Int64: String] = [:]

    private static func resetIfEnvironmentChanged() {
        let currentLocale = Locale.current
        let currentZone = TimeZone.current
        if currentLocale != locale || currentZone != timeZone {
            locale = currentLocale
            timeZone = currentZone
            fullDates.removeAll(keepingCapacity: true)
            monthDays.removeAll(keepingCapacity: true)
        }
    }

    static func fullDate(time: Int64, date: Date) -> String {
        resetIfEnvironmentChanged()
        if let cached = fullDates[time] { return cached }
        let formatted = date.formatted(date: .abbreviated, time: .shortened)
        if fullDates.count >= limit { fullDates.removeAll(keepingCapacity: true) }
        fullDates[time] = formatted
        return formatted
    }

    static func shortAge(time: Int64, date: Date, at now: Date) -> String {
        guard now.timeIntervalSince(date) >= 7 * 86_400 else {
            return FeedCast.shortAge(of: date, at: now)
        }
        resetIfEnvironmentChanged()
        if let cached = monthDays[time] { return cached }
        let formatted = FeedCast.shortAge(of: date, at: now)
        if monthDays.count >= limit { monthDays.removeAll(keepingCapacity: true) }
        monthDays[time] = formatted
        return formatted
    }
}

/// A cast's age, which ticks while the feed stays open so a new post doesn't read Now for minutes.
/// On a Mac, resting the pointer on it shows the full date in its place.
private struct CastTime: View {
    let cast: FeedCast

    private var fullDate: String { CastDateCache.fullDate(time: cast.time, date: cast.date) }

    var body: some View {
        TimelineView(.everyMinute) { context in
            Text(label(at: context.date))
                .font(FatlineStyle.post)
                .foregroundStyle(FatlineStyle.secondary)
                .fixedSize()
                .accessibilityLabel(fullDate)
        }
    }

    private func label(at now: Date) -> String {
        return CastDateCache.shortAge(time: cast.time, date: cast.date, at: now)
    }
}

/// A cast's text, built from plain text so nothing in a cast is read as Markdown.
private struct CastBodyText: View {
    let text: String
    /// Members the text mentions, whose @usernames open their cards on iPhone.
    var mentions: [String: UInt64]? = nil

    var body: some View {
        styled(Text(FeedCast.linkedText(text, mentions: mentions)))
    }

    private func styled(_ text: Text) -> some View {
        text
            .font(FatlineStyle.post)
            .lineSpacing(FatlineStyle.bodyLineSpacing)
            .fixedSize(horizontal: false, vertical: true)
            .textSelection(.disabled)
    }

}


/// What a picture's load task waits on: its canonical link, and for one that failed, the feed reads since.
struct PictureTry: Hashable {
    let url: URL?
    let round: Int

    private var identity: String? { url.map(CastImages.identity) }

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.round == rhs.round && lhs.identity == rhs.identity
    }

    func hash(into hasher: inout Hasher) {
        hasher.combine(identity)
        hasher.combine(round)
    }
}

/// A network's feedback where a member's picture would be: a speech bubble on the circle initials use.
struct FeedbackFace: View {
    var size = FatlineStyle.avatarSize
    /// The circle's fill, as CastAvatar's: paper where the face sits on the quiet color, as on a lit row or in a quote.
    var background = FatlineStyle.quiet
    @Environment(\.displayScale) private var displayScale

    var body: some View {
        Image(systemName: "text.bubble")
            .font(.system(size: size * FatlineStyle.feedbackGlyphShare, weight: .medium))
            .foregroundStyle(FatlineStyle.ink)
            .frame(width: size, height: size)
            .background(Circle().fill(background))
            // The same hairline as every other face beside it (CastAvatar).
            .overlay { Circle().strokeBorder(FatlineStyle.avatarRing, lineWidth: 1 / displayScale) }
    }
}

/// The author's picture, or until it loads or when there isn't one, their initials, or for a network's
/// member their generated picture.
struct CastAvatar: View {
    let url: URL?
    let handle: String
    var background = FatlineStyle.quiet
    var size = FatlineStyle.avatarSize
    /// Letters shown without a picture: one fits a small face, such as a quoted post's.
    var initials = 2
    /// For a network's member, the face shown without a picture in place of initials. Farcaster's faces
    /// keep their initials.
    var generated: GeneratedPicture? = nil
    /// Lazily derives `GeneratedPicture(handle:)` only when no avatar bitmap is available.
    var generatesFromHandle = false
    @Environment(\.displayScale) private var displayScale
    /// The picture loaded, with the canonical link it came from. A face that's kept while its link changes,
    /// as the story viewer's is from one person to the next, shows the new person, not the last one loaded.
    @State private var loaded: (identity: String, image: CGImage)?
    @State private var failed = false

    private static let maxPixels = 128

    var body: some View {
        let identity = url.map(CastImages.identity)
        let image = loaded.flatMap { $0.identity == identity ? $0.image : nil }
            ?? url.flatMap { CastImages.cached($0, maxPixels: Self.maxPixels) }
        Group {
            if let image {
                Image(decorative: image, scale: 1)
                    .resizable()
                    .interpolation(.high)
                    .scaledToFill()
            } else if let picture = generated ?? (generatesFromHandle ? GeneratedPicture(handle: handle) : nil) {
                GeneratedPictureView(picture: picture, size: size)
            } else {
                Text(String(handle.filter(\.isLetter).prefix(initials)).uppercased())
                    .font(FatlineStyle.metaStrong)
                    .foregroundStyle(FatlineStyle.secondary)
                    // The circle doesn't grow with Dynamic Type, so neither do its initials.
                    .dynamicTypeSize(...DynamicTypeSize.large)
            }
        }
        .frame(width: size, height: size)
        .background(background)
        .clipShape(.circle)
        .overlay { Circle().strokeBorder(FatlineStyle.avatarRing, lineWidth: 1 / displayScale) }
        // One that failed tries again after the next feed read.
        .task(id: PictureTry(url: url, round: failed ? CastImages.retryRound : 0)) {
            guard let url, let identity, image == nil else { return }
            let picture = await CastImages.load(url, maxPixels: Self.maxPixels)
            loaded = picture.map { (identity, $0) }
            failed = picture == nil
        }
    }
}

/// A picture attached to a cast. Tapping it on iPhone opens the cast's pictures full screen.
/// Clicking it on a Mac opens the full image in the browser.
struct CastPicture: View {
    /// How a picture takes its place.
    enum Layout {
        /// The Mac's: the column's width at its own shape, up to 4:5, shown whole inside that.
        case whole
        /// iPhone, one picture in a post: whole at its own shape, the column's width or narrower so it's
        /// no taller than `singlePictureHeight`, cropped past 1:2.
        case column
        /// iPhone, one of several in a row that swipes: the row's height, 3:4 to 1:1, cropped past that.
        case row
        /// iPhone, your post's picture on an Activity row: a small square, and not a button, since the
        /// row opens the replies.
        case activity
    }

    let url: URL
    /// Width over height, when the post said, so the picture takes its shape before it loads.
    var ratio: CGFloat? = nil
    var layout = Layout.whole
    /// Opens the picture viewer, on iPhone.
    var open: () -> Void = {}
    @State private var loaded: (identity: String, image: CGImage)?
    @State private var failed = false

    private static let placeholderRatio: CGFloat = 4 / 3
    /// The tallest a picture's box gets on a Mac. A taller picture is shown whole inside it.
    private static let tallestRatio: CGFloat = 4 / 5

    private var maxPixels: Int {
        if layout == .activity { return CastImages.activityPicturePixels }
        // A post with several pictures can have ten, so each is kept at the row's size.
        if layout == .row { return CastImages.rowPicturePixels(ratio: ratio) }
        return CastImages.feedPicturePixels
    }

    var body: some View {
        let identity = CastImages.identity(url)
        let image = loaded.flatMap { $0.identity == identity ? $0.image : nil }
            ?? CastImages.cached(url, maxPixels: maxPixels)
        Group {
            if layout == .activity {
                box(image)
            } else {
                opener { box(image) }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Open image")
            }
        }
        // One that failed tries again after the next feed read.
        .task(id: PictureTry(url: url, round: failed ? CastImages.retryRound : 0)) {
            guard image == nil else { return }
            let picture = await CastImages.load(url, maxPixels: maxPixels)
            loaded = picture.map { (identity, $0) }
            failed = picture == nil
        }
    }

    @ViewBuilder private func box(_ image: CGImage?) -> some View {
        let shape = image.map { CGFloat($0.width) / CGFloat(max($0.height, 1)) } ?? ratio
        switch layout {
        case .whole, .column:
            if failed && image == nil {
                Text("Image unavailable")
                    .font(FatlineStyle.meta)
                    .foregroundStyle(FatlineStyle.secondary)
                    .underline()
            } else if layout == .whole {
                FatlineStyle.quiet
                    .aspectRatio(max(shape ?? Self.placeholderRatio, Self.tallestRatio), contentMode: .fit)
                    .overlay { picture(image, fill: false) }
                    .clipShape(.rect(cornerRadius: FatlineStyle.cardRadius, style: .continuous))
                    .contentShape(.rect)
            } else {
                let kept = max(shape ?? Self.placeholderRatio, FatlineStyle.singlePictureTallest)
                FatlineStyle.quiet
                    .aspectRatio(kept, contentMode: .fit)
                    .overlay { picture(image, fill: true) }
                    .clipShape(.rect(cornerRadius: FatlineStyle.cardRadius, style: .continuous))
                    .contentShape(.rect)
                    .frame(maxWidth: (FatlineStyle.singlePictureHeight * kept).rounded())
            }
        case .row:
            let height = FatlineStyle.pictureRowHeight
            let kept = min(max(shape ?? FatlineStyle.pictureRowTallest, FatlineStyle.pictureRowTallest), FatlineStyle.pictureRowWidest)
            FatlineStyle.quiet
                .frame(width: (height * kept).rounded(), height: height)
                .overlay {
                    if failed && image == nil {
                        Text("Image unavailable")
                            .font(FatlineStyle.meta)
                            .foregroundStyle(FatlineStyle.secondary)
                    } else {
                        picture(image, fill: true)
                    }
                }
                .clipShape(.rect(cornerRadius: FatlineStyle.cardRadius, style: .continuous))
                .contentShape(.rect)
        case .activity:
            FatlineStyle.quiet
                .frame(width: FatlineStyle.activityPictureSize, height: FatlineStyle.activityPictureSize)
                .overlay { picture(image, fill: true) }
                .clipShape(.rect(cornerRadius: FatlineStyle.cardRadius, style: .continuous))
                .accessibilityHidden(true)
        }
    }

    @ViewBuilder private func picture(_ image: CGImage?, fill: Bool) -> some View {
        if let image {
            Image(decorative: image, scale: 1)
                .resizable()
                .interpolation(.high)
                .aspectRatio(contentMode: fill ? .fill : .fit)
        }
    }

    @ViewBuilder private func opener<Label: View>(@ViewBuilder _ label: () -> Label) -> some View {
        Button(action: open, label: label)
    }
}

/// The column beside an avatar, as a feed's row and the composer have it. Its top is the avatar's row's
/// top, so a row in it can tell when it's beside the avatar (`pastColumn`).
enum AvatarColumn {
    static let name = "avatar-column"
}

extension View {
    /// Marks the column beside an avatar, for `pastColumn`.
    func avatarColumn() -> some View {
        coordinateSpace(.named(AvatarColumn.name))
    }
}

/// A post's pictures as a feed shows them, as on X: one shows whole at its own shape, at the column's
/// leading edge, and two or more sit in a row that swipes. Tapping one opens them all in the picture viewer,
/// which zooms back into it. A feed's row has them, and so does a reply's in Activity.
struct CastPictures: View {
    let pictures: [FeedCast.Picture]
    /// Where a row of two or more starts: the text column in a feed, the gutter in an opened post.
    var leading = FatlineStyle.textColumn
    /// In a feed, beside the avatar's column (`avatarColumn`), which a row mustn't swipe over.
    var besideAvatar = false

    @State private var viewing = false
    /// The picture showing in the viewer, which it zooms back into when it closes.
    @State private var shown = 0
    @Namespace private var zoom

    var body: some View {
        Group {
            if pictures.count == 1, let only = pictures.first {
                CastPicture(url: only.url, ratio: only.ratio, layout: .column) { open(0) }
                    .matchedTransitionSource(id: 0, in: zoom) {
                        $0.clipShape(RoundedRectangle(cornerRadius: FatlineStyle.cardRadius, style: .continuous))
                    }
                    // One narrowed to its height sits at the text's edge, and only it opens the viewer.
                    .frame(maxWidth: .infinity, alignment: .leading)
            } else if pictures.count > 1 {
                CastPictureRow(pictures: pictures, shown: shown, zoom: zoom, leading: leading,
                               besideAvatar: besideAvatar, open: open)
            }
        }
        .fullScreenCover(isPresented: $viewing) {
            PictureViewer(urls: pictures.map(\.url), index: $shown)
                .navigationTransition(.zoom(sourceID: shown, in: zoom))
        }
    }

    private func open(_ index: Int) {
        shown = index
        viewing = true
    }
}

/// Two or more pictures in one row that swipes sideways, as on X: from the text column off the
/// screen's edge, under the avatar's column once swiped. Each picture stops on the text column, and
/// the last one at the gutter.
private struct CastPictureRow: View {
    let pictures: [FeedCast.Picture]
    /// The picture showing in the viewer. The row follows it, so closing the viewer zooms back into a
    /// picture that's on screen.
    let shown: Int
    let zoom: Namespace.ID
    /// Where the first picture starts: the text column in a feed, the gutter in an opened post.
    var leading = FatlineStyle.textColumn
    /// In a feed, beside the avatar's column (`avatarColumn`), which the row mustn't swipe over.
    var besideAvatar = false
    let open: (Int) -> Void
    @State private var position = ScrollPosition(idType: Int.self)

    var body: some View {
        ScrollView(.horizontal) {
            LazyHStack(spacing: FatlineStyle.itemGap) {
                ForEach(pictures.indices, id: \.self) { index in
                    CastPicture(url: pictures[index].url, ratio: pictures[index].ratio, layout: .row) { open(index) }
                        .matchedTransitionSource(id: index, in: zoom) {
                            $0.clipShape(RoundedRectangle(cornerRadius: FatlineStyle.cardRadius, style: .continuous))
                        }
                        .accessibilityLabel("Open image \(index + 1) of \(pictures.count)")
                }
            }
            .scrollTargetLayout()
        }
        .scrollIndicators(.hidden)
        .scrollTargetBehavior(.viewAligned)
        .scrollPosition($position)
        .frame(height: FatlineStyle.pictureRowHeight)
        .pastColumn(leading, clearingAvatar: besideAvatar)
        .onChange(of: shown) { _, index in position.scrollTo(id: index) }
    }
}

extension View {
    /// A sideways row that swipes past its column to both edges of the screen: `leading` past its
    /// leading edge, and the gutter past its trailing one. Content starts on the column. When
    /// `clearingAvatar`, while the row's top is beside the avatar (`avatarColumn`), as under a post with
    /// no text, it keeps to the column instead of swiping over the picture.
    func pastColumn(_ leading: CGFloat, clearingAvatar: Bool = false) -> some View {
        modifier(PastColumn(leading: leading, clearingAvatar: clearingAvatar))
    }
}

private struct PastColumn: ViewModifier {
    let leading: CGFloat
    let clearingAvatar: Bool
    @State private var besideAvatar = false

    func body(content: Content) -> some View {
        // Out of the avatar's way, the row keeps to its column, so a tap there still reaches the avatar.
        let reach = clearingAvatar && besideAvatar ? 0 : leading
        content
            .contentMargins(.leading, reach, for: .scrollContent)
            .contentMargins(.trailing, FatlineStyle.gutter, for: .scrollContent)
            .padding(.leading, -reach)
            .padding(.trailing, -FatlineStyle.gutter)
            // Only the reach changes, which doesn't move the row's top, so this settles in one pass.
            .onGeometryChange(for: Bool.self) { proxy in
                proxy.frame(in: .named(AvatarColumn.name)).minY < FatlineStyle.avatarTopInset + FatlineStyle.avatarSize
            } action: { besideAvatar = $0 }
    }
}

extension EnvironmentValues {
    /// Opens a member's card, on a network's screens on iPhone. Nil where there's no card to open.
    @Entry var openMember: ((UInt64) -> Void)? = nil
    /// Opens a quoted post by its hash, on a network's screens on iPhone. Nil where it can't.
    @Entry var openQuote: ((String) -> Void)? = nil
    /// Opens the story a post replies to, from its line, where stories show. Nil where they don't.
    @Entry var openStory: ((NetworkPost.StoryReply) -> Void)? = nil
}

/// A quoted post, in a quiet card as a link's is. A network's shows as X shows one (option A on the
/// canvas's Quote posts page): the author's picture, name, and time on one line, the text at full size,
/// and its first picture to the card's edges; tapping it opens the post. One that's gone says so.
struct QuoteCard: View {
    let quote: FeedCast.Quote
    /// The network serving the quoted post's pictures, as `FeedCast.mediaHost`.
    let mediaHost: String?
    var highlighted = false
    /// Room on the name's line for something over the card's corner, such as the composer's ×.
    var trailingRoom: CGFloat = 0

    @Environment(\.openQuote) private var openQuote

    var body: some View {
        if let openQuote, let hash = quote.hash, quote.deleted != true {
            Button { openQuote(hash) } label: { card.contentShape(.rect) }
                .buttonStyle(.plain)
                .accessibilityHint("Opens the post")
        } else {
            card
        }
    }

    private var card: some View {
        Group {
            if quote.deleted == true {
                Text("This post was deleted")
                    .font(FatlineStyle.post)
                    .foregroundStyle(FatlineStyle.secondary)
                    .padding(FatlineStyle.groupGap)
            } else {
                network
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(highlighted ? FatlineStyle.paper : FatlineStyle.quiet)
        .clipShape(.rect(cornerRadius: FatlineStyle.cardRadius, style: .continuous))
        .accessibilityElement(children: .combine)
    }

    private var network: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: FatlineStyle.castGap) {
                HStack(spacing: FatlineStyle.itemGap) {
                    Group {
                        if quote.isFeedback {
                            FeedbackFace(size: FatlineStyle.quoteAvatarSize, background: highlighted ? FatlineStyle.quiet : FatlineStyle.paper)
                        } else {
                            CastAvatar(url: quote.avatar.flatMap { FeedCast.picture($0, mediaHost: mediaHost) }, handle: quote.handle,
                                       background: highlighted ? FatlineStyle.quiet : FatlineStyle.paper,
                                       size: FatlineStyle.quoteAvatarSize, initials: 1, generatesFromHandle: true)
                                .screenshotHiddenPicture(size: FatlineStyle.quoteAvatarSize)
                        }
                    }
                    .accessibilityHidden(true)
                    TimelineView(.everyMinute) { context in
                        let age = quote.time.map {
                            " · " + CastDateCache.shortAge(time: $0, date: Date(timeIntervalSince1970: TimeInterval($0)), at: context.date)
                        } ?? ""
                        Text("\(Text(verbatim: quote.handle).font(FatlineStyle.metaStrong))\(Text(verbatim: age).foregroundStyle(FatlineStyle.secondary))")
                            .font(FatlineStyle.meta)
                            .lineLimit(1)
                            .screenshotHiddenName(background: highlighted ? FatlineStyle.paper : FatlineStyle.quiet)
                    }
                }
                .padding(.trailing, trailingRoom)
                if !quote.text.isEmpty {
                    Text(verbatim: quote.text)
                        .font(FatlineStyle.post)
                        .lineSpacing(FatlineStyle.bodyLineSpacing)
                        .lineLimit(FatlineStyle.quoteLines)
                        .truncationMode(.tail)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(FatlineStyle.groupGap)
            if let url = quote.picture.flatMap({ FeedCast.picture($0, mediaHost: mediaHost) }) {
                QuotePicture(url: url, highlighted: highlighted)
            }
        }
        .foregroundStyle(FatlineStyle.ink)
    }

}

/// A quoted post's first picture: the card's width at 16:9, cropped to fill, under its text.
private struct QuotePicture: View {
    let url: URL
    let highlighted: Bool
    @State private var loaded: (identity: String, image: CGImage)?
    @State private var failed = false

    var body: some View {
        let identity = CastImages.identity(url)
        let image = loaded.flatMap { $0.identity == identity ? $0.image : nil }
            ?? CastImages.cached(url, maxPixels: CastImages.feedPicturePixels)
        Rectangle()
            .fill(highlighted ? FatlineStyle.quiet : FatlineStyle.line)
            .aspectRatio(FatlineStyle.quotePictureRatio, contentMode: .fit)
            .overlay {
                if let image {
                    Image(decorative: image, scale: 1)
                        .resizable()
                        .interpolation(.high)
                        .scaledToFill()
                }
            }
            .clipped()
            .accessibilityHidden(true)
            .task(id: PictureTry(url: url, round: failed ? CastImages.retryRound : 0)) {
                guard image == nil else { return }
                let picture = await CastImages.load(url, maxPixels: CastImages.feedPicturePixels)
                loaded = picture.map { (identity, $0) }
                failed = picture == nil
            }
    }
}

struct CastRow: View {
    let cast: FeedCast
    let handle: String
    /// What the author did, after their name, as in "@alice replied".
    var action: String? = nil
    /// Above the name: `postTop` in a network's feed and under a post, where reply and like sit under the text.
    var topInset = FatlineStyle.rowPadding
    /// Zero when something sits under the row's text, like reply and like.
    var bottomInset = FatlineStyle.rowPadding
    /// While the row's menu is open.
    var highlighted = false
    /// False inside a row that paints the same background itself, under a feed stack's line, which then
    /// shows through (NetworkPostRow).
    var paintsBackground = true
    /// A symbol on the avatar's corner that says what kind of row this is, as in Activity on iPhone.
    var badge: String? = nil
    /// Whose post a reply in the feed answers, for the line under the name.
    var replyingTo: String? = nil
    /// In place of the name and what they did, as a like's several names in Activity.
    var title: Text? = nil
    /// One quiet line under the header, cut short at its end, as the post a like in Activity is on.
    var summary: String? = nil
    /// An opened post on iPhone, laid out as X lays one out.
    var opened = false
    /// Opens the author's card, from their picture or name.
    var openAuthor: (() -> Void)? = nil

    /// On a Mac the links inside a cast's text are separate controls, which combining would hide.
    private var hasTextLinks: Bool {
        false
    }

    var body: some View {
        let links = cast.webLinks
        Group {
            if opened { openedLayout } else { listLayout }
        }
        .padding(.horizontal, FatlineStyle.gutter)
        .padding(.top, topInset)
        .padding(.bottom, bottomInset)
        .frame(maxWidth: .infinity, alignment: .leading)
        // The long-press preview lifts the row off the feed, so it carries the feed's paper with it.
        .background { if paintsBackground { highlighted ? FatlineStyle.quiet : FatlineStyle.paper } }
        .contentShape(.rect)
        .accessibilityElement(children: links.isEmpty && cast.pictures.isEmpty && !hasTextLinks ? .combine : .contain)
    }

    /// A feed's row: the picture on the gutter, and everything else in the text column beside it.
    private var listLayout: some View {
        HStack(alignment: .top, spacing: FatlineStyle.avatarGap) {
            authorAvatar
                .padding(.top, FatlineStyle.avatarTopInset)
            VStack(alignment: .leading, spacing: FatlineStyle.castGap) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    names
                        .frame(maxWidth: .infinity, alignment: .leading)
                    CastTime(cast: cast)
                }
                if let replyingTo {
                    Text("Replying to \(Text(verbatim: replyingTo).font(FatlineStyle.metaStrong))")
                        .font(FatlineStyle.meta)
                        .foregroundStyle(FatlineStyle.secondary)
                        .screenshotHiddenName(background: highlighted ? FatlineStyle.quiet : FatlineStyle.paper)
                }
                if let summary {
                    Text(verbatim: summary)
                        .font(FatlineStyle.post)
                        .foregroundStyle(FatlineStyle.secondary)
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
                content(pictureLeading: FatlineStyle.textColumn, besideAvatar: true)
            }
            .avatarColumn()
        }
    }

    /// An opened post, as X shows one: the name centered beside the picture, then the text, pictures,
    /// and links from gutter to gutter. The post's own view puts any link card and the full time under it.
    private var openedLayout: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: FatlineStyle.avatarGap) {
                authorAvatar
                names
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            VStack(alignment: .leading, spacing: FatlineStyle.castGap) {
                content(pictureLeading: FatlineStyle.gutter)
            }
            // 12 under the name. Pictures bring 4 of their own.
            .padding(.top, cast.text.isEmpty && !cast.pictures.isEmpty ? FatlineStyle.itemGap : FatlineStyle.groupGap)
        }
    }

    private var avatar: some View {
        Group {
            if cast.isFeedback {
                // Feedback isn't a member: its speech bubble, as in Activity, with no picture to hide.
                FeedbackFace(background: highlighted ? FatlineStyle.paper : FatlineStyle.quiet)
            } else {
                CastAvatar(url: cast.avatarURL, handle: handle, background: highlighted ? FatlineStyle.paper : FatlineStyle.quiet,
                           generatesFromHandle: cast.mediaHost != nil)
                    .screenshotHiddenPicture()
            }
        }
        .overlay(alignment: .bottomTrailing) {
            if let badge { CastBadge(symbol: badge) }
        }
        .accessibilityHidden(true)
    }

    /// The picture, which opens the author's card where there is one.
    @ViewBuilder private var authorAvatar: some View {
        if let openAuthor {
            avatar
                .contentShape(.circle)
                .onTapGesture(perform: openAuthor)
        } else {
            avatar
        }
    }

    /// The name, which opens the author's card too, or the names a row was given in its place.
    @ViewBuilder private var names: some View {
        let background = highlighted ? FatlineStyle.quiet : FatlineStyle.paper
        if let title {
            title.screenshotHiddenName(background: background)
        } else if let openAuthor {
            header.screenshotHiddenName(background: background).onTapGesture(perform: openAuthor)
        } else {
            header.screenshotHiddenName(background: background)
        }
    }

    /// The text, pictures, links, and quoted post. Two or more pictures swipe from `pictureLeading`, and
    /// not over the avatar when `besideAvatar`.
    @ViewBuilder private func content(pictureLeading: CGFloat, besideAvatar: Bool = false) -> some View {
        let pictures = cast.pictures
        if !cast.text.isEmpty {
            CastBodyText(text: cast.text, mentions: cast.mentions)
        }
        // 8 under the text, and the row's own padding under the pictures.
        if !pictures.isEmpty {
            CastPictures(pictures: pictures, leading: pictureLeading, besideAvatar: besideAvatar)
                .padding(.top, FatlineStyle.castGap)
        }
        ForEach(cast.webLinks, id: \.self) { url in
            Link(destination: url) {
                // Two lines always fit a host this short, and a longer one gets as many as it needs.
                Text(verbatim: FeedCast.label(for: url))
                    .font(FatlineStyle.post)
                    .underline()
                    .lineLimit((url.host()?.count ?? 0) > 30 ? nil : 2)
                    .truncationMode(.tail)
            }
            .tint(FatlineStyle.action)
            .foregroundStyle(FatlineStyle.action)
        }
        if let quote = cast.quote {
            QuoteCard(quote: quote, mediaHost: cast.mediaHost, highlighted: highlighted)
                .padding(.top, FatlineStyle.castGap)
        }
    }

    /// The name, bold, and what they did, in regular weight. One text, so a long line wraps as a sentence.
    private var header: Text {
        let name = Text(verbatim: handle).font(FatlineStyle.postStrong)
        guard let action else { return name }
        return Text("\(name) \(Text(action).font(FatlineStyle.post))")
    }
}

/// When a post was sent, in full, as X shows it under an opened post: "1:55 AM · Nov 24, 2026".
struct CastFullTime: View {
    let date: Date

    var body: some View {
        Text(verbatim: "\(date.formatted(date: .omitted, time: .shortened)) · \(date.formatted(.dateTime.month(.abbreviated).day().year()))")
            .font(FatlineStyle.meta)
            .foregroundStyle(FatlineStyle.secondary)
    }
}

/// What an Activity row is, on its avatar's corner: a filled circle with a paper ring, hanging just
/// past the avatar. The notifications step puts a bell on the network's mark the same way.
struct CastBadge: View {
    let symbol: String

    var body: some View {
        Image(systemName: symbol)
            .font(FatlineStyle.badgeGlyph)
            .foregroundStyle(FatlineStyle.actionInk)
            .frame(width: FatlineStyle.badgeSize, height: FatlineStyle.badgeSize)
            .background(FatlineStyle.action, in: .circle)
            .padding(FatlineStyle.unreadRing)
            .background(FatlineStyle.paper, in: .circle)
            .offset(x: FatlineStyle.badgeOverhang + FatlineStyle.unreadRing, y: FatlineStyle.badgeOverhang + FatlineStyle.unreadRing)
    }
}

/// A label over a group of rows, such as New in Activity.
struct SectionLabel: View {
    let text: String

    var body: some View {
        Text(text)
            .font(FatlineStyle.metaStrong)
            .foregroundStyle(FatlineStyle.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, FatlineStyle.gutter)
            .padding(.top, FatlineStyle.gutter)
            .padding(.bottom, FatlineStyle.castGap)
            .accessibilityAddTraits(.isHeader)
    }
}


/// Stays above the feed until the problem clears, because a feed that's quietly old looks like a quiet
/// day. Clicking or tapping it asks again. It uses the same columns as a cast row, with the mark where an avatar goes.
struct FeedProblemBanner: View {
    private let title: String
    private let detail: (Date) -> String
    let checking: Bool
    /// True when trying again can't help yet, so the banner isn't a button.
    private var waits = false
    let retry: () -> Void

    /// A network's problem: what went wrong, and how old the posts showing are. One that lasts until
    /// `ends`, the network's daily limit, says when reading starts again and offers no try, since one
    /// before then can't help.
    init(message: String, lastRead: Date?, ends: Date? = nil, checking: Bool, retry: @escaping () -> Void) {
        title = message
        let next = ends.map { "Reading starts again at \($0.formatted(date: .omitted, time: .shortened))." } ?? "\(Platform.pressVerb) to try again."
        detail = { now in (lastRead.map { "Showing posts from \(Self.age(now.timeIntervalSince($0))) ago. " } ?? "") + next }
        self.checking = checking && ends == nil
        waits = ends != nil
        self.retry = retry
    }

    var body: some View {
        Button(action: retry) {
            HStack(alignment: .top, spacing: FatlineStyle.avatarGap) {
                Image(systemName: "exclamationmark")
                    .font(FatlineStyle.markGlyph)
                    .foregroundStyle(FatlineStyle.actionInk)
                    .frame(width: FatlineStyle.avatarSize, height: FatlineStyle.avatarSize)
                    .background(FatlineStyle.action, in: .circle)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                        .font(FatlineStyle.bodyStrong)
                        .foregroundStyle(FatlineStyle.ink)
                    TimelineView(.periodic(from: .now, by: 30)) { context in
                        Text(checking ? "Checking…" : detail(context.date))
                            .font(FatlineStyle.meta)
                            .foregroundStyle(FatlineStyle.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.horizontal, FatlineStyle.gutter)
            .padding(.vertical, FatlineStyle.rowPadding)
            .background(FatlineStyle.quiet)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(checking)
        // Not disabled while it waits: that would dim words that are still the news.
        .allowsHitTesting(!waits)
        .accessibilityElement(children: .combine)
        .accessibilityHint("Checks for new posts")
        .accessibilityIdentifier("feed-problem")
    }

    static func age(_ seconds: TimeInterval) -> String {
        let minutes = max(1, Int(seconds / 60))
        if minutes < 60 { return "\(minutes) min" }
        if minutes < 1440 { return "\(minutes / 60) hr" }
        let days = minutes / 1440
        return days == 1 ? "1 day" : "\(days) days"
    }
}

struct CastDivider: View {
    var body: some View {
        FatlineDivider(inset: FatlineStyle.gutter)
    }
}

/// A status line inside a list. It starts on the same column as cast text.
struct FeedMessage: View {
    let text: String
    var color = FatlineStyle.secondary

    var body: some View {
        Text(text)
            .font(FatlineStyle.meta)
            .foregroundStyle(color)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.leading, FatlineStyle.textColumn)
            .padding(.trailing, FatlineStyle.gutter)
            .padding(.vertical, FatlineStyle.rowPadding)
    }
}
