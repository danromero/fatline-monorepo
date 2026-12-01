import SwiftUI

// A member's card: what tapping someone's picture, name, or @username opens on a network's screens. A
// glass sheet only as tall as it needs, not a page: their picture, name, @username, bio, and Mute, which
// asks first. Your own card has Edit Profile in its place. From the "Mute and profile card" page of the
// Private Networks canvas, approved November 24, 2026.

/// Whom a card is for.
private struct MemberCardTarget: Identifiable {
    let fid: UInt64
    var id: UInt64 { fid }
}

extension View {
    /// Lets the screens inside open members' cards: through `openMember`, and through the @username links
    /// in posts. `editProfile` opens your own profile, once your card has gone.
    func memberCards(editProfile: @escaping () -> Void) -> some View {
        modifier(MemberCardHost(editProfile: editProfile))
    }

    /// Mute's question, from a card or a post's menu.
    func muteConfirmation(_ handle: String, isPresented: Binding<Bool>, mute: @escaping () -> Void) -> some View {
        alert("Mute \(handle)?", isPresented: isPresented) {
            Button("Cancel", role: .cancel) {}
            Button("Mute", action: mute)
        } message: {
            Text("You won’t see their posts, replies, or likes, or replies to them. They won’t know.")
        }
    }
}

private struct MemberCardHost: ViewModifier {
    let editProfile: () -> Void
    @State private var shown: MemberCardTarget?
    /// What to do once the card has gone, so a sheet doesn't open while it's still leaving.
    @State private var afterward: (() -> Void)?

    func body(content: Content) -> some View {
        content
            .environment(\.openMember) { fid in shown = MemberCardTarget(fid: fid) }
            .environment(\.openURL, OpenURLAction { url in
                guard let fid = FeedCast.member(in: url) else { return .systemAction }
                shown = MemberCardTarget(fid: fid)
                return .handled
            })
            .sheet(item: $shown, onDismiss: {
                afterward?()
                afterward = nil
            }) { target in
                NetworkMemberCard(fid: target.fid) {
                    afterward = editProfile
                    shown = nil
                }
            }
    }
}

struct NetworkMemberCard: View {
    let fid: UInt64
    let editProfile: () -> Void

    @Environment(NetworkModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var height: CGFloat = 0
    @State private var confirmingMute = false
    @State private var changing = false
    @State private var problem: String?

    /// Yours from your profile, which changes the moment you save it; others' from the member list.
    private var member: NetworkMember? { (isYou ? model.you : nil) ?? model.members.first { $0.fid == fid } }
    private var handle: String { model.handle(for: fid) }
    private var isYou: Bool { fid == model.ownFID }
    private var muted: Bool { member?.muted ?? false }

    /// Their name, or their username when they haven't given one.
    private var name: String {
        let given = member?.displayName.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return given.isEmpty ? handle : given
    }

    /// @username, then Admin and Muted where they apply.
    private var meta: String? {
        var parts: [String] = []
        if name != handle, let username = member?.username, !username.isEmpty { parts.append("@" + username) }
        if member?.role == "admin" { parts.append("Admin") }
        if muted { parts.append("Muted") }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    private var avatar: URL? {
        guard let link = member?.avatar, let host = model.selectedHost else { return nil }
        return FeedCast.networkMediaURL(link, host: host)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: FatlineStyle.groupGap) {
                CastAvatar(url: avatar, handle: handle, background: FatlineStyle.line, size: FatlineStyle.profilePictureSize,
                           generated: GeneratedPicture(handle: handle))
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 0) {
                    Text(verbatim: name)
                        .font(FatlineStyle.screenTitle)
                        .lineLimit(2)
                        .accessibilityAddTraits(.isHeader)
                    if let meta {
                        Text(verbatim: meta)
                            .font(FatlineStyle.body)
                            .foregroundStyle(FatlineStyle.secondary)
                            .lineLimit(1)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Button(role: .close) { dismiss() } label: {
                    Image(systemName: "xmark")
                        .font(FatlineStyle.bigGlyph)
                        .foregroundStyle(FatlineStyle.ink)
                        .frame(width: FatlineStyle.buttonHitHeight, height: FatlineStyle.buttonHitHeight)
                        .contentShape(.circle)
                }
                .buttonStyle(.plain)
                .glassEffect(.regular.interactive(), in: .circle)
                .accessibilityLabel("Close")
                .accessibilityIdentifier("member-card-close")
            }
            if let bio = member?.bio.trimmingCharacters(in: .whitespacesAndNewlines), !bio.isEmpty {
                Text(verbatim: bio)
                    .font(FatlineStyle.body)
                    .lineSpacing(FatlineStyle.bodyLineSpacing)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, FatlineStyle.gutter)
            }
            action
                .padding(.top, FatlineStyle.sectionGap)
            if let problem {
                Text(problem)
                    .font(FatlineStyle.meta)
                    .foregroundStyle(FatlineStyle.danger)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, FatlineStyle.itemGap)
            }
        }
        .foregroundStyle(FatlineStyle.ink)
        .padding(.horizontal, FatlineStyle.gutter)
        .padding(.top, FatlineStyle.sectionGap)
        .padding(.bottom, FatlineStyle.groupGap)
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        // Only as tall as the card, so the screen it came from stays in view above it.
        .presentationDetents(height > 0 ? [.height(height)] : [.medium])
        .presentationDragIndicator(.hidden)
        .muteConfirmation(handle, isPresented: $confirmingMute) { setMuted(true) }
        // A card is all name and picture.
        .screenshotHiddenScreen(forNames: true)
        .accessibilityIdentifier("member-card")
    }

    /// Mute, Unmute, or for you, Edit Profile: one capsule across the card.
    @ViewBuilder private var action: some View {
        if isYou {
            capsule("Edit Profile", symbol: "pencil", action: editProfile)
                .accessibilityIdentifier("member-card-edit-profile")
        } else if muted {
            capsule("Unmute", symbol: "speaker.wave.2") { setMuted(false) }
                .accessibilityIdentifier("member-card-unmute")
        } else {
            capsule("Mute", symbol: "speaker.slash") { confirmingMute = true }
                .accessibilityIdentifier("member-card-mute")
        }
    }

    private func capsule(_ title: String, symbol: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(title, systemImage: symbol)
                .font(FatlineStyle.bodyStrong)
                .foregroundStyle(FatlineStyle.ink)
                .frame(maxWidth: .infinity, minHeight: FatlineStyle.buttonHitHeight)
                .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        // Glass, as Close is: a filled capsule all but disappears into the card's own glass.
        .glassEffect(.regular.interactive(), in: .capsule)
        .disabled(changing)
        .opacity(changing ? 0.4 : 1)
    }

    /// Mutes or unmutes. A mute closes the card, so its toast shows over the screen it came from.
    private func setMuted(_ on: Bool) {
        Platform.haptic(.pick)
        changing = true
        problem = nil
        Task {
            do {
                try await model.setMuted(fid, on)
                if on { dismiss() }
            } catch {
                Platform.haptic(.problem)
                problem = error.localizedDescription
            }
            changing = false
        }
    }
}
