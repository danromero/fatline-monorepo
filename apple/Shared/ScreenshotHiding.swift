import SwiftUI
import UIKit

// What a network lets a screenshot or screen recording show (docs/NETWORK.md, Screenshots), from the
// "Fatline screenshot protection" canvas, approved November 25, 2026: names and profile pictures left
// out (B), or every screen left out with a card in its place (A). iPhone only. The Mac shows everything.

/// What a network lets a screenshot show. A server from before November 25, 2026 says nothing: allowed.
enum ScreenshotRule: String, Codable, Hashable, Sendable {
    case allowed
    /// Posts without who wrote them: authors', likers', members' and joiners' names and pictures left out.
    case names
    /// No posts: every screen of the network left out, with a card in their place.
    case posts

    /// What the network said. One this app doesn't know yet leaves out the most.
    init(said: String?) {
        guard let said else { self = .allowed; return }
        self = ScreenshotRule(rawValue: said) ?? .posts
    }
}

extension EnvironmentValues {
    /// The showing network's rule, for the views that leave names, pictures, or screens out.
    @Entry var screenshotRule = ScreenshotRule.allowed
}

extension View {
    /// Leaves a name, or a line with names in it, out of screenshots of a network that leaves names out,
    /// with a bar its width in its place. `background` is what's behind it, which covers the bar on screen.
    func screenshotHiddenName(background: Color) -> some View {
        modifier(HiddenName(background: background))
    }

    /// Leaves a profile picture out of screenshots of a network that leaves names out, with a circle and
    /// an eye in its place.
    func screenshotHiddenPicture(size: CGFloat = FatlineStyle.avatarSize) -> some View {
        modifier(HiddenPicture(size: size))
    }

    /// Leaves this whole screen out of screenshots of a network that leaves posts out, and of one that
    /// leaves names out when `forNames`, for a screen that's all names. Its bars stay. Behind it is the
    /// network's card.
    func screenshotHiddenScreen(forNames: Bool = false) -> some View {
        modifier(HiddenScreen(forNames: forNames))
    }
}

private struct HiddenName: ViewModifier {
    let background: Color
    @Environment(\.screenshotRule) private var rule

    func body(content: Content) -> some View {
        if rule == .names {
            // The name stays in the layout, unseen, so the row keeps its size and baseline. The marked copy
            // goes over it, and the bar under it, which shows only where the marked copy is left out.
            content
                .hidden()
                .background(alignment: .leading) {
                    Capsule()
                        .fill(FatlineStyle.quiet)
                        .frame(height: FatlineStyle.hiddenNameHeight)
                }
                .overlay(alignment: .topLeading) {
                    ScreenshotHidden { content.background(background) }
                }
        } else {
            content
        }
    }
}

private struct HiddenPicture: ViewModifier {
    let size: CGFloat
    @Environment(\.screenshotRule) private var rule

    func body(content: Content) -> some View {
        if rule == .names {
            content
                .hidden()
                .background {
                    Image(systemName: "eye.slash")
                        .font(.system(size: size * FatlineStyle.hiddenPictureGlyphShare))
                        .foregroundStyle(FatlineStyle.secondary)
                        .frame(width: size, height: size)
                        .background(FatlineStyle.quiet, in: .circle)
                }
                .overlay { ScreenshotHidden { content } }
        } else {
            content
        }
    }
}

private struct HiddenScreen: ViewModifier {
    let forNames: Bool
    @Environment(\.screenshotRule) private var rule

    func body(content: Content) -> some View {
        content.background {
            if rule == .posts || (forNames && rule == .names) { HiddenScreenMarker() }
        }
    }
}

/// Marks views so iOS leaves them out of screenshots, screen recordings, mirroring and the app switcher.
/// iOS has no API for it. As Signal (`ScreenshotBlocking.swift`) and Telegram
/// (`setLayerDisableScreenshots`) do, this borrows a secure text field's: turning `isSecureTextEntry` on
/// marks the field's canvas view's layer, so the view's own layer stands in for the canvas's while it
/// flips. If iOS stops naming the canvas view so, nothing is marked and screenshots show everything, as
/// before.
@MainActor
enum ScreenshotHiding {
    static func set(_ hidden: Bool, on view: UIView) {
        let field = UITextField()
        guard let canvas = field.subviews.first(where: { String(describing: type(of: $0)).contains("TextLayoutCanvasView") }) else {
            return
        }
        let own = canvas.layer
        canvas.setValue(view.layer, forKey: "layer")
        field.isSecureTextEntry = !hidden
        field.isSecureTextEntry = hidden
        // The canvas takes its layer back before it goes, or it would take down one it doesn't own.
        canvas.setValue(own, forKey: "layer")
    }
}

/// `content`, drawn in a view of its own that screenshots leave out. It gets the screen's environment,
/// and touches go through it to the screen, so taps on a name or picture still open their card.
struct ScreenshotHidden<Content: View>: View {
    @ViewBuilder let content: Content
    @Environment(\.self) private var environment

    var body: some View {
        HiddenHost(content: content.environment(\.self, environment))
    }
}

private struct HiddenHost<Content: View>: UIViewControllerRepresentable {
    let content: Content

    func makeUIViewController(context: Context) -> UIHostingController<Content> {
        let host = UIHostingController(rootView: content)
        host.view.backgroundColor = .clear
        host.view.isUserInteractionEnabled = false
        host.safeAreaRegions = []
        host.sizingOptions = [.intrinsicContentSize]
        ScreenshotHiding.set(true, on: host.view)
        return host
    }

    func updateUIViewController(_ host: UIHostingController<Content>, context: Context) {
        host.rootView = content
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiViewController host: UIHostingController<Content>, context: Context) -> CGSize? {
        host.sizeThatFits(in: CGSize(width: proposal.width ?? .greatestFiniteMagnitude, height: proposal.height ?? .greatestFiniteMagnitude))
    }
}

/// Marks the view of the view controller this sits in: the screen's content, under its bars. A screenshot
/// shows what's behind it, down to the first view with a background of its own. In a tab, that's the
/// tab's own hosting view, so whatever should show goes behind the tab's navigation stack.
private struct HiddenScreenMarker: UIViewRepresentable {
    func makeUIView(context: Context) -> Marker { Marker() }
    func updateUIView(_ marker: Marker, context: Context) {}

    static func dismantleUIView(_ marker: Marker, coordinator: ()) {
        marker.unmark()
    }

    final class Marker: UIView {
        private weak var marked: UIView?

        override func didMoveToWindow() {
            super.didMoveToWindow()
            guard window != nil, marked == nil else { return }
            var next = self.next
            while let responder = next, !(responder is UIViewController) { next = responder.next }
            guard let screen = (next as? UIViewController)?.view else { return }
            ScreenshotHiding.set(true, on: screen)
            marked = screen
        }

        func unmark() {
            if let marked { ScreenshotHiding.set(false, on: marked) }
            marked = nil
        }
    }
}
