import SwiftUI

@main
struct FatlineApp: App {
    @UIApplicationDelegateAdaptor(FatlineAppDelegate.self) private var appDelegate

    init() {
        // The unit tests' host skips it, or it would clear a Simulator's saved account.
        let isTesting = ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil
        let install = isTesting ? FreshInstall.Outcome.earlierInstall : FreshInstall.runForApp()
        LaunchLog.opened()
        if !isTesting { FarcasterLeftovers.clear() }
        if !isTesting {
            ReleaseNotes.shared.start(freshInstall: install != .earlierInstall)
            Task { await ReleaseNotes.shared.refresh() }
            Task { await FarcasterNotices.shared.refresh() }
        }
        if install == .cleared { LaunchLog.record(.info, "Fresh install", "Cleared the sign-in an earlier install left") }
    }

    var body: some Scene {
        WindowGroup { AppRoot() }
    }
}

/// The splash state belongs to a view, not the App: an animated change to App state doesn't reach
/// the window's views, so the splash would vanish without fading. It stays false for as long as
/// the window lives, so returning from the background never replays the splash.
private struct AppRoot: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @State private var showSplash = true
    @State private var splashGone = false

    var body: some View {
        Composer(splashGone: splashGone)
            .measuresHomeBar()
            .overlay {
                if showSplash {
                    SplashScreen()
                        .transition(reduceMotion ? .opacity : .opacity.combined(with: .scale(scale: 1.12)))
                        .allowsHitTesting(false)
                }
            }
            .statusBarHidden(showSplash)
            .task {
                await Task.yield()
                withAnimation(.easeOut(duration: 0.2)) { showSplash = false } completion: { splashGone = true }
            }
            // For Debug's Launch Log: when the app left the screen and came back.
            .onChange(of: scenePhase) { old, phase in
                switch phase {
                case .background:
                    LaunchLog.record(.info, "Went to background")
                    LaunchLog.flush()
                case .inactive where old == .active:
                    LaunchLog.record(.info, "Went inactive")
                case .active:
                    LaunchLog.cameBack()
                    // Notifications may have been turned on or off in iOS Settings meanwhile.
                    Task { await PushCenter.shared.refreshAuthorization() }
                default:
                    break
                }
            }
    }
}

