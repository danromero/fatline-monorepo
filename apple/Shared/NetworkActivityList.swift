import SwiftUI

/// What Activity has read, for one visit: the replies and mentions, and on iPhone likes, where New
/// ends, and for an admin how many are waiting to join.
@MainActor
@Observable
final class NetworkActivityState {
    private(set) var items: [NetworkActivity.Item] = []
    /// For an admin: errors from members' apps and feedback copies, newest first.
    private(set) var inbox: [NetworkInboxItem] = []
    /// On iPhone: the browsers signed in to your account here lately, newest first.
    private(set) var browsers: [NetworkBrowserNote] = []
    /// On iPhone: who joined, newest first.
    private(set) var joins: [NetworkJoin] = []
    private(set) var loaded = false
    private(set) var failure: String?
    /// The newest reply or mention Activity had shown when this visit began. Ones after it are New.
    private(set) var seenBefore: Int64?
    /// The same for likes, by when each post was last liked, which has a seen time of its own.
    private(set) var likesSeenBefore: Int64?
    /// The same for joins, which have a seen time of their own too.
    private(set) var joinsSeenBefore: Int64?
    private(set) var waiting = 0

    /// A visit begins. Call it before `load`, which marks everything seen. What the poll or the last
    /// visit read shows at once, so the list is there while `load` brings it up to date.
    func begin(_ model: NetworkModel) {
        if !model.keptActivity.isEmpty { items = model.keptActivity }
        inbox = model.inbox
        browsers = model.browsers
        joins = model.joins
        seenBefore = model.activitySeen
        likesSeenBefore = model.likesSeen
        joinsSeenBefore = model.joinsSeen
    }

    /// Reading Activity marks it seen, which clears its dot. A read called off, as when you leave the
    /// tab mid-load, isn't a failure: the list stays as it was until the next visit reads again.
    func load(_ model: NetworkModel, admin: Bool) async {
        do {
            items = try await model.activity()
            inbox = model.inbox
            browsers = model.browsers
            joins = model.joins
            failure = nil
        } catch is CancellationError {
            return
        } catch {
            failure = error.localizedDescription
        }
        if admin { waiting = (try? await model.waitingRequests()) ?? waiting }
        loaded = true
    }

    func isNew(_ item: NetworkActivity.Item) -> Bool {
        (item.isLike ? likesSeenBefore : seenBefore).map { item.when > $0 } ?? false
    }

    /// Errors and feedback are seen with replies and mentions.
    func isNew(_ item: NetworkInboxItem) -> Bool {
        seenBefore.map { item.time > $0 } ?? false
    }

    /// A browser that signed in is seen with replies and mentions, by when a device approved it.
    func isNew(_ browser: NetworkBrowserNote) -> Bool {
        seenBefore.map { browser.added > $0 } ?? false
    }

    /// Joins sharing a line are new when the newest of them is.
    func isNew(_ joins: [NetworkJoin]) -> Bool {
        guard let newest = joins.first else { return false }
        return joinsSeenBefore.map { newest.time > $0 } ?? false
    }

    func isNew(_ entry: NetworkActivityEntry) -> Bool {
        switch entry {
        case .activity(let item): isNew(item)
        case .inbox(let item): isNew(item)
        case .browser(let browser): isNew(browser)
        case .joined(let joins): isNew(joins)
        }
    }

    /// Activity's rows, newest first: its items, and among them by time an admin's errors and feedback,
    /// the browsers signed in to your account, and who joined.
    func entries(admin: Bool) -> [NetworkActivityEntry] {
        NetworkActivityEntry.merged(items, admin ? inbox : [], browsers, joins, joinsSeen: joinsSeenBefore)
    }
}

/// One of Activity's rows: a post's, for an admin an error from a member's app or a feedback copy,
/// a browser signed in to your account, or who joined.
enum NetworkActivityEntry: Identifiable, Hashable {
    case activity(NetworkActivity.Item)
    case inbox(NetworkInboxItem)
    case browser(NetworkBrowserNote)
    /// Newest first. Joins with nothing between them share a row: "ava and jules joined".
    case joined([NetworkJoin])

    var id: String {
        switch self {
        case .activity(let item): item.id
        case .inbox(let item): "inbox \(item.id)"
        case .browser(let browser): "browser \(browser.id)"
        case .joined(let joins): "joined " + joins.map { "\($0.fid)@\($0.time)" }.joined(separator: " ")
        }
    }

