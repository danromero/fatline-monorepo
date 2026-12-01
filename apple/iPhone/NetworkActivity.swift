import SwiftUI

/// Replies to your posts, mentions of you, and likes on your posts, the second tab, under a small
/// centered Activity. The rows are X's, with your post's picture at the trailing edge, or a reply's own
/// pictures in full; the Mac keeps its own and doesn't show likes yet. Likes don't add to the tab's
/// count. Among them, a line for each browser signed in to your account here, which leads to signing it
/// out (`NetworkActivityList`).
struct NetworkActivityView: View {
    let membership: NetworkMembership
    /// True while this tab is the one showing. Reading Activity marks it seen, so it only reads then.
    let showing: Bool
    /// Where the list is scrolled. Tapping the tab while on it takes it back to the top.
    @Binding var position: ScrollPosition
    let open: (NetworkPost) -> Void
    /// Everyone a row of several joins names.
    let openJoined: ([NetworkJoin]) -> Void
    /// What's New, from the Fatline row, with the notes this visit found already read.
    let openWhatsNew: (Set<Int>) -> Void

    @Environment(NetworkModel.self) private var model
    @State private var activity = NetworkActivityState()
    /// The post whose Liked by is showing, from its like row.
    @State private var likers: NetworkLikersTarget?
    /// The updates read when this visit began. Reading Activity reads them, as it does replies.
    @State private var notesReadBefore: Set<Int>?

    var body: some View {
        let notes = ReleaseNotes.shared
        let readBefore = notesReadBefore ?? notes.read
        ScrollView {
            LazyVStack(spacing: 0) {
                CastDivider()
                NetworkActivityList(activity: activity, model: model, membership: membership, open: open, openJoined: openJoined,
                                    openLikers: { likers = NetworkLikersTarget(post: $0, count: $1, showsPost: true) },
                                    update: notes.update(readBefore: readBefore), openUpdate: { openWhatsNew(readBefore) })
            }
        }
        .scrollPosition($position)
        .refreshable { await activity.load(model, admin: membership.isAdmin) }
        .foregroundStyle(FatlineStyle.ink)
        .background(FatlineStyle.paper.ignoresSafeArea())
        .screenshotHiddenScreen()
        .networkTitle("Activity")
        .likersSheet($likers, openPost: open)
        .task(id: showing) {
            guard showing else { return }
            // Its replies and mentions come off the badge.
            PushCenter.shared.activityOpened(membership.host)
            notesReadBefore = ReleaseNotes.shared.read
            ReleaseNotes.shared.markRead()
            // What's been posted since launch, beside Activity's own read. Those show as New on this visit and the next.
            Task { await ReleaseNotes.shared.refresh() }
            activity.begin(model)
            await activity.load(model, admin: membership.isAdmin)
        }
    }
}
