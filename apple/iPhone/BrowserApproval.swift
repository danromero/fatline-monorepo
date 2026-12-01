import SwiftUI

/// "Sign in on the web?" A browser's sign-in link arrived, from the Camera or the link's page
/// (`BrowserLink`). The network and the browser's name, then Approve, which sends the join for the
/// browser's key (docs/NETWORK.md, Browsers). Nothing is sent before that. No matching code: scanning
/// your own screen always matches, so the owner dropped it on November 25, 2026.
/// The canvas's "iPhone app: approve a browser", in a sheet only as tall as what's in it: option A on
/// the "Sign in on the web? padding" canvas (https://claude.ai/artifact/7fFAReEkaQDazypky6HeMW).
struct BrowserApproval: View {
    private enum Stage: Equatable {
        case asking
        case working
        /// Sent: the browser is in, or waits for the admin as this iPhone does.
        case sent(NetworkMembership.Status)
        /// Nothing to send: the code is too old, or this iPhone isn't in the network.
        case stopped(BrowserLink.Problem)
    }

    let link: BrowserLink
    let networks: NetworkModel
    /// Closes the sheet.
    let close: () -> Void
    /// Closes the sheet, then opens Add Network with the link's invite.
    let join: (URL) -> Void
    /// Hears how tall what's on the sheet is, for each step, so the sheet can be that tall.
    let fit: (CGFloat) -> Void

    @State private var stage: Stage
    /// The network's name as it was when the sheet opened, so it can't change under the question.
    @State private var network: String
    @State private var error: String?

    init(
        link: BrowserLink, networks: NetworkModel, close: @escaping () -> Void, join: @escaping (URL) -> Void,
        fit: @escaping (CGFloat) -> Void
    ) {
        self.link = link
        self.networks = networks
        self.close = close
        self.join = join
        self.fit = fit
        switch networks.membership(for: link) {
        case .success(let membership):
            _stage = State(initialValue: .asking)
            _network = State(initialValue: membership.title)
        case .failure(let problem):
            _stage = State(initialValue: .stopped(problem))
            _network = State(initialValue: link.host)
        }
    }

    var body: some View {
        Group {
            switch stage {
            case .asking, .working: question
            case .sent(.pending):
                page(title: "Not in yet", instruction: "You’re still waiting for this network’s admin. The browser gets in when you do.") {
                    primary("Done", action: close)
                }
            case .sent:
                page(title: "Signed in", instruction: "Go back to your browser.") {
                    primary("Done", action: close)
                }
            case .stopped(.notMember):
                if let invite = link.inviteLink {
                    page(title: "Can’t sign in", instruction: "You’re not in this network on this iPhone. Join it, then scan the code again.") {
                        primary("Join") { join(invite) }
                        cancel
                    }
                } else {
                    stopped(.notMember)
                }
            case .stopped(let problem):
                stopped(problem)
            }
        }
        .foregroundStyle(FatlineStyle.ink)
        .background(FatlineStyle.paper.ignoresSafeArea())
        .tint(FatlineStyle.action)
        .interactiveDismissDisabled(stage == .working)
    }

    private var question: some View {
        page(title: "Sign in on the web?", instruction: "Only approve a browser you opened yourself.") {
            // The note explains the card, so it sits closer to it than the groups sit to each other.
            VStack(alignment: .leading, spacing: FatlineStyle.groupGap) {
                VStack(spacing: 0) {
                    row("Network", network)
                    FatlineDivider().padding(.leading, FatlineStyle.gutter)
                    row("Browser", link.shownName)
                }
                .background(FatlineStyle.quiet, in: .rect(cornerRadius: FatlineStyle.cardRadius, style: .continuous))
                // Since build 31, Activity lists your browsers and signs one out, on the iPhone as on the web.
                Text(verbatim: "That browser will read and post as you on \(network), and nowhere else. Sign it out any time in Activity, here or on the web.")
                    .font(FatlineStyle.meta)
                    .foregroundStyle(FatlineStyle.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        } actions: {
            if let error {
                Text(error)
                    .font(FatlineStyle.meta)
                    .foregroundStyle(FatlineStyle.danger)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("browser-error")
            }
            Button(action: approve) {
                Text(stage == .working ? "Approving…" : "Approve").frame(maxWidth: .infinity)
            }
            .buttonStyle(FatlinePrimaryButton(isWorking: stage == .working))
            .keyboardShortcut(.defaultAction)
            .disabled(stage == .working)
            .accessibilityIdentifier("browser-approve")
            cancel.disabled(stage == .working)
        }
    }

    /// A label at the leading edge and what it is at the trailing edge. A long name wraps, so a
    /// network or a browser shows whole, with the label on its first line.
    private func row(_ label: String, _ value: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: FatlineStyle.gutter) {
            Text(label)
                .font(FatlineStyle.body)
                .foregroundStyle(FatlineStyle.secondary)
            Text(verbatim: value)
                .font(FatlineStyle.bodyStrong)
                .multilineTextAlignment(.trailing)
                .frame(maxWidth: .infinity, alignment: .trailing)
        }
        .padding(.horizontal, FatlineStyle.gutter)
        .padding(.vertical, FatlineStyle.itemGap)
        .frame(minHeight: FatlineStyle.listRowHeight)
        .accessibilityElement(children: .combine)
    }

    private func stopped(_ problem: BrowserLink.Problem) -> some View {
        page(title: "Can’t sign in", instruction: problem.localizedDescription) {
            primary("OK", action: close)
        }
    }

    /// The step pattern in a sheet as tall as it: the title and one instruction, what to look at, and
    /// the buttons, a section apart, with the same room on every side. It scrolls only when it's taller
    /// than the screen allows.
    private func page<Content: View, Actions: View>(
        title: String, instruction: String, @ViewBuilder content: () -> Content, @ViewBuilder actions: () -> Actions
    ) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: FatlineStyle.sectionGap) {
                FatlineStepHeader(title: title, instruction: instruction)
                content()
                VStack(spacing: FatlineStyle.itemGap) { actions() }
            }
            .padding(FatlineStyle.fittedSheetInset)
            .frame(maxWidth: .infinity, alignment: .leading)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { fit($0) }
        }
        .scrollBounceBehavior(.basedOnSize)
        // The sheet keeps room for the home bar below its content. The buttons' own room is enough, so
        // the content runs to the sheet's edge and the sheet takes the content's height (`Host`).
        .ignoresSafeArea(.container, edges: .bottom)
    }

    private func page<Actions: View>(title: String, instruction: String, @ViewBuilder actions: () -> Actions) -> some View {
        page(title: title, instruction: instruction, content: { EmptyView() }, actions: actions)
    }

    private func primary(_ title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title).frame(maxWidth: .infinity)
        }
        .buttonStyle(FatlinePrimaryButton())
        .keyboardShortcut(.defaultAction)
    }

    /// As tall as the button above it, with its text at the same size, as on the canvas.
    private var cancel: some View {
        Button(action: close) {
            Text("Cancel").font(FatlineStyle.bodyStrong)
        }
        .buttonStyle(FatlineOutlineButton(fills: true))
        .keyboardShortcut(.cancelAction)
        .accessibilityIdentifier("browser-cancel")
    }

    private func approve() {
        Platform.haptic(.tap)
        error = nil
        stage = .working
        Task {
            do {
                let status = try await networks.approveBrowser(link)
                if status == .refused { throw NetworkError.refused }
                stage = .sent(status)
                Platform.haptic(.done)
            } catch let problem as BrowserLink.Problem {
                // The code went stale, or the network was left, while the question was up.
                stage = .stopped(problem)
            } catch {
                stage = .asking
                self.error = error.localizedDescription
            }
        }
    }
}