/// Matches the system launch screen in Info.plist exactly, so the handoff between them is invisible.
private struct SplashScreen: View {
    var body: some View {
        ZStack {
            Color("SplashBackground")
            Image("SplashMark")
        }
        .ignoresSafeArea()
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

private struct Composer: View {
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.openURL) private var openURL
    @State private var networks = NetworkModel()
    /// Add Network was chosen in the network menu.
    @State private var addingNetwork = false
    @State private var builds = BuildCheck()
    /// An alert shown during the splash would sit over it.
    let splashGone: Bool

    private func openLink(_ url: URL) {
        guard let target = networks.open(url) else { return }
        // A browser's sign-in link asks over whatever is showing, and changes nothing under it.
        if case .browser(let link) = target {
            BrowserApprovalSheet.present(link, networks: networks, join: openLink)
            return
        }
        addingNetwork = target == .join
    }

    /// What the network reads restart on: another network, the app coming forward, or one joined or left.
    private struct NetworkPoll: Hashable {
        let host: String?
        let active: Bool
        let count: Int
        /// The first touch after five minutes without one (`Touches`).
        let returns: Int
    }

    /// What the notice about Farcaster leaving waits on (`FarcasterNotice`): the app in front with the
    /// splash gone, a membership here that came with Farcaster, and a notice from fatline.tech not yet
    /// gone on from.
    private struct NoticeWait: Hashable {
        let inFront: Bool
        let farcaster: Bool
        let due: Int?
    }

    private var hasFarcaster: Bool {
        FarcasterNotice.applies(memberships: networks.memberships)
    }

    /// Shows the notice once it's due, over whatever is up. Continue is what spends it, so a kill
    /// before then shows it again.
    private func showNoticeIfDue() {
        guard splashGone, scenePhase == .active else { return }
        let staying = FarcasterNotices.staying(networks.memberships)
        #if DEBUG
        if let forced = FarcasterNotices.forced {
            if !Self.forcedNoticeShown { Self.forcedNoticeShown = FarcasterNoticeWindow.show(forced, networks: staying) {} }
            return
        }
        #endif
        let store = FarcasterNotices.shared
        guard hasFarcaster, let notice = store.due else { return }
        FarcasterNoticeWindow.show(notice, networks: staying) { store.markSeen(notice) }
    }

    #if DEBUG
    /// `-FatlineNotice show` shows it once a launch.
    private static var forcedNoticeShown = false
    #endif

    /// What the app switcher's cover loads its mark again for.
    private struct SwitcherMark: Hashable {
        let host: String?
        let icon: String?
        let rule: ScreenshotRule?
    }

    var body: some View {
        Group {
            if let membership = networks.selected {
                // Its own identity, so switching networks starts clean.
                NetworkHome(membership: membership) { addingNetwork = true }
                    .id(membership.host)
            } else {
                GettingStarted()
            }
        }
        .tint(FatlineStyle.action)
        // A network's feed counts as read only while the app is active with nothing over it.
        .onChange(of: scenePhase == .active && !addingNetwork, initial: true) { _, inFront in
            networks.appInFront = inFront
        }
        .fullScreenCover(isPresented: $addingNetwork) {
            AddNetworkFlow { addingNetwork = false }
        }
        // A post's link, an invite's, or a browser's sign-in link: `fatline://open` or `fatline://join`
        // from its page, or its own address as a universal link.
        .onOpenURL(perform: openLink)
        .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
            if let url = activity.webpageURL { openLink(url) }
        }
        // Reads the network showing, and looks for news in the others, now and each minute while the
        // app is in front and was touched in the last five minutes; left alone, every five (`PollPace`).
        // Coming forward, or the first touch after that, starts it again, so it reads right away.
        .task(id: NetworkPoll(host: networks.selectedHost, active: scenePhase == .active, count: networks.memberships.count,
                              returns: Touches.shared.returns)) {
            guard scenePhase == .active, !networks.memberships.isEmpty else { return }
            Touches.shared.cameForward()
            var checked = Date.distantPast
            while !Task.isCancelled {
                if PollPace.isDue(now: .now, touched: Touches.shared.last, checked: checked) {
                    await networks.refresh()
                    await networks.checkOthers()
                    checked = .now
                }
                try? await Task.sleep(for: .seconds(NetworkModel.pollInterval))
            }
        }
        .modifier(ForcedLeftFarcaster())
        .modifier(ForcedPasskeyPrompt())
        // A way into a network that stopped, as when the app was killed mid-join, finishes on launch.
        .onAppear { if !networks.pendingHosts.isEmpty { addingNetwork = true } }
        .onAppear { PushCenter.shared.attach(networks) }
        // A tapped notification opens its network, over Add Network.
        .onChange(of: networks.notificationOpening) { _, opening in
            if opening != nil { addingNetwork = false }
        }
        .task(id: NoticeWait(inFront: splashGone && scenePhase == .active, farcaster: hasFarcaster,
                             due: FarcasterNotices.shared.due?.id)) { showNoticeIfDue() }
        // For Settings' row, which opens the notice again.
        .onChange(of: hasFarcaster, initial: true) { _, has in FarcasterNotices.shared.hasFarcaster = has }
        .task { await builds.runIfDue() }
        #if DEBUG
        .task { await networks.joinFromLaunch() }
        #endif
        .onChange(of: scenePhase) { _, phase in
            guard phase == .active else {
                // First, so it's up before iOS takes the switcher's picture.
                SwitcherCover.show(for: networks.selected)
                // What was read goes now, rather than waiting out the minute.
                networks.reportSeenNow()
                return
            }
            SwitcherCover.hide()
            Task { await builds.runIfDue() }
            Task { await FarcasterNotices.shared.refresh() }
        }
        .task(id: SwitcherMark(host: networks.selected?.host, icon: networks.selected?.icon,
                               rule: networks.selected?.screenshotRule)) {
            await SwitcherCover.prepare(for: networks.selected)
        }
        .alert(builds.offered.map { "Fatline build \($0.build) is available" } ?? "", isPresented: Binding(
            get: { builds.offered != nil && splashGone },
            set: { if !$0 { builds.dismiss() } }
        ), presenting: builds.offered) { offer in
            Button("Open TestFlight") { openURL(offer.link) }
            Button("Later", role: .cancel) {}
        } message: { _ in
            Text("You have build \(builds.current).")
        }
        // Last, so the covers and sheets above have them too. Activity's Fatline row reads `builds`.
        .environment(networks)
        .environment(builds)
    }
}

