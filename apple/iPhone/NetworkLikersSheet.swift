import SwiftUI

/// The post whose Liked by is showing, with how many liked it for the title, and whether the post itself
/// heads the list: from Activity it does, and opens the post; from an opened post it needn't.
struct NetworkLikersTarget: Identifiable, Hashable {
    let post: NetworkPost
    let count: Int
    var showsPost = false

    var id: String { post.hash }
}

extension View {
    /// Shows Liked by for `target`. A member's row opens their card, and the post's line `openPost`, each
    /// once the sheet has gone, so a second sheet doesn't open over a leaving one.
    func likersSheet(_ target: Binding<NetworkLikersTarget?>, openPost: @escaping (NetworkPost) -> Void = { _ in }) -> some View {
        modifier(LikersSheetHost(target: target, openPost: openPost))
    }
}

private struct LikersSheetHost: ViewModifier {
    @Binding var target: NetworkLikersTarget?
    let openPost: (NetworkPost) -> Void

    @Environment(\.openMember) private var openMember
    /// What to do once the sheet has gone.
    @State private var afterward: (() -> Void)?

    func body(content: Content) -> some View {
        content.sheet(item: $target, onDismiss: {
            afterward?()
            afterward = nil
        }) { shown in
            NetworkLikersSheet(post: shown.post, count: shown.count,
                               openPost: shown.showsPost ? {
                                   afterward = { openPost(shown.post) }
                                   target = nil
                               } : nil,
                               openMember: { fid in
                                   afterward = { openMember?(fid) }
                                   target = nil
                               })
        }
    }
}

/// Liked by: everyone who liked a post, newest first, a page at a time, as Seen by lists a story's
/// viewers (the Stories canvas's Likes page, picked November 29, 2026). Read when it opens and never
/// kept, since likes come and go.
struct NetworkLikersSheet: View {
    let post: NetworkPost
    let count: Int
    /// Opens the post from the line at the top; nil leaves the line out.
    let openPost: (() -> Void)?
    let openMember: (UInt64) -> Void

