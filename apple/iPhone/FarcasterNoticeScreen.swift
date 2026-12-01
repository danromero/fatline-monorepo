import SwiftUI

/// The notice for people with a Farcaster account in Fatline (design/relaunch-plan.md, T), full screen,
/// once: option B on the [canvas](https://claude.ai/artifact/2VgfNds5exUhcNRaDYCn9t), which the owner
/// picked on November 29, 2026. Three groups under the first run's title: what stays, with the reader's
/// own networks by name and mark, so nobody in one reads it as their network going; what leaves, and
/// when; and where Farcaster goes, with Tethys's two links. One button goes on.
struct FarcasterNoticeScreen: View {
    let notice: FarcasterNotice
    /// The reader's networks, which stay (`FarcasterNotice.staying`).
    let networks: [NetworkMembership]
    let done: () -> Void

    @Environment(\.openURL) private var openURL

    /// Where a row's two lines start: past its mark.
    private static let textColumn = FatlineStyle.avatarSize + FatlineStyle.welcomeTileGap

    var body: some View {
        FirstRunPage(hasBack: false) {
            FirstRunTitle(title: networks.isEmpty ? "Farcaster is leaving Fatline" : "Your networks stay. Farcaster is leaving.",
                          detail: "Fatline is becoming private networks only.")
            VStack(alignment: .leading, spacing: FatlineStyle.sectionGap) {
                group("Staying") {
                    if networks.isEmpty {
                        row("Private networks", "Join one with an invite link.") { tile("lock") }
                    } else {
                        VStack(spacing: 0) {
                            ForEach(networks) { network in
                                if network.id != networks.first?.id {
                                    FatlineDivider().padding(.leading, Self.textColumn)
                                }
                                row(network.title, "Nothing changes. Nothing to do.") {
                                    NetworkMark(name: network.title, icon: network.icon)
                                }
                            }
                        }
                    }
                }
                group(notice.leaving()) {
                    row("The Farcaster feed", "With People, posting and Fatline’s codes.") { tile("text.alignleft") }
                }
                group("Farcaster lives on in Tethys") {
                    Text("The same client, as source code.")
                        .font(FatlineStyle.body)
                        .foregroundStyle(FatlineStyle.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    HStack(spacing: FatlineStyle.itemGap) {
                        Button("Tethys Source") { openURL(notice.source) }
                            .accessibilityIdentifier("farcaster-notice-source")
                        Button("Build with an Agent") { openURL(notice.guide) }
                            .accessibilityIdentifier("farcaster-notice-guide")
                    }
                    .buttonStyle(FatlineOutlineButton(fills: true))
                }
            }
            .padding(.top, FatlineStyle.welcomeSection)
        } actions: {
            Button(action: done) {
                Text("Continue").frame(maxWidth: .infinity)
            }
            .buttonStyle(FatlinePrimaryButton())
            .accessibilityIdentifier("farcaster-notice-continue")
        }
        .tint(FatlineStyle.action)
    }

    /// A small label, and what it names under it.
    private func group<Content: View>(_ label: String, @ViewBuilder _ content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: FatlineStyle.itemGap) {
            Text(verbatim: label)
                .font(FatlineStyle.metaStrong)
                .foregroundStyle(FatlineStyle.secondary)
                .accessibilityAddTraits(.isHeader)
            content()
        }
    }

    /// A mark, a name, and a line under the name: a list row's height, with nothing to tap.
    private func row<Mark: View>(_ title: String, _ detail: String, @ViewBuilder mark: () -> Mark) -> some View {
        HStack(spacing: FatlineStyle.welcomeTileGap) {
            mark()
            VStack(alignment: .leading, spacing: 0) {
                Text(verbatim: title)
                    .font(FatlineStyle.bodyStrong)
                    .lineLimit(1)
                Text(verbatim: detail)
                    .font(FatlineStyle.meta)
                    .foregroundStyle(FatlineStyle.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, minHeight: FatlineStyle.listRowHeight, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    /// A symbol where a network's mark would be, at the mark's size and corner, on `quiet`.
    private func tile(_ symbol: String) -> some View {
        Image(systemName: symbol)
            .font(FatlineStyle.rowGlyph)
            .foregroundStyle(FatlineStyle.action)
            .frame(width: FatlineStyle.avatarSize, height: FatlineStyle.avatarSize)
            .background(FatlineStyle.quiet,
                        in: .rect(cornerRadius: FatlineStyle.avatarSize * FatlineStyle.markRadiusRatio, style: .continuous))
            .accessibilityHidden(true)
    }
}

/// Shows the notice over whatever is on screen, in a window of its own above the app's, as "Sign in on
/// the web?" is (`BrowserApprovalSheet`): the app shows one cover per screen, and a welcome, a passkey
/// prompt or Add Network can be up when the notice is due. Nothing under it changes, and only its own
/// button closes it.
@MainActor
enum FarcasterNoticeWindow {
    private static var window: UIWindow?

    /// False when there's no screen in front to show it on, or it's already up.
    @discardableResult
    static func show(_ notice: FarcasterNotice, networks: [NetworkMembership], done: @escaping () -> Void) -> Bool {
        guard window == nil else { return false }
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        guard let scene = scenes.first(where: { $0.activationState == .foregroundActive }) else { return false }
        // A keyboard has a window above this one, so one that's up goes down first.
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        let window = UIWindow(windowScene: scene)
        // Over the app's screens and their sheets, and under the system's alerts.
        window.windowLevel = .normal + 1
        window.rootViewController = UIHostingController(rootView: FarcasterNoticeScreen(notice: notice, networks: networks) {
            done()
            close()
        })
        window.alpha = 0
        window.isHidden = false
        self.window = window
        UIView.animate(withDuration: FatlineStyle.switcherCoverFade) { window.alpha = 1 }
        return true
    }

    private static func close() {
        guard let window else { return }
        self.window = nil
        UIView.animate(withDuration: FatlineStyle.switcherCoverFade) { window.alpha = 0 } completion: { _ in
            window.isHidden = true
        }
    }
}
