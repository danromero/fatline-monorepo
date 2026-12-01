import SwiftUI

// Release notes on iPhone: one Fatline row in Activity, and What's New behind it, from the release
// notes canvas, option A, picked November 24, 2026, made one line with the whole note behind it on
// November 30. Farcaster has no Activity, so its Settings has What's New too, as a network's does.

/// Activity's Fatline row, one line (App3Activity on the Inbox and Ship canvas, approved November 30,
/// 2026): the app's icon where avatars sit, "What’s new:" and the headline in semibold on the text
/// column, cut short before a chevron on the trailing edge. Only the headline, and no time: the whole
/// note and its day are What's New's, which the row opens. Unread, it stands for every unread update.
struct ReleaseNoteRow: View {
    let update: ReleaseUpdate

    var body: some View {
        HStack(alignment: .center, spacing: FatlineStyle.avatarGap) {
            Image("FatlineIcon")
                .resizable()
                .frame(width: FatlineStyle.avatarSize, height: FatlineStyle.avatarSize)
                .clipShape(.rect(cornerRadius: FatlineStyle.appIconRadius, style: .continuous))
                .accessibilityHidden(true)
            Text(update.row)
                .font(FatlineStyle.body)
                .lineLimit(1)
                .truncationMode(.tail)
                .frame(maxWidth: .infinity, alignment: .leading)
            Image(systemName: "chevron.right")
                .font(FatlineStyle.metaStrong)
                .foregroundStyle(FatlineStyle.secondary)
                .accessibilityHidden(true)
        }
        .padding(.horizontal, FatlineStyle.gutter)
        .padding(.vertical, FatlineStyle.rowPadding)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(FatlineStyle.paper)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("activity-release-note")
    }
}

extension ReleaseNote {
    /// `text` with each @username in semibold. One in `members`, by lowercased username, links to that
    /// member's card, which a network screen's `memberCards` opens.
    static func styled(_ text: String, members: [String: UInt64] = [:]) -> AttributedString {
        var styled = AttributedString(text)
        for name in names(in: text) {
            guard let range = Range(name, in: styled) else { continue }
            styled[range][AttributeScopes.SwiftUIAttributes.FontAttribute.self] = FatlineStyle.bodyStrong
            if let fid = members[text[name].dropFirst().lowercased()] {
                styled[range].link = URL(string: "\(FeedCast.memberScheme):\(fid)")
            }
        }
        return styled
    }
}

/// Every update, newest first. The ones unread when this screen opened are under New. Opening it reads
/// them all, so it can come from Settings as well as Activity's row. While TestFlight has a newer build
/// than this one, Open TestFlight leads the list (option C, November 29, 2026; it was under the note in
/// Activity's row until the row became one line).
struct WhatsNewView: View {
    /// What had been read when the way here began: Activity's visit, or the tap in Settings.
    let readBefore: Set<Int>
    /// On a network's screens, a member's @username opens their card. Farcaster's has no cards.
    var linksMembers = false

    @Environment(NetworkModel.self) private var network
    /// Nil where the app's root didn't put it, as in a preview.
    @Environment(BuildCheck.self) private var builds: BuildCheck?
    @Environment(\.openURL) private var openURL

    /// This network's members by lowercased username, when names link.
    private var members: [String: UInt64] {
        guard linksMembers else { return [:] }
        return Dictionary(network.members.filter { !$0.username.isEmpty }.map { ($0.username.lowercased(), $0.fid) }) { first, _ in first }
    }

    var body: some View {
        let store = ReleaseNotes.shared
        let new = store.notes.filter { store.isNew($0, readBefore: readBefore) }
        let earlier = store.notes.filter { !store.isNew($0, readBefore: readBefore) }
        ScrollView {
            LazyVStack(spacing: 0) {
                CastDivider()
                if let newer = builds?.available {
                    testFlight(newer)
                    CastDivider()
                }
                if !new.isEmpty {
                    SectionLabel(text: "New")
                    rows(new, last: earlier.isEmpty)
                }
                if !earlier.isEmpty {
                    if !new.isEmpty { SectionLabel(text: "Earlier") }
                    rows(earlier, last: true)
                }
            }
        }
        .foregroundStyle(FatlineStyle.ink)
        .background(FatlineStyle.paper.ignoresSafeArea())
        .fatlineTitle("What’s New")
        .onAppear { store.markRead() }
    }

    @ViewBuilder private func rows(_ notes: [ReleaseNote], last: Bool) -> some View {
        let members = members
        ForEach(notes) { note in
            row(note, members: members)
            if !(last && note.id == notes.last?.id) { CastDivider() }
        }
    }

    /// "Build 44 is out" and Open TestFlight on the trailing edge, which hands TestFlight's link to the
    /// system: the rest of the row does nothing.
    private func testFlight(_ newer: BuildFeed) -> some View {
        HStack(spacing: FatlineStyle.itemGap) {
            Text(verbatim: "Build \(newer.build) is out")
                .font(FatlineStyle.body)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button { openURL(newer.link) } label: {
                HStack(spacing: FatlineStyle.castGap) {
                    Text("Open TestFlight")
                        .font(FatlineStyle.bodyStrong)
                    Image(systemName: "arrow.up.right")
                        .font(FatlineStyle.metaStrong)
                        .accessibilityHidden(true)
                }
                .foregroundStyle(FatlineStyle.action)
                .frame(minHeight: FatlineStyle.buttonHitHeight)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("whats-new-open-testflight")
        }
        .padding(.horizontal, FatlineStyle.gutter)
        .frame(minHeight: FatlineStyle.listRowHeight)
    }

    /// The build and day, the headline, and the line, each on the gutter (App3WhatsNew on the Inbox and
    /// Ship canvas, approved November 30, 2026: the platform that led the small line since November 28 is
    /// gone, as the console posts each update for both). The day sat at the headline's trailing edge
    /// until November 25, where its column was ragged and a long headline ran into it.
    private func row(_ note: ReleaseNote, members: [String: UInt64]) -> some View {
        VStack(alignment: .leading, spacing: FatlineStyle.castGap) {
            Text(verbatim: note.meta)
                .font(FatlineStyle.meta)
                .foregroundStyle(FatlineStyle.secondary)
                .monospacedDigit()
            Text(ReleaseNote.styled(note.title, members: members))
                .font(FatlineStyle.bodyStrong)
                .fixedSize(horizontal: false, vertical: true)
            if !note.line.isEmpty {
                Text(ReleaseNote.styled(note.line, members: members))
                    .font(FatlineStyle.body)
                    .lineSpacing(FatlineStyle.bodyLineSpacing)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.horizontal, FatlineStyle.gutter)
        .padding(.vertical, FatlineStyle.rowPadding)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}