    @Environment(NetworkModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var likers: [NetworkLikers.Liker] = []
    @State private var next: String?
    @State private var loaded = false
    @State private var loadingMore = false
    @State private var failure: String?

    var body: some View {
        NavigationStack {
            ScrollView {
                LazyVStack(spacing: 0) {
                    if let openPost {
                        postLine(openPost)
                        FatlineDivider(inset: FatlineStyle.gutter)
                    }
                    if loaded, likers.isEmpty {
                        Text(failure ?? "Nobody has liked it yet.")
                            .font(FatlineStyle.body)
                            .foregroundStyle(failure == nil ? FatlineStyle.secondary : FatlineStyle.danger)
                            .padding(FatlineStyle.sectionGap)
                    }
                    ForEach(likers) { liker in
                        if liker.id != likers.first?.id {
                            FatlineDivider(inset: FatlineStyle.gutter).padding(.leading, FatlineStyle.avatarSize + FatlineStyle.avatarGap)
                        }
                        row(liker)
                            .onAppear { if liker.id == likers.last?.id { Task { await loadMore() } } }
                    }
                }
            }
            .overlay {
                if !loaded { ProgressView() }
            }
            .fatlineTitle("Liked by \(max(count, likers.count))")
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done", systemImage: "checkmark") { dismiss() }
                }
            }
            .background(FatlineStyle.paper.ignoresSafeArea())
        }
        .presentationDetents([.medium, .large])
        .task { await load() }
    }

    /// The post, in gray on up to two lines, with its first picture at the trailing edge, as Activity's
    /// like row shows it.
    private func postLine(_ open: @escaping () -> Void) -> some View {
        Button(action: open) {
            HStack(spacing: FatlineStyle.gutter) {
                Text(verbatim: NetworkLikeRow.summary(of: post))
                    .font(FatlineStyle.body)
                    .lineSpacing(FatlineStyle.bodyLineSpacing)
                    .foregroundStyle(FatlineStyle.secondary)
                    .lineLimit(2)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if let picture = model.firstPicture(of: post) {
                    CastPicture(url: picture.url, ratio: picture.ratio, layout: .activity)
                }
            }
            .padding(.horizontal, FatlineStyle.gutter)
            .padding(.vertical, FatlineStyle.rowPadding)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityHint("Opens the post")
        .accessibilityIdentifier("likers-post")
    }

    private func row(_ liker: NetworkLikers.Liker) -> some View {
        let name = model.handle(for: liker.fid, named: liker.username)
        // Feedback, which likes every post saved as feedback, isn't a member and has no card.
        let isFeedback = liker.fid == MentionSuggestions.feedbackFID
        return Button { if !isFeedback { openMember(liker.fid) } } label: {
            HStack(spacing: FatlineStyle.avatarGap) {
                Group {
                    if isFeedback {
                        FeedbackFace(size: FatlineStyle.avatarSize)
                    } else {
                        CastAvatar(url: liker.avatar.flatMap { link in model.selectedHost.flatMap { FeedCast.networkMediaURL(link, host: $0) } },
                                   handle: name, generated: GeneratedPicture(handle: name))
                    }
                }
                .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 0) {
                    Text(verbatim: name)
                        .font(FatlineStyle.bodyStrong)
                        .lineLimit(1)
                    Text(verbatim: FeedCast.shortAge(of: Date(timeIntervalSince1970: TimeInterval(liker.time)), at: .now))
                        .font(FatlineStyle.meta)
                        .foregroundStyle(FatlineStyle.secondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .foregroundStyle(FatlineStyle.ink)
            .padding(.horizontal, FatlineStyle.gutter)
            .frame(minHeight: FatlineStyle.listRowHeight)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityHint(isFeedback ? "" : "Shows their profile")
    }

    private func load() async {
        do {
            let page = try await model.likers(of: post)
            likers = page.likers
            next = page.next
        } catch is CancellationError {
            return
        } catch {
            failure = error.localizedDescription
            model.reportShown(error)
        }
        loaded = true
    }

    private func loadMore() async {
        guard let cursor = next, !loadingMore else { return }
        loadingMore = true
        defer { loadingMore = false }
        guard let page = try? await model.likers(of: post, cursor: cursor) else { return }
        let have = Set(likers.map(\.fid))
        likers += page.likers.filter { !have.contains($0.fid) }
        next = page.next
    }
}

/// Under an opened post's Reply and Like: "Liked by helen, mika, and 4 others" over their faces, which
/// opens Liked by (the Likes page's opened post). It reads the 3 newest likers when the post opens and
/// whenever its count moves, never from a cache, since it follows likes.
struct NetworkLikedByLine: View {
    let post: NetworkPost
    let open: () -> Void

    @Environment(NetworkModel.self) private var model
    @State private var newest: [NetworkLikers.Liker] = []

    var body: some View {
        let names = newest.map { model.handle(for: $0.fid, named: $0.username) }
        Button(action: open) {
            HStack(spacing: FatlineStyle.itemGap) {
                if !newest.isEmpty { faces(names) }
                sentence(names)
                    .font(FatlineStyle.meta)
                    .foregroundStyle(FatlineStyle.secondary)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity, minHeight: FatlineStyle.buttonHitHeight, alignment: .leading)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .padding(.horizontal, FatlineStyle.gutter)
        .accessibilityHint("Shows who liked it")
        .accessibilityIdentifier("network-liked-by")
        .task(id: post.likes) {
            guard let page = try? await model.likers(of: post, limit: 3) else { return }
            newest = page.likers
        }
    }

    /// "Liked by helen, mika, and 4 others", names bold in ink; "6 likes" until the names come.
    private func sentence(_ names: [String]) -> Text {
        guard !names.isEmpty else { return Text(verbatim: post.likes == 1 ? "1 like" : "\(post.likes) likes") }
        return NetworkLikeRow.people(names: names, count: post.likes).reduce(Text(verbatim: "Liked by ")) { text, piece in
            piece.isName
                ? Text("\(text)\(Text(verbatim: piece.text).font(FatlineStyle.metaStrong).foregroundStyle(FatlineStyle.ink))")
                : Text("\(text)\(Text(verbatim: piece.text))")
        }
    }

    /// Their pictures, each over the next, with a paper ring between, as Activity's faces are.
    private func faces(_ names: [String]) -> some View {
        HStack(spacing: -FatlineStyle.activityAvatarOverlap) {
            ForEach(Array(zip(newest, names).enumerated()), id: \.offset) { index, pair in
                Group {
                    if pair.0.fid == MentionSuggestions.feedbackFID {
                        FeedbackFace(size: FatlineStyle.quoteAvatarSize)
                    } else {
                        CastAvatar(url: pair.0.avatar.flatMap { link in model.selectedHost.flatMap { FeedCast.networkMediaURL(link, host: $0) } },
                                   handle: pair.1, size: FatlineStyle.quoteAvatarSize, generated: GeneratedPicture(handle: pair.1))
                    }
                }
                .background { Circle().fill(FatlineStyle.paper).padding(-FatlineStyle.unreadRing) }
                .zIndex(Double(newest.count - index))
            }
        }
        .accessibilityHidden(true)
    }
}