/// Shows "Sign in on the web?" as a sheet over whatever is on screen: the feed, Settings, the
/// composer, a network's welcome, or setup. A link can arrive under any of them, at launch too.
///
/// The sheet has a window of its own, above the app's. SwiftUI shows one sheet or cover per screen,
/// and when one of the app's own comes up from the screen a sheet was put on by hand, it closes that
/// sheet: at a cold launch into a network not yet welcomed, the welcome took this one down as it
/// appeared (the Simulator walk, November 25, 2026). Nothing the app shows reaches this window.
@MainActor
enum BrowserApprovalSheet {
    private static var window: UIWindow?
    private static weak var showing: Host?

    /// `join` opens Add Network with an invite's link, once the sheet has closed.
    static func present(_ link: BrowserLink, networks: NetworkModel, join: @escaping (URL) -> Void) {
        // A code scanned while another's question is up takes its place.
        if let showing, window != nil, !showing.isBeingDismissed {
            showing.rootView = content(link, networks: networks, host: showing, join: join)
            return
        }
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        guard let scene = scenes.first(where: { $0.activationState == .foregroundActive }) ?? scenes.first else { return }
        let window = UIWindow(windowScene: scene)
        // Over the app's screens and their sheets, and under the system's alerts.
        window.windowLevel = .normal + 1
        window.backgroundColor = .clear
        let root = UIViewController()
        root.view.backgroundColor = .clear
        window.rootViewController = root
        window.isHidden = false
        self.window = window

        let host = Host(rootView: AnyView(EmptyView()))
        host.rootView = content(link, networks: networks, host: host, join: join)
        // Only as tall as what's on it, which iOS floats in from the screen's edges. A detent leaves out
        // the room the sheet keeps below it for the home bar, which the content already covers.
        host.sheetPresentationController?.detents = [.custom(identifier: Host.fitted) { [weak host] context in
            guard let host, host.fittedHeight > 0 else { return context.maximumDetentValue / 2 }
            return min(host.fittedHeight - host.view.safeAreaInsets.bottom, context.maximumDetentValue)
        }]
        // Closed by a button or pulled down: the window goes with the sheet.
        host.closed = {
            window.isHidden = true
            if self.window === window { self.window = nil }
        }
        showing = host
        root.present(host, animated: true)
    }

    private static func content(_ link: BrowserLink, networks: NetworkModel, host: Host, join: @escaping (URL) -> Void) -> AnyView {
        AnyView(
            BrowserApproval(link: link, networks: networks) { [weak host] in
                host?.dismiss(animated: true)
            } join: { [weak host] invite in
                host?.dismiss(animated: true) { join(invite) }
            } fit: { [weak host] height in
                host?.fittedHeight = height
            }
            // Each link's question starts over.
            .id(link)
        )
    }

    /// Says when the sheet has gone, however it went.
    private final class Host: UIHostingController<AnyView> {
        static let fitted = UISheetPresentationController.Detent.Identifier("fitted")

        var closed: (() -> Void)?
        /// How tall the sheet's content is. A step that's taller or shorter moves the sheet with it.
        var fittedHeight: CGFloat = 0 {
            didSet {
                if fittedHeight != oldValue { refit() }
            }
        }

        override func viewSafeAreaInsetsDidChange() {
            super.viewSafeAreaInsetsDidChange()
            refit()
        }

        private func refit() {
            guard fittedHeight > 0, let sheet = sheetPresentationController else { return }
            sheet.animateChanges { sheet.invalidateDetents() }
        }

        override func viewDidDisappear(_ animated: Bool) {
            super.viewDidDisappear(animated)
            guard isBeingDismissed else { return }
            closed?()
            closed = nil
        }
    }
}
