import SwiftUI

/// One conversation in the feed: the post on top, its newest reply at the bottom, that reply's parent
/// above it when the parent is another reply, and "Show more" when other replies are behind them, joined
/// by a line down the avatar column. The rules and every case: docs/FEED-THREADING.md.
struct NetworkFeedStack: View {
    let thread: NetworkThread
    /// Opens the post, with the reply that was tapped lit.
    let open: (_ lit: String?) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            row(thread.post, first: true, last: thread.replies.isEmpty)
            if thread.more {
                NetworkShowMoreRow { open(nil) }
            }
            ForEach(thread.replies) { reply in
                row(reply, first: false, last: reply.id == thread.replies.last?.id)
            }
        }
    }

    /// The post is a feed row as it always was. A reply sits under what it answers, so it needn't say whom.
    @ViewBuilder
    private func row(_ post: NetworkPost, first: Bool, last: Bool) -> some View {
        Group {
            if post.hidden {
                Button { open(nil) } label: { NetworkHiddenRow(post: post) }
                    .buttonStyle(.plain)
            } else if post.deleted {
                Button { open(nil) } label: { NetworkStackDeletedRow() }
                    .buttonStyle(.plain)
            } else {
                NetworkPostRow(post: post, place: first ? .feed : .stack) { open(first ? nil : post.hash) }
            }
        }
        .threadLine(above: !first, below: !last)
    }
}

/// "Show more", on the text column, with the line dotted through it. The post's screen uses it too.
struct NetworkShowMoreRow: View {
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text("Show more")
                .font(FatlineStyle.postStrong)
                .foregroundStyle(FatlineStyle.action)
                .frame(maxWidth: .infinity, minHeight: FatlineStyle.showMoreHeight, alignment: .leading)
                .padding(.leading, FatlineStyle.textColumn)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .overlay(alignment: .topLeading) {
            NetworkThreadLineShape()
                .stroke(FatlineStyle.outline, style: StrokeStyle(lineWidth: FatlineStyle.threadLineWidth, lineCap: .round,
                                                                 dash: [0, FatlineStyle.threadLineWidth + FatlineStyle.threadLineGap]))
                .frame(width: FatlineStyle.threadLineWidth)
                .padding(.vertical, FatlineStyle.threadLineGap)
                .padding(.leading, NetworkThreadLine.x)
                .accessibilityHidden(true)
        }
    }
}

/// Where a deleted post or reply was, in a stack: as on the post's screen, with the dashed circle where
/// a post row has its avatar, so the line meets it.
struct NetworkStackDeletedRow: View {
    var body: some View {
        HStack(spacing: FatlineStyle.avatarGap) {
            Circle()
                .strokeBorder(FatlineStyle.outline, style: StrokeStyle(lineWidth: 1.5, dash: [4, 3]))
                .frame(width: FatlineStyle.avatarSize, height: FatlineStyle.avatarSize)
                .accessibilityHidden(true)
            Text("This post was deleted")
                .font(FatlineStyle.post)
                .foregroundStyle(FatlineStyle.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, FatlineStyle.gutter)
        .padding(.top, NetworkThreadLine.avatarTop)
        .padding(.bottom, FatlineStyle.rowPadding)
        .contentShape(.rect)
    }
}

/// Where a post or reply that doesn't check out was (NetworkSignatures): the problem banner's mark where
/// the avatar goes, so the line meets it, and what happened. Nothing the network sent shows, not even whose.
struct NetworkHiddenRow: View {
    let post: NetworkPost
    /// Where the mark's top sits: under a stack's line, or a screen's own post.
    var top = NetworkThreadLine.avatarTop

    @Environment(NetworkModel.self) private var model

    var body: some View {
        let what = post.parent == nil ? "post" : "reply"
        // Top-aligned, as the problem banner is, so a detail that wraps grows the row downward.
        HStack(alignment: .top, spacing: FatlineStyle.avatarGap) {
            Image(systemName: "exclamationmark")
                .font(FatlineStyle.markGlyph)
                .foregroundStyle(FatlineStyle.actionInk)
                .frame(width: FatlineStyle.avatarSize, height: FatlineStyle.avatarSize)
                .background(FatlineStyle.action, in: .circle)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) { // layout-ok: the problem banner's two lines
                Text(post.parent == nil ? "Post hidden" : "Reply hidden")
                    .font(FatlineStyle.bodyStrong)
                    .foregroundStyle(FatlineStyle.ink)
                Text("\(model.selected?.title ?? "This network")’s server sent a \(what) that doesn’t check out.")
                    .font(FatlineStyle.meta)
                    .foregroundStyle(FatlineStyle.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, FatlineStyle.gutter)
        .padding(.top, top)
        .padding(.bottom, FatlineStyle.rowPadding)
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
    }
}

/// Where the line runs in a row: down the middle of the avatar column, stopping short of each avatar,
/// whose top is where CastRow puts it.
enum NetworkThreadLine {
    static let x = FatlineStyle.gutter + (FatlineStyle.avatarSize - FatlineStyle.threadLineWidth) / 2
    static let avatarTop = FatlineStyle.postTop + FatlineStyle.avatarTopInset
}

private struct NetworkThreadLineShape: Shape {
    func path(in rect: CGRect) -> Path {
        Path { path in
            path.move(to: CGPoint(x: rect.midX, y: rect.minY))
            path.addLine(to: CGPoint(x: rect.midX, y: rect.maxY))
        }
    }
}

/// Where a row's part of the line runs: from its top to just above the avatar, and from just under it
/// to the row's bottom.
struct NetworkThreadLineSpec: Equatable {
    var above: Bool
    var below: Bool
    var avatarTop: CGFloat
}

extension EnvironmentValues {
    /// The line a row is on, for a row that paints its own background (NetworkPostRow), which draws the
    /// line over that background and under its content, so pictures swiped into the avatar's column
    /// cover it (members' feedback, November 30, 2026).
    @Entry var networkThreadLine: NetworkThreadLineSpec?
}

/// A row's part of the line, in the avatar's column.
struct NetworkThreadLineView: View {
    let spec: NetworkThreadLineSpec

    var body: some View {
        ZStack(alignment: .topLeading) {
            if spec.above {
                Rectangle()
                    .frame(width: FatlineStyle.threadLineWidth, height: spec.avatarTop - FatlineStyle.threadLineGap)
            }
            if spec.below {
                Rectangle()
                    .frame(width: FatlineStyle.threadLineWidth)
                    .frame(maxHeight: .infinity, alignment: .top)
                    .padding(.top, spec.avatarTop + FatlineStyle.avatarSize + FatlineStyle.threadLineGap)
            }
        }
        .foregroundStyle(FatlineStyle.outline)
        .padding(.leading, NetworkThreadLine.x)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

extension View {
    /// The stack's line in this row: from its top to just above the avatar, and from just under the
    /// avatar to its bottom, where the next row's picks it up. `avatarTop` is where the row's avatar
    /// starts: a feed row's, or an opened post's, whose avatar sits on the row's padding. Behind the row,
    /// so a row of pictures swiped under the avatar's column covers it; a row with a background of its
    /// own draws it over that background from `networkThreadLine`.
    func threadLine(above: Bool, below: Bool, avatarTop: CGFloat = NetworkThreadLine.avatarTop) -> some View {
        let spec = NetworkThreadLineSpec(above: above, below: below, avatarTop: avatarTop)
        return background(alignment: .topLeading) { NetworkThreadLineView(spec: spec) }
            .environment(\.networkThreadLine, spec)
    }
}