    /// Where the row sits. A browser's is when a device approved it, signed out since or not, and joins
    /// sharing a row are where the newest is.
    var when: Int64 {
        switch self {
        case .activity(let item): item.when
        case .inbox(let item): item.time
        case .browser(let browser): browser.added
        case .joined(let joins): joins.first?.time ?? 0
        }
    }

    /// The lists, each newest first already, as one, newest first. At the same time an item goes first,
    /// then an error or feedback, then a browser, then a join. Joins with nothing between them share a row,
    /// unless one is new and the other was seen (`joinsSeen`), so New never names someone seen before.
    static func merged(_ items: [NetworkActivity.Item], _ inbox: [NetworkInboxItem],
                       _ browsers: [NetworkBrowserNote] = [], _ joins: [NetworkJoin] = [],
                       joinsSeen: Int64? = nil) -> [NetworkActivityEntry] {
        let all = merged(merged(merged(items.map(NetworkActivityEntry.activity), inbox.map(NetworkActivityEntry.inbox)),
                                browsers.map(NetworkActivityEntry.browser)),
                         joins.map { NetworkActivityEntry.joined([$0]) })
        guard !joins.isEmpty else { return all }
        var shared: [NetworkActivityEntry] = []
        for entry in all {
            let isNew = { (join: NetworkJoin) in joinsSeen.map { join.time > $0 } ?? false }
            if case .joined(let next) = entry, case .joined(let before)? = shared.last,
               let last = before.last, let first = next.first, isNew(last) == isNew(first) {
                shared[shared.count - 1] = .joined(before + next)
            } else {
                shared.append(entry)
            }
        }
        return shared
    }

    /// Two lists, each newest first already, as one. At the same time the first list's goes first.
    private static func merged(_ first: [NetworkActivityEntry], _ second: [NetworkActivityEntry]) -> [NetworkActivityEntry] {
        guard !second.isEmpty else { return first }
        var merged: [NetworkActivityEntry] = []
        merged.reserveCapacity(first.count + second.count)
        var (i, j) = (0, 0)
        while i < first.count || j < second.count {
            if j == second.count || (i < first.count && first[i].when >= second[j].when) {
                merged.append(first[i])
                i += 1
            } else {
                merged.append(second[j])
                j += 1
            }
        }
        return merged
    }
}

/// A browser's line in Activity, and what tapping one that's still signed in asks. The name is one
/// the web app makes, or "A browser", never the browser's own choice of words (`NetworkBrowserNote.name`).
enum NetworkBrowserLine {
    /// What it did, after its name: "Chrome on Mac signed in", and once it's signed out for good,
    /// "Chrome on Mac signed in, then signed out".
    static func action(_ browser: NetworkBrowserNote) -> String {
        browser.isSignedIn ? "signed in" : "signed in, then signed out"
    }

    /// "Sign out Chrome on Mac?"
    static func question(_ browser: NetworkBrowserNote) -> String {
        "Sign out \(browser.name)?"
    }

    static let consequence = "It won’t be able to read or post here until you sign it in again."
    static let confirm = "Sign Out"
}

/// A like's row in Activity: who liked your post, and the post on one line.
enum NetworkLikeRow {
    /// A piece of the header. Names are bold, the words around them aren't.
    struct Piece: Equatable {
        let text: String
        var isName = false
    }

    /// "helen liked your post", "helen and theo…", "helen, theo, and sana…", and past three names,
    /// "helen, theo, and 3 others…". `names` are the newest likers, newest first.
    static func header(names: [String], count: Int, reply: Bool, story: Bool = false) -> [Piece] {
        people(names: names, count: count) + [Piece(text: story ? " liked your story" : reply ? " liked your reply" : " liked your post")]
    }

    /// "sam joined", "ava and jules joined", and past three, "ava, jules, and 2 others joined", for joins
    /// in Activity. `names` are everyone in the row, newest first.
    static func joined(names: [String]) -> [Piece] {
        people(names: Array(names.prefix(3)), count: names.count) + [Piece(text: " joined")]
    }

