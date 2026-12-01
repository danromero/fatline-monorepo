import SwiftUI

extension View {
    /// The composers' header, the same as today's sheets: the glass × at the leading edge, where the post
    /// goes in the middle, and Post as a capsule at the trailing edge, both the system's 44 points tall.
    /// The content goes inside a NavigationStack.
    /// `titleBackground` hidden keeps the bar from wrapping a title that draws its own glass, as Post | Story does.
    func composerHeader<Title: View>(post: String, canPost: Bool, working: Bool, canCancel: Bool,
                                     titleBackground: Visibility = .automatic,
                                     cancel: @escaping () -> Void, send: @escaping () -> Void,
                                     @ViewBuilder title: @escaping () -> Title) -> some View {
        navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", systemImage: "xmark", action: cancel)
                        .disabled(!canCancel)
                        .accessibilityIdentifier("composer-cancel")
                }
                ToolbarItem(placement: .principal) {
                    title()
                }
                .sharedBackgroundVisibility(titleBackground)
                ToolbarItem(placement: .confirmationAction) {
                    Button(action: send) {
                        Text(post)
                            // The tint's own ink, which reads in dark too, and grey on plain glass while off.
                            .foregroundStyle(canPost ? FatlineStyle.actionInk : FatlineStyle.secondary)
                    }
                    .buttonStyle(.glassProminent)
                    .tint(FatlineStyle.action)
                    .disabled(!canPost)
                    .opacity(working ? 0.6 : 1) // layout-ok: dimmed while posting, as FatlinePrimaryButton does
                    .accessibilityIdentifier("network-post")
                }
            }
    }
}

/// What the composer makes: a post, or on a network that takes them, a story (NetworkStories).
enum ComposerMode: Hashable {
    case post, story
}

/// Post | Story in the composer's header, where its title goes, on a network that takes stories. Drawn
/// here rather than as the system's segmented control, which the bar draws 47 points tall beside the
/// 44-point × and Post: a 44-point glass capsule with two 36-point segments, as on the canvas.
struct ComposerModePicker: View {
    @Binding var mode: ComposerMode

    var body: some View {
        HStack(spacing: 0) {
            segment("Post", .post)
            segment("Story", .story)
        }
        .padding(FatlineStyle.castGap)
        .glassEffect(.regular.interactive(), in: .capsule)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Post or story")
        .accessibilityIdentifier("composer-mode")
    }

    private func segment(_ title: String, _ value: ComposerMode) -> some View {
        let on = mode == value
        return Button {
            guard !on else { return }
            Platform.haptic(.pick)
            mode = value
        } label: {
            Text(title)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(on ? FatlineStyle.ink : FatlineStyle.secondary)
                .frame(width: FatlineStyle.modeSegmentWidth, height: FatlineStyle.buttonHitHeight - 2 * FatlineStyle.castGap)
                .background {
                    if on { Capsule().fill(FatlineStyle.ink.opacity(0.12)) } // layout-ok: the chosen segment's tint, not a size
                }
                .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
        .accessibilityIdentifier("composer-mode-\(title.lowercased())")
    }
}

/// Where a post goes, in the composer's header: the network's mark and its name.
struct ComposerTitle<Mark: View>: View {
    let name: String
    let label: String
    @ViewBuilder let mark: () -> Mark

    /// The mark beside the 17-point title, as on the canvas.
    static var markSize: CGFloat { 20 } // layout-ok: the mark beside the bar's 17-point title, as on the canvas

    var body: some View {
        HStack(spacing: FatlineStyle.itemGap) {
            mark()
            Text(verbatim: name)
                .font(.headline)
                .foregroundStyle(FatlineStyle.ink)
                .lineLimit(1)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
        .accessibilityAddTraits(.isHeader)
    }
}

/// The members an @name could be, above the composer's bar or in a glass card over the reply card: each
/// with their picture, name, and @username, and a tap puts in the username.
struct MentionList: View {
    let members: [NetworkMember]
    let host: String
    /// In a glass card: no paper or rule above, and the pictures on the card's own inset rather than the gutter.
    var inCard = false
    let pick: (NetworkMember) -> Void

    private var inset: CGFloat { inCard ? FatlineStyle.groupGap : FatlineStyle.gutter }

    var body: some View {
        VStack(spacing: 0) {
            if !inCard { FatlineDivider() }
            ForEach(members) { member in
                // From the names' column to the inset on the other side.
                if member.id != members.first?.id {
                    FatlineDivider(inset: inset).padding(.leading, FatlineStyle.avatarSize + FatlineStyle.avatarGap)
                }
                Button { pick(member) } label: { row(member) }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("mention-\(member.username)")
            }
        }
        .background(inCard ? Color.clear : FatlineStyle.paper)
    }

    private func row(_ member: NetworkMember) -> some View {
        let isFeedback = member.fid == MentionSuggestions.feedbackFID
        let name = member.displayName.trimmingCharacters(in: .whitespacesAndNewlines)
        // Feedback names itself, then says what it does, where a member's username goes.
        let detail: String? = isFeedback ? MentionSuggestions.feedbackLine : name.isEmpty ? nil : "@\(member.username)"
        return HStack(spacing: FatlineStyle.avatarGap) {
            Group {
                if isFeedback {
                    FeedbackFace()
                } else {
                    CastAvatar(url: member.avatar.flatMap { FeedCast.networkMediaURL($0, host: host) }, handle: member.username,
                               generated: GeneratedPicture(username: member.username, fid: member.fid))
                }
            }
            .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 0) {
                Text(verbatim: name.isEmpty ? member.username : name)
                    .font(FatlineStyle.bodyStrong)
                    .lineLimit(1)
                if let detail {
                    Text(verbatim: detail)
                        .font(FatlineStyle.meta)
                        .foregroundStyle(FatlineStyle.secondary)
                        .lineLimit(1)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .foregroundStyle(FatlineStyle.ink)
        .padding(.horizontal, inset)
        .frame(minHeight: FatlineStyle.listRowHeight)
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
        .accessibilityHint("Puts in @\(member.username)")
    }
}
