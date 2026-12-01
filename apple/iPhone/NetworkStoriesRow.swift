import SwiftUI

/// Row A on the Stories canvas: faces in rings at the top of a network's feed, yours first, scrolling
/// with the feed. A ring you haven't seen is drawn in `action`, one you've seen is a hairline. Yours
/// lights until you watch a new one here (NetworkStories.markingYours) and always carries a +: with no
/// story it shares one, and with one live the face watches yours and the + adds another. Shown on every
/// network that takes stories, with only your face when nobody has one (Composer v2's Home, picked
/// November 29, 2026; before, the row hid until someone posted).
struct NetworkStoriesRow: View {
    let people: [NetworkStoryPerson]
    let you: UInt64?
    let host: String
    /// For the viewer's zoom out of the ring tapped.
    let zoom: Namespace.ID
    /// Watches from this person on through the row.
    let watch: (UInt64) -> Void
    /// Your face with no live story: Compose in Story mode.
    let add: () -> Void

    @Environment(NetworkModel.self) private var model

    private var yours: NetworkStoryPerson? { people.first { $0.fid == you } }
    private var others: [NetworkStoryPerson] { people.filter { $0.fid != you } }

    var body: some View {
        ScrollView(.horizontal) {
            HStack(alignment: .top, spacing: FatlineStyle.itemGap) {
                yourRing
                ForEach(others) { person in
                    Button {
                        Platform.haptic(.tap)
                        watch(person.fid)
                    } label: {
                        StoryRing(url: avatar(person), handle: model.handle(for: person.fid, named: person.username),
                                  name: model.handle(for: person.fid, named: person.username), unseen: person.hasUnseen)
                    }
                    .buttonStyle(.plain)
                    .matchedTransitionSource(id: person.fid, in: zoom)
                    .accessibilityLabel("\(model.handle(for: person.fid, named: person.username))’s story, \(person.hasUnseen ? "new" : "seen")")
                    .accessibilityIdentifier("story-\(person.username)")
                }
            }
            .padding(.horizontal, FatlineStyle.gutter)
            .padding(.vertical, FatlineStyle.groupGap)
        }
        .scrollIndicators(.hidden)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Stories")
    }

    /// Yours: your story when you have one live, or else a + to share one.
    @ViewBuilder private var yourRing: some View {
        let handle = model.you?.handle ?? you.map { model.handle(for: $0) } ?? ""
        let url = model.you?.avatar.flatMap { FeedCast.networkMediaURL($0, host: host) }
        if let yours, let you {
            Button {
                Platform.haptic(.tap)
                watch(you)
            } label: {
                StoryRing(url: url ?? avatar(yours), handle: handle, name: "You", unseen: yours.hasUnseen, plus: true)
            }
            .buttonStyle(.plain)
            .matchedTransitionSource(id: you, in: zoom)
            .accessibilityLabel("Your story")
            .accessibilityIdentifier("story-yours")
            // The + takes the face's lower-right quarter, a 44-point target ending where the badge does.
            .overlay(alignment: .topLeading) {
                Button {
                    Platform.haptic(.tap)
                    add()
                } label: {
                    Color.clear
                        .frame(width: FatlineStyle.buttonHitHeight, height: FatlineStyle.buttonHitHeight)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .offset(x: FatlineStyle.profilePictureSize + FatlineStyle.unreadRing - FatlineStyle.buttonHitHeight,
                        y: FatlineStyle.profilePictureSize + FatlineStyle.unreadRing - FatlineStyle.buttonHitHeight)
                .accessibilityLabel("Add to your story")
                .accessibilityIdentifier("story-add")
            }
        } else {
            Button {
                Platform.haptic(.tap)
                add()
            } label: {
                StoryRing(url: url, handle: handle, name: "You", unseen: nil, plus: true)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Add to your story")
            .accessibilityIdentifier("story-add")
        }
    }

    /// The picture the network sent with their stories, or else the members list's.
    private func avatar(_ person: NetworkStoryPerson) -> URL? {
        let link = person.avatar ?? model.members.first { $0.fid == person.fid }?.avatar
        return link.flatMap { FeedCast.networkMediaURL($0, host: host) }
    }
}

/// One face in the row, with its name under it. `unseen` nil is yours with no story: no ring. `plus`
/// is yours, which always has a +.
private struct StoryRing: View {
    let url: URL?
    let handle: String
    let name: String
    let unseen: Bool?
    var plus = false

    @Environment(\.displayScale) private var displayScale

    var body: some View {
        VStack(spacing: FatlineStyle.castGap) {
            CastAvatar(url: url, handle: handle, size: FatlineStyle.storyFace, generated: GeneratedPicture(handle: handle))
                .frame(width: FatlineStyle.profilePictureSize, height: FatlineStyle.profilePictureSize)
                .overlay {
                    switch unseen {
                    case true?: Circle().strokeBorder(FatlineStyle.action, lineWidth: FatlineStyle.storyRing)
                    case false?: Circle().strokeBorder(FatlineStyle.outline, lineWidth: 1 / displayScale)
                    case nil: EmptyView()
                    }
                }
                .overlay(alignment: .bottomTrailing) {
                    if plus { plusBadge }
                }
            Text(verbatim: name)
                .font(FatlineStyle.meta)
                .foregroundStyle(unseen == true ? FatlineStyle.ink : FatlineStyle.secondary)
                .lineLimit(1)
                .truncationMode(.tail)
                .frame(width: FatlineStyle.profilePictureSize)
        }
        .contentShape(.rect)
    }

    /// The + on your face's corner, hanging past it as an Activity row's badge does.
    private var plusBadge: some View {
        Image(systemName: "plus")
            .font(FatlineStyle.badgeGlyph)
            .foregroundStyle(FatlineStyle.paper)
            .frame(width: FatlineStyle.badgeSize, height: FatlineStyle.badgeSize)
            .background(FatlineStyle.ink, in: .circle)
            .padding(FatlineStyle.unreadRing)
            .background(FatlineStyle.paper, in: .circle)
            // The badge's corner on the ring's, so it hangs past the face by the overhang.
            .offset(x: FatlineStyle.unreadRing, y: FatlineStyle.unreadRing)
            .accessibilityHidden(true)
    }
}
