import SwiftUI
import UIKit

/// What the app switcher shows of a network that leaves its posts out of screenshots: the network's
/// mark alone, on paper, with no bars or words ("Fatline app switcher splash" canvas, picked November
/// 27, 2026, for Hide posts only). iOS takes the switcher's picture as the app leaves the screen, so
/// this goes up as soon as the app isn't active. A screenshot is taken while the app is active, so it
/// still shows the card (ScreenshotCard).
///
/// It's up whenever the app isn't active, so it also shows under Control Center, Notification Center
/// and Face ID, as Signal's "Hide screen in app switcher" does. Waiting for the background could leave
/// it out of the picture: iOS can take it before the window draws.
///
/// The cover has a window of its own, over the app's screens, their sheets and covers, and the browser
/// sign-in sheet's window. Nothing in it is marked, so the switcher's picture shows it.
@MainActor
enum SwitcherCover {
    private static var window: UIWindow?
    /// The mark's picture at the cover's size, held here and not only in CastImages' memory cache,
    /// which iOS empties while the app is in the background: the next cover then drew the letter
    /// (members' feedback, November 30, 2026). `prepare` replaces it for each network and
    /// picture, and clears it for a network with no picture or one that doesn't hide its posts.
    private static var prepared: (icon: String, image: CGImage)?

    /// Covers the app for the switcher, if `network` leaves its posts out of what this device may
    /// screenshot. Admins see everything, there too.
    static func show(for network: NetworkMembership?) {
        guard let network, network.screenshotRule == .posts else { return }
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        guard let scene = window?.windowScene ?? scenes.first else { return }
        let window = window ?? UIWindow(windowScene: scene)
        // Over the browser sign-in sheet's window, at `.normal + 1`.
        window.windowLevel = .normal + 2
        // A tap as it fades goes to the screen under it.
        window.isUserInteractionEnabled = false
        let picture = prepared.flatMap { $0.icon == network.icon ? $0.image : nil }
        let host = UIHostingController(rootView: Cover(network: network, picture: picture))
        window.rootViewController = host
        // A fade still running from the last time the app came back.
        window.layer.removeAllAnimations()
        window.alpha = 1
        window.isHidden = false
        self.window = window
    }

    /// The app is active again: the cover fades, showing the screen it was over.
    static func hide() {
        guard let window, !window.isHidden else { return }
        UIView.animate(withDuration: FatlineStyle.switcherCoverFade) {
            window.alpha = 0
        } completion: { finished in
            // Not when the app left again during the fade, which put the cover back.
            guard finished else { return }
            window.isHidden = true
            window.rootViewController = nil
        }
    }

    /// Loads the mark at the cover's size while the network shows, so the cover has it when the app
    /// leaves. Without it, the cover draws the mark's usual copy, or its letter.
    static func prepare(for network: NetworkMembership?) async {
        guard let network, network.screenshotRule == .posts, let icon = network.icon,
              let url = NetworkMarkImage.iconURL(icon) else {
            prepared = nil
            return
        }
        guard prepared?.icon != icon,
              let image = await CastImages.load(url, maxPixels: NetworkMarkImage.switcherPixels) else { return }
        prepared = (icon, image)
    }
}

private struct Cover: View {
    let network: NetworkMembership
    /// The mark's picture, ready before the cover goes up, since iOS takes the switcher's picture at once.
    let picture: CGImage?

    var body: some View {
        NetworkMark(name: network.title, icon: network.icon, size: FatlineStyle.switcherMark,
                    pixels: NetworkMarkImage.switcherPixels, ready: picture)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(FatlineStyle.paper.ignoresSafeArea())
            .accessibilityHidden(true)
    }
}