/// A Debug build opened with `-FatlinePasskeyPrompt show` shows the passkey prompt (MakePasskeyScreen) at
/// launch, for a member who came with Farcaster to a made-up 37 Club, for looking at it in the Simulator:
/// `-FatlinePasskeyPromptDay 2026-12-06` names the day it plans to leave, as `GET /network` would. A
/// Release build shows it only when a network turns it on.
private struct ForcedPasskeyPrompt: ViewModifier {
    #if DEBUG
    @State private var showing = UserDefaults.standard.string(forKey: "FatlinePasskeyPrompt") == "show"

    private var membership: NetworkMembership {
        var membership = NetworkMembership(host: "37.fatline.tech", fid: 3, key: Data(), issued: 0, approval: "", status: .approved)
        membership.name = "37 Club"
        return membership
    }
    #endif

    func body(content: Content) -> some View {
        #if DEBUG
        content.fullScreenCover(isPresented: $showing) {
            MakePasskeyScreen(membership: membership, day: LeavingDay.words(UserDefaults.standard.string(forKey: "FatlinePasskeyPromptDay"))) {
                showing = false
            }
        }
        #else
        content
        #endif
    }
}

/// A Debug build opened with `-FatlineLeftFarcaster show` shows "left Farcaster" (LeftFarcasterScreen) at
/// launch over a made-up network, for looking at it in the Simulator: `-FatlineLeftFarcasterNetwork "37 Club"`
/// names it, `-FatlineLeftFarcasterPasskey NO` draws it for a member with no passkey, and
/// `-FatlineLeftFarcasterOwn YES` for one whose account the network always kept. A Release build
/// shows it only when a network says it left.
private struct ForcedLeftFarcaster: ViewModifier {
    #if DEBUG
    @State private var showing = UserDefaults.standard.string(forKey: "FatlineLeftFarcaster") == "show"

    private var membership: NetworkMembership {
        var membership = NetworkMembership(host: "37.fatline.tech", fid: 3, key: Data(), issued: 0, approval: "", status: .approved)
        membership.name = UserDefaults.standard.string(forKey: "FatlineLeftFarcasterNetwork") ?? "37 Club"
        membership.leftFarcaster = 1_796_000_000
        if UserDefaults.standard.bool(forKey: "FatlineLeftFarcasterOwn") { membership.ownDeviceKey = Data(repeating: 1, count: 32) }
        return membership
    }

    private var hasPasskey: Bool {
        UserDefaults.standard.object(forKey: "FatlineLeftFarcasterPasskey") == nil || UserDefaults.standard.bool(forKey: "FatlineLeftFarcasterPasskey")
    }
    #endif

    func body(content: Content) -> some View {
        #if DEBUG
        content.fullScreenCover(isPresented: $showing) {
            LeftFarcasterScreen(membership: membership, hasPasskey: hasPasskey) { showing = false }
        }
        #else
        content
        #endif
    }
}