    /// "helen", "helen and theo", "helen, theo, and sana", and past three names, "helen, theo, and
    /// 3 others", for likes and for "sam joined". `names` are the newest first.
    static func people(names: [String], count: Int) -> [Piece] {
        let count = max(count, names.count)
        // Everyone by name up to three, or else two names and the rest as a number.
        let shown = count <= names.count ? Array(names.prefix(count)) : Array(names.prefix(2))
        let others = count - shown.count
        var parts = shown.map { Piece(text: $0, isName: true) }
        if others > 0 { parts.append(Piece(text: others == 1 ? "1 other" : "\(others) others")) }
        var pieces: [Piece] = []
        for (index, part) in parts.enumerated() {
            if index > 0 {
                let last = index == parts.count - 1
                pieces.append(Piece(text: parts.count == 2 ? " and " : last ? ", and " : ", "))
            }
            pieces.append(part)
        }
        return pieces
    }

    /// The liked post on one line: its text, or for one without, its link, or that it's a picture.
    static func summary(of post: NetworkPost) -> String {
        let text = post.text.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespaces)
        if !text.isEmpty { return text }
        if let link = post.embeds.first(where: { $0.type == "link" })?.url.flatMap(URL.init(string:)) {
            return FeedCast.label(for: link)
        }
        let pictures = post.embeds.filter { $0.type == "image" }.count
        if pictures > 0 { return pictures == 1 ? "Picture" : "\(pictures) pictures" }
        if post.embeds.contains(where: { $0.type == "post" }) { return "Quoted post" }
        return post.parent == nil ? "Post" : "Reply"
    }

    /// A post's line on iPhone, where its pictures show, a liked post's first at the row's trailing edge
    /// and a reply's, mention's or quote's in full: none for a post that's only pictures, since they
    /// say it. Otherwise its link, or that it quotes a post, as `summary` says.
    static func caption(of post: NetworkPost, pictureShown: Bool) -> String? {
        let onlyPictures = post.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && !post.embeds.contains { $0.type == "link" } && post.embeds.contains { $0.type == "image" }
        return pictureShown && onlyPictures ? nil : summary(of: post)
    }
}

/// An Activity row on iPhone, as on X: what happened as a glyph in the avatar's column, the people's
/// pictures over one sentence that ends in when, a line of the post, and either a reply's own pictures
/// in full under it or your post's first picture at the trailing edge.
struct NetworkActivityRow: View {
    struct Person: Hashable {
        let fid: UInt64
        let url: URL?
        let handle: String
    }

    @Environment(\.openMember) private var openMember

    let glyph: String
    var glyphColor = FatlineStyle.action
    /// Whose pictures sit over the sentence. With none, as for a browser, the glyph centers on the words.
    let people: [Person]
    /// A name that isn't a member's, such as a browser's, ahead of the sentence: plain text on one
    /// line, cut short where the row ends. The sentence goes under it when both don't fit.
    var subject: String? = nil
    /// Names bold, the words around them regular. After a `subject`, what it did, with no space first.
    let sentence: Text
    let date: Date
    /// For a like, your post, in gray on up to two lines. For a reply or mention, their words.
    let line: String?
    var lineIsTheirs = false
    /// Under the line, in gray: an error's request, status, and build.
    var detail: String? = nil
    /// A reply's, mention's or quote's own pictures, in full as the feed shows them, which open in the
    /// picture viewer. Without them a picture-only reply would be a sentence and nothing else.
    var pictures: [FeedCast.Picture] = []
    let picture: FeedCast.Picture?
    /// A reply's or mention's own post, for the feed's Reply and Like under its words (the Likes
    /// page's A, picked November 29, 2026). Nil for likes and joins, which have none.
    var actions: NetworkPost? = nil
    /// What Reply does: opens the post's conversation, as the row does.
    var reply: () -> Void = {}
    /// After a like goes through, so Activity reads its copy of the post again.
    var liked: () async -> Void = {}

    var body: some View {
        HStack(alignment: .center, spacing: FatlineStyle.gutter) {
            HStack(alignment: people.isEmpty ? .center : .top, spacing: FatlineStyle.avatarGap) {
                Image(systemName: glyph)
                    .font(FatlineStyle.rowGlyph)
                    .foregroundStyle(glyphColor)
                    .frame(width: FatlineStyle.avatarSize, height: FatlineStyle.activityAvatarSize)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: FatlineStyle.itemGap) {
                    if !people.isEmpty { faces }
                    VStack(alignment: .leading, spacing: FatlineStyle.castGap) {
                        TimelineView(.everyMinute) { context in
                            // No-break spaces keep the time with the sentence's last word.
                            let age = Text(verbatim: "\u{00A0}·\u{00A0}" + FeedCast.shortAge(of: date, at: context.date))
                                .font(FatlineStyle.body)
                                .foregroundStyle(FatlineStyle.secondary)
                            if let subject {
                                let name = Text(verbatim: subject).font(FatlineStyle.bodyStrong)
                                // On one line when it all fits. Otherwise the name keeps one line of its own, cut
                                // short at the row's edge, and the rest reads on under it as a sentence that wrapped.
                                ViewThatFits(in: .horizontal) {
                                    Text("\(name)\(Text(verbatim: " ").font(FatlineStyle.body))\(sentence)\(age)")
                                        .lineLimit(1)
                                    VStack(alignment: .leading, spacing: FatlineStyle.bodyLineSpacing) {
                                        name
                                            .lineLimit(1)
                                            .truncationMode(.tail)
                                        Text("\(sentence)\(age)")
                                            .lineSpacing(FatlineStyle.bodyLineSpacing)
                                            .fixedSize(horizontal: false, vertical: true)
                                    }
                                }
                            } else {
                                Text("\(sentence)\(age)")
                                    .lineSpacing(FatlineStyle.bodyLineSpacing)
                                    .fixedSize(horizontal: false, vertical: true)
                                    .screenshotHiddenName(background: FatlineStyle.paper)
                            }
                        }
                        if let line {
                            Text(verbatim: line)
                                .font(FatlineStyle.body)
                                .lineSpacing(FatlineStyle.bodyLineSpacing)
                                .foregroundStyle(lineIsTheirs ? FatlineStyle.ink : FatlineStyle.secondary)
                                .lineLimit(lineIsTheirs ? nil : 2)
                                .truncationMode(.tail)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        if let detail {
                            Text(verbatim: detail)
                                .font(FatlineStyle.meta)
                                .foregroundStyle(FatlineStyle.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        // 8 under the words, as in a feed. A row of several swipes from the text column.
                        if !pictures.isEmpty {
                            CastPictures(pictures: pictures)
                                .padding(.top, FatlineStyle.castGap)
                        }
                        if let actions {
                            NetworkActivityActions(post: actions, reply: reply, liked: liked)
                                // Right under the words, as the feed's are.
                                .padding(.top, -FatlineStyle.castGap)
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            if let picture {
                CastPicture(url: picture.url, ratio: picture.ratio, layout: .activity)
            }
        }
        .padding(.horizontal, FatlineStyle.gutter)
        .padding(.top, FatlineStyle.rowPadding)
        // Under Reply and Like, the feed's 4: their 44-point targets take the rest.
        .padding(.bottom, actions == nil ? FatlineStyle.rowPadding : FatlineStyle.castGap)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(FatlineStyle.paper)
    }

    /// Their pictures in a row, each over the next, with a paper ring between them.
    private var faces: some View {
        HStack(spacing: -FatlineStyle.activityAvatarOverlap) {
            ForEach(Array(people.enumerated()), id: \.offset) { index, person in
                let isFeedback = person.fid == MentionSuggestions.feedbackFID
                Group {
                    if isFeedback {
                        FeedbackFace(size: FatlineStyle.activityAvatarSize)
                    } else {
                        CastAvatar(url: person.url, handle: person.handle, size: FatlineStyle.activityAvatarSize,
                                   generated: GeneratedPicture(handle: person.handle))
                            .screenshotHiddenPicture(size: FatlineStyle.activityAvatarSize)
                    }
                }
                .background { Circle().fill(FatlineStyle.paper).padding(-FatlineStyle.unreadRing) }
                .contentShape(.circle)
                // Each picture opens its person's card; the rest of the row opens the post. Feedback isn't a member.
                .onTapGesture { if !isFeedback { openMember?(person.fid) } }
                .zIndex(Double(people.count - index))
            }
        }
        .accessibilityHidden(true)
    }
}

/// Reply and Like under a reply or mention in Activity: the feed's, in 64-point slots whose icons start
/// on the text column, a 44-point target in 36 points of the row. A like shows at once and stays until
/// Activity's next read has it.
struct NetworkActivityActions: View {
    let post: NetworkPost
    let reply: () -> Void
    let liked: () async -> Void

    @Environment(NetworkModel.self) private var model
    /// The like as tapped, shown until the network's answer replaces it.
    @State private var pending: (liked: Bool, likes: Int)?

    private var isLiked: Bool { pending?.liked ?? post.liked }
    private var likes: Int { pending?.likes ?? post.likes }

    var body: some View {
        HStack(spacing: 0) {
            slot(symbol: "bubble.left", count: post.replies, color: FatlineStyle.secondary, action: reply)
                .accessibilityLabel("Reply")
                .accessibilityValue(post.replies == 1 ? "1 reply" : "\(post.replies) replies")
            slot(symbol: isLiked ? "heart.fill" : "heart", count: likes, color: isLiked ? FatlineStyle.action : FatlineStyle.secondary, action: like)
                .accessibilityLabel(isLiked ? "Unlike" : "Like")
                .accessibilityValue(likes == 1 ? "1 like" : "\(likes) likes")
                .accessibilityIdentifier("activity-like")
        }
        .font(FatlineStyle.meta)
        .foregroundStyle(FatlineStyle.secondary)
        // Each slot insets its icon by 12, so the icons start on the text column.
        .padding(.leading, -FatlineStyle.groupGap)
        .padding(.vertical, -FatlineStyle.castGap)
    }

    private func slot(symbol: String, count: Int, color: Color, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: FatlineStyle.actionIconGap) {
                Image(systemName: symbol)
                    .font(FatlineStyle.post)
                    .foregroundStyle(color)
                if count > 0 { Text("\(count)").monospacedDigit() }
            }
            .padding(.leading, FatlineStyle.groupGap)
            .frame(minWidth: FatlineStyle.actionSlotWidth, minHeight: FatlineStyle.buttonHitHeight, alignment: .leading)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }

    private func like() {
        Platform.haptic(.pick)
        let now = !isLiked
        pending = (now, max(0, likes + (now ? 1 : -1)))
        Task {
            await model.toggleLike(post, liked: !now)
            await liked()
            pending = nil
        }
    }
}

/// Activity's rows, in both apps: what arrived since the last look under New, and the rest under
/// Earlier. Each row opens the post it's about, and an admin sees requests to join first. iPhone's
/// rows are X's (`NetworkActivityRow`); on a Mac a reply shows the post it answers in a quiet card. On
/// iPhone a browser signed in to your account has a line too, which asks whether to sign it out. It
/// goes inside the screen's own scrolling stack.
struct NetworkActivityList: View {
    let activity: NetworkActivityState
    let model: NetworkModel
    let membership: NetworkMembership
    let open: (NetworkPost) -> Void
    /// iPhone: everyone a row of several joins names, as a list.
    var openJoined: ([NetworkJoin]) -> Void = { _ in }
    /// iPhone: Liked by, from a like row, with how many liked the post. Without it a like row opens the post.
    var openLikers: ((NetworkPost, Int) -> Void)? = nil
    /// iPhone's Fatline row: unread, it's first under New after requests to join; read, it sits under
    /// Earlier at its time. The Mac has none yet.
    var update: ReleaseUpdate? = nil
    /// What's New, from the Fatline row.
    var openUpdate: () -> Void = {}

    @Environment(\.openURL) private var openURL
    @Environment(\.openMember) private var openMember
    @State private var opening = false
    @State private var problem: String?
    /// The browser whose line was tapped, by its key, while the app asks whether to sign it out.
    @State private var askingAbout: String?
    /// The browser being signed out, by its key.
    @State private var signingOut: String?

    var body: some View {
        let entries = activity.entries(admin: membership.isAdmin)
        let new = entries.filter(activity.isNew)
        let earlier = entries.filter { !activity.isNew($0) }
        let waiting = membership.isAdmin ? activity.waiting : 0
        let unread = update.flatMap { $0.isNew ? $0 : nil }
        let read = update.flatMap { $0.isNew ? nil : $0 }
        let above = read.map { read in earlier.filter { $0.when >= read.when } } ?? earlier
        let below = read.map { read in earlier.filter { $0.when < read.when } } ?? []
        let hasNew = waiting > 0 || !new.isEmpty || unread != nil
        let hasEarlier = !earlier.isEmpty || read != nil
        Group {
            if let failure = activity.failure {
                FeedMessage(text: failure, color: FatlineStyle.danger)
            } else if activity.loaded && entries.isEmpty && waiting == 0 && update == nil {
                FeedMessage(text: "No activity yet")
            }
            if hasNew {
                SectionLabel(text: "New")
                if waiting > 0 {
                    requests(waiting)
                    if unread != nil || !new.isEmpty || hasEarlier { CastDivider() }
                }
                if let unread {
                    updateRow(unread)
                    if !new.isEmpty || hasEarlier { CastDivider() }
                }
                rows(new, last: !hasEarlier)
            }
            if hasEarlier {
                if hasNew { SectionLabel(text: "Earlier") }
                rows(above, last: read == nil)
                if let read {
                    updateRow(read)
                    if !below.isEmpty { CastDivider() }
                    rows(below, last: true)
                }
            }
        }
        .alert("Something went wrong", isPresented: Binding(get: { problem != nil }, set: { if !$0 { problem = nil } })) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(problem ?? "")
        }
    }

    @ViewBuilder private func rows(_ entries: [NetworkActivityEntry], last: Bool) -> some View {
        ForEach(entries) { entry in
            switch entry {
            case .activity(let item):
                // The post itself, not the one it answers: iPhone opens its conversation with it lit, however
                // deep, and the Mac opens what it answers with it among the replies.
                // A story's likers are in its Seen by, so its like row opens the story.
                let likers = item.isLike && !item.post.isStory ? openLikers : nil
                Button {
                    if let likers { likers(item.post, item.count ?? item.likers?.count ?? 0) } else { open(item.post) }
                } label: {
                    row(item)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityHint(likers == nil ? "Opens the replies" : "Shows who liked it")
            case .inbox(let item):
                inboxRow(item)
            case .browser(let browser):
                browserRow(browser)
            case .joined(let joins):
                joinRow(joins)
            }
            if !(last && entry.id == entries.last?.id) { CastDivider() }
        }
    }

    /// For an admin: an error from a member's app or a feedback copy, which opens it on the admin pages.
    @ViewBuilder private func inboxRow(_ item: NetworkInboxItem) -> some View {
        let handle = model.handle(for: item.fid, named: item.username)
        Button { manage(item) } label: {
            NetworkActivityRow(glyph: item.isError ? "exclamationmark.triangle.fill" : "text.bubble.fill",
                               glyphColor: item.isError ? FatlineStyle.danger : FatlineStyle.action,
                               people: [.init(fid: item.fid, url: avatar(for: item.fid), handle: handle)],
                               sentence: Text("\(Text(verbatim: handle).font(FatlineStyle.bodyStrong))\(Text(verbatim: item.isError ? " hit an error" : " sent feedback").font(FatlineStyle.body))"),
                               date: Date(timeIntervalSince1970: TimeInterval(item.time)),
                               line: item.text, lineIsTheirs: true, detail: item.detail, picture: nil)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(opening)
        .accessibilityHint("Opens it on the admin pages in Safari")
    }

    /// Who joined: "sam joined", or "ava and jules joined" for joins with nothing between them, their
    /// faces over the words. A row of one opens their card; a row of several opens the list of them all,
    /// since the row shows three faces at most. Each face opens its own card.
    @ViewBuilder private func joinRow(_ joins: [NetworkJoin]) -> some View {
        if let newest = joins.first {
            let names = joins.map { model.handle(for: $0.fid, named: $0.username) }
            Button { if joins.count > 1 { openJoined(joins) } else { openMember?(newest.fid) } } label: {
                NetworkActivityRow(glyph: "person.fill.badge.plus",
                                   people: zip(joins, names).prefix(3).map { .init(fid: $0.fid, url: avatar(for: $0), handle: $1) },
                                   sentence: title(NetworkLikeRow.joined(names: names)),
                                   date: Date(timeIntervalSince1970: TimeInterval(newest.time)), line: nil, picture: nil)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityHint(joins.count > 1 ? "Shows everyone who joined" : "Opens their card")
        }
    }

    /// A browser signed in to your account here: "Chrome on Mac signed in". One that's still signed in
    /// asks before signing it out; one that was signed out is only a record, and does nothing.
    @ViewBuilder private func browserRow(_ browser: NetworkBrowserNote) -> some View {
        let row = NetworkActivityRow(glyph: "desktopcomputer", glyphColor: browser.isSignedIn ? FatlineStyle.action : FatlineStyle.secondary,
                                     people: [], subject: browser.name,
                                     sentence: Text(verbatim: NetworkBrowserLine.action(browser)).font(FatlineStyle.body),
                                     date: Date(timeIntervalSince1970: TimeInterval(browser.added)), line: nil, picture: nil)
        if browser.isSignedIn {
            Button { askingAbout = browser.key } label: {
                row.contentShape(.rect)
            }
            .buttonStyle(.plain)
            .disabled(signingOut != nil)
            .accessibilityHint("Asks before signing it out")
            .confirmationDialog(Text(verbatim: NetworkBrowserLine.question(browser)),
                                isPresented: Binding(get: { askingAbout == browser.key }, set: { if !$0 { askingAbout = nil } }),
                                titleVisibility: .visible) {
                Button(NetworkBrowserLine.confirm, role: .destructive) { signOut(browser) }
            } message: {
                Text(verbatim: NetworkBrowserLine.consequence)
            }
        } else {
            row
        }
    }

    /// Ends the browser's key, then reads Activity again, so its line says it signed out. A failure
    /// shows as this screen's others do, in an alert, and the line stays as it was.
    private func signOut(_ browser: NetworkBrowserNote) {
        signingOut = browser.key
        Task {
            do {
                try await model.signOut(browser)
                await activity.load(model, admin: membership.isAdmin)
            } catch is CancellationError {
            } catch {
                problem = error.localizedDescription
            }
            signingOut = nil
        }
    }

    @ViewBuilder private func updateRow(_ update: ReleaseUpdate) -> some View {
        Button(action: openUpdate) {
            ReleaseNoteRow(update: update)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityHint("Opens What’s New")
    }

    @ViewBuilder private func row(_ item: NetworkActivity.Item) -> some View {
        phoneRow(item)
    }

    /// X's row: a like names its likers over your post, with its first picture at the trailing edge. A
    /// reply, mention or quote shows their words and pictures in full, and when it has no pictures of its
    /// own, the first of the post it answers or quotes at the trailing edge.
    @ViewBuilder private func phoneRow(_ item: NetworkActivity.Item) -> some View {
        let date = Date(timeIntervalSince1970: TimeInterval(item.when))
        if item.isLike, let likers = item.likers, !likers.isEmpty {
            let names = likers.map { model.handle(for: $0.fid, named: $0.username) }
            let header = NetworkLikeRow.header(names: names, count: item.count ?? names.count,
                                               reply: item.parent != nil || item.post.parent != nil, story: item.post.isStory)
            let picture = model.firstPicture(of: item.post)
            NetworkActivityRow(glyph: "heart.fill",
                               people: zip(likers, names).map { NetworkActivityRow.Person(fid: $0.fid, url: avatar(for: $0.fid), handle: $1) },
                               sentence: title(header), date: date,
                               line: NetworkLikeRow.caption(of: item.post, pictureShown: picture != nil),
                               picture: picture)
        } else {
            let reply = item.kind == "reply" || item.isStoryReply
            let quote = item.kind == "quote"
            let handle = model.handle(for: item.post.fid)
            let cast = model.cast(for: item.post)
            // Their words, without the link of your post they quote, which the row's picture and sentence say.
            let text = cast.text.trimmingCharacters(in: .whitespacesAndNewlines)
            // Their pictures show in full. Without any, your post's sits at the trailing edge: the one a
            // reply answers or a quote quotes, or your story a reply to it answers while it's live. A
            // mention has none of yours.
            let theirs = cast.pictures
            let yours = theirs.isEmpty && (reply || quote) ? item.parent.flatMap { $0.deleted ? nil : $0 } : nil
            NetworkActivityRow(glyph: reply ? "arrowshape.turn.up.left.fill" : quote ? "quote.bubble.fill" : "at",
                               people: [.init(fid: item.post.fid, url: avatar(for: item.post.fid), handle: handle)],
                               sentence: Text("\(Text(verbatim: handle).font(FatlineStyle.bodyStrong))\(Text(verbatim: Self.action(item)).font(FatlineStyle.body))"),
                               date: date,
                               line: text.isEmpty ? NetworkLikeRow.caption(of: item.post, pictureShown: !theirs.isEmpty) : text,
                               lineIsTheirs: true, pictures: theirs,
                               picture: yours.flatMap { model.firstPicture(of: $0) },
                               actions: item.post.deleted ? nil : item.post,
                               reply: { open(item.post) },
                               liked: { await activity.load(model, admin: membership.isAdmin) })
        }
    }

    /// A member's picture, from the network's own host.
    private func avatar(for fid: UInt64) -> URL? {
        guard let link = model.members.first(where: { $0.fid == fid })?.avatar, let host = model.selectedHost else { return nil }
        return FeedCast.networkMediaURL(link, host: host)
    }

    /// Someone who joined: their picture as the members list has it, which is newer, or else as the join came.
    private func avatar(for join: NetworkJoin) -> URL? {
        guard let host = model.selectedHost,
              let link = model.members.first(where: { $0.fid == join.fid })?.avatar ?? join.avatar else { return nil }
        return FeedCast.networkMediaURL(link, host: host)
    }

    @ViewBuilder private func macRow(_ item: NetworkActivity.Item) -> some View {
        if item.isLike, let newest = item.likers?.first {
            // The newest liker's picture, at the newest like's time, over your post's text on one line.
            let names = (item.likers ?? []).map { model.handle(for: $0.fid, named: $0.username) }
            let header = NetworkLikeRow.header(names: names, count: item.count ?? names.count,
                                               reply: item.parent != nil || item.post.parent != nil)
            CastRow(cast: FeedCast(hash: item.post.hash, fid: newest.fid, time: item.when, text: "",
                                   avatar: model.members.first { $0.fid == newest.fid }?.avatar, mediaHost: model.selectedHost),
                    handle: names.first ?? "", badge: "heart.fill", title: title(header),
                    summary: NetworkLikeRow.summary(of: item.post))
        } else {
            CastRow(cast: cast(for: item), handle: model.handle(for: item.post.fid),
                    action: String(Self.action(item).dropFirst()),
                    badge: item.kind == "reply" || item.isStoryReply ? "arrowshape.turn.up.left.fill" : item.kind == "quote" ? "quote.bubble.fill" : "at")
        }
    }

    /// What they did, after their name: " replied", " mentioned you", or " quoted your post" (or reply).
    static func action(_ item: NetworkActivity.Item) -> String {
        switch item.kind {
        case "reply": " replied"
        case "storyReply": " replied to your story"
        case "quote": item.parent?.parent == nil ? " quoted your post" : " quoted your reply"
        default: " mentioned you"
        }
    }

    /// One text, names bold, so a long header wraps as a sentence.
    private func title(_ pieces: [NetworkLikeRow.Piece]) -> Text {
        pieces.reduce(Text(verbatim: "")) { text, piece in
            Text("\(text)\(Text(verbatim: piece.text).font(piece.isName ? FatlineStyle.bodyStrong : FatlineStyle.body))")
        }
    }

    /// For an admin: how many are waiting to join, which opens the admin pages in the browser.
    private func requests(_ waiting: Int) -> some View {
        Button { manage() } label: {
            HStack(spacing: FatlineStyle.avatarGap) {
                NetworkMark(name: membership.title, icon: membership.icon)
                VStack(alignment: .leading, spacing: 0) {
                    Text(waiting == 1 ? "1 request to join" : "\(waiting) requests to join")
                        .font(FatlineStyle.bodyStrong)
                    Text("Manage Network")
                        .font(FatlineStyle.meta)
                        .foregroundStyle(FatlineStyle.secondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "arrow.up.right")
                    .font(FatlineStyle.metaStrong)
                    .foregroundStyle(FatlineStyle.secondary)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, FatlineStyle.gutter)
            .padding(.vertical, FatlineStyle.rowPadding)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(opening)
        .accessibilityElement(children: .combine)
        .accessibilityHint("Opens the admin pages in Safari")
        .accessibilityIdentifier("activity-requests")
    }

    /// The post, quoting the one it answers. A quote shows the post it quotes already.
    private func cast(for item: NetworkActivity.Item) -> FeedCast {
        var cast = model.cast(for: item.post)
        if item.kind == "reply", let parent = item.parent, !parent.deleted {
            cast.quote = FeedCast.Quote(fid: parent.fid, handle: model.handle(for: parent.fid), text: parent.text)
        }
        return cast
    }

    /// The one-time link to the admin pages, at `item` when there is one. A failure shows as the Mac's
    /// toast, or an alert on iPhone.
    private func manage(_ item: NetworkInboxItem? = nil) {
        opening = true
        Task {
            do {
                let link = if let item { try await model.adminLink(to: item) } else { try await model.adminLink() }
                openURL(link)
            } catch {
                problem = error.localizedDescription
            }
            opening = false
        }
    }
}
