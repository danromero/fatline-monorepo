import PhotosUI
import SwiftUI
import UIKit

// A Fatline network on iPhone: its feed and Activity as the system's tabs, with the network's mark at
// the top left opening the network menu, which switches networks and opens Settings, and Members at the
// top right.

/// Where a network's feed or Activity has gone from its first screen.
enum NetworkRoute: Hashable {
    /// A post and its replies: the conversation's post, opened. `lit` is a reply the feed or a
    /// notification was about, shown in its stack and lit for a moment.
    case thread(NetworkPost, lit: String? = nil)
    /// A reply on its own screen: what it answers above it, its replies under it.
    case reply(NetworkPost)
    /// The network's members, from the top bar's trailing button.
    case members
    /// Everyone one of Activity's join rows names, newest first.
    case joined([NetworkJoin])
    /// Every release note, from Activity's Fatline row, with what that visit found already read.
    case whatsNew(readBefore: Set<Int>)
    /// The Lobby, from its bar on Home (Labs).
    case lobby
}

private extension View {
    /// Where `NetworkRoute`s lead, for the feed's stack and Activity's. `open` goes on from a post's
    /// screen to another, in the same stack.
    func networkRoutes(open: @escaping (NetworkRoute) -> Void) -> some View {
        navigationDestination(for: NetworkRoute.self) { route in
            Group {
                switch route {
                case .thread(let post, let lit):
                    NetworkThreadView(post: post, lit: lit, open: open).tabBar(showingPost: true).screenshotHiddenScreen()
                case .reply(let post):
                    NetworkThreadView(post: post, opensReply: true, open: open).tabBar(showingPost: true).screenshotHiddenScreen()
                case .members: NetworkMembersView().tabBar(showingPost: true).screenshotHiddenScreen(forNames: true)
                case .joined(let joins): NetworkJoinedView(joins: joins).tabBar(showingPost: true).screenshotHiddenScreen(forNames: true)
                case .whatsNew(let readBefore): WhatsNewView(readBefore: readBefore, linksMembers: true).tabBar(showingPost: true)
                case .lobby: NetworkLobbyView().tabBar(showingPost: true).screenshotHiddenScreen()
                }
            }
            .modifier(QuoteOpener(open: open))
        }
        .modifier(QuoteOpener(open: open))
    }
}

/// A quoted post's card opens that post in the same stack: a post on its screen, a reply on its own.
private struct QuoteOpener: ViewModifier {
    let open: (NetworkRoute) -> Void
    @Environment(NetworkModel.self) private var model

    func body(content: Content) -> some View {
        content.environment(\.openQuote) { hash in
            Task { @MainActor in
                guard let post = try? await model.thread(hash).post, !post.deleted, !post.hidden else {
                    model.toast = "That post isn’t here."
                    return
                }
                open(post.parent == nil ? .thread(post) : .reply(post))
            }
        }
    }
}

/// Where Settings has gone.
enum NetworkSettingsRoute: Hashable {
    case profile, passkeys, notifications, muted, labs, debug, checks, log, pushTest
    case whatsNew(readBefore: Set<Int>)
}

/// A network's screens, or where it stands while the admin decides.
struct NetworkHome: View {
    let membership: NetworkMembership
    /// Starts joining another network, from the network menu.
    let addNetwork: () -> Void

    @Environment(NetworkModel.self) private var model
    @Environment(\.openURL) private var openURL
    @State private var tab = FatlineTab.home
    @State private var path: [NetworkRoute] = []
    @State private var activityPath: [NetworkRoute] = []
    /// Where the feed and Activity are scrolled, so tapping the tab you're on can take it back to the top.
    @State private var feedPosition = ScrollPosition()
    @State private var activityPosition = ScrollPosition()
    @State private var settingsPath: [NetworkSettingsRoute] = []
    @State private var composing = false
    @State private var showingSettings = false
    @State private var intro: NetworkIntro?
    /// The passkey prompt, once per network on this device (NetworkPasskeys).
    @State private var askingPasskey = false
    /// The `passkeyNudge` the prompt on screen is for, so its screen marks that value, not a newer one.
    @State private var askingNudge: Int64?
    /// "Left Farcaster", once, when the app first hears this network left (LeftFarcasterScreen), and
    /// whether the member's list had a passkey then.
    @State private var tellingLeft = false
    @State private var leftHasPasskey = false
    @Namespace private var composeZoom
    /// Compose opens on Story, from your face in the stories row.
    @State private var composingStory = false
    /// Stories being watched, and whose, for the zoom back into their ring.
    @State private var watching: StoryWatch?
    @State private var watchingFID: UInt64 = 0
    @Namespace private var storyZoom

    private var approved: Bool { membership.status == .approved }
    /// What a screenshot may show: nothing hidden before the network lets you in, or for its admins.
    private var screenshotRule: ScreenshotRule { membership.screenshotRule }
    /// The feed, or a post opened from it, is the screen in front, for twice-a-day summaries' "read".
    private var feedInFront: Bool { approved && tab == .home && !showingSettings && !composing }
    /// The network's first screens, when one is due and no sheet is up for it to collide with: its
    /// welcome, or the notifications step alone for someone already in whom iOS has never asked.
    private var dueIntro: NetworkIntro? {
        guard !showingSettings, !composing else { return nil }
        let welcome = model.welcome(for: membership.host)
        guard welcome != nil || dueNotifications(afterWelcome: false) != nil else { return nil }
        return NetworkIntro(host: membership.host, welcome: welcome)
    }

    /// The notifications step, until it's done for this network on this device. After a welcome it
    /// shows unless iOS has Fatline's notifications off. Alone, only while iOS still has its alert, and
    /// never ahead of a welcome that's waiting for the network's first read.
    private func dueNotifications(afterWelcome: Bool) -> NetworkNotificationsAsk? {
        let push = PushCenter.shared
        guard approved, membership.host == model.selectedHost, !model.notificationsAsked(membership.host),
              push.authorizationKnown, !push.offInSettings,
              afterWelcome || (push.authorization == .notDetermined && model.wasWelcomed(membership.host)) else { return nil }
        return NetworkNotificationsAsk(membership: membership)
    }

    private struct PasskeyPromptKey: Hashable {
        let approved: Bool
        let intro: Bool
        /// Home is in front: its tab, with no sheet, composer or story over it.
        let homeInFront: Bool
        /// The network's `passkeyNudge`: a new value is a new ask.
        let nudge: Int64?
        /// "Left Farcaster" is up or due, which the prompt waits for.
        let left: Bool
    }

    /// Home is what's on screen: its tab, with nothing over it. The prompt waits for it.
    private var homeInFront: Bool { tab == .home && !showingSettings && !composing && watching == nil }

    /// The passkey prompt, once each time the network's admin turns it on (`passkeyNudge`), for a member
    /// with no passkey there, after the welcome, and only while Home is in front (`PasskeyNudge`). The
    /// value is spent by the prompt's own screen as it appears (`MakePasskeyScreen`), not here, so a
    /// kill before then doesn't spend the ask.
    private func askForPasskeyIfDue() async {
        let host = membership.host
        guard approved, intro == nil, dueIntro == nil, homeInFront, !tellingLeft, !model.leftFarcasterDue(host),
              model.passkeyNudgeDue(host, hasPasskey: nil) else { return }
        do { try await Task.sleep(for: .seconds(1)) } catch { return }
        // The network leaves the nudge out once the member has a passkey; the list says so too, for one
        // just made on another device.
        guard let passkeys = try? await model.passkeys(on: host), !Task.isCancelled,
              model.passkeyNudgeDue(host, hasPasskey: !passkeys.isEmpty) else { return }
        guard intro == nil, homeInFront, !tellingLeft else { return }
        askingNudge = model.passkeyNudge
        askingPasskey = true
    }

    private struct LeftPromptKey: Hashable {
        let approved: Bool
        let intro: Bool
        let homeInFront: Bool
        let left: Int64?
    }

    /// "Left Farcaster", once, the first time the app hears this network left, ahead of the passkey
    /// prompt and after the welcome, only while Home is in front. Its screen spends it, so a kill before
    /// then shows it again.
    private func tellLeftIfDue() async {
        let host = membership.host
        guard approved, intro == nil, dueIntro == nil, homeInFront, !askingPasskey, model.leftFarcasterDue(host) else { return }
        do { try await Task.sleep(for: .seconds(1)) } catch { return }
        let passkeys = try? await model.passkeys(on: host)
        guard !Task.isCancelled, intro == nil, homeInFront, !askingPasskey, model.leftFarcasterDue(host) else { return }
        leftHasPasskey = passkeys.map { !$0.isEmpty } ?? false
        tellingLeft = true
    }

    private func openLinkedPost() async {
        guard approved, let link = model.linkedPost(in: membership.host) else { return }
        do {
            let post = try await model.linkedThread(link.hash)
            showingSettings = false
            composing = false
            tab = .home
            path = [.thread(post)]
            model.linkedPostOpened(link)
        } catch is CancellationError {
            return
        } catch {
            model.linkedPostOpened(link)
            model.toast = "That post isn’t here."
        }
    }

    /// What a notification's screen waits on: the network letting you in, for "You're in."
    private struct NotificationKey: Hashable {
        let opening: NetworkModel.NotificationOpening?
        let approved: Bool
    }

    /// A tapped notification's screen: a post with a reply lit, the feed, Activity, or the admin pages.
    private func openNotification() async {
        guard let opening = model.notificationOpening(in: membership.host) else { return }
        // A waiting request shows where it stands until the network lets you in.
        guard approved else {
            if opening.target == .feed { model.notificationOpened(opening) }
            return
        }
        showingSettings = false
        composing = false
        switch opening.target {
        case .thread(let hash, let lit):
            do {
                let post = try await model.thread(hash).post
                tab = .home
                path = [.thread(post, lit: lit)]
            } catch is CancellationError {
                return
            } catch {
                model.toast = "That post isn’t here."
            }
        case .feed:
            tab = .home
            path = []
        case .activity:
            tab = .activity
            activityPath = []
        case .manage:
            tab = .home
            if membership.isAdmin, let link = try? await model.adminLink() { openURL(link) }
        }
        model.notificationOpened(opening)
    }

    var body: some View {
        // Each tab keeps its own navigation, so coming back finds it as it was.
        TabView(selection: selection) {
            Tab("Home", systemImage: "house", value: FatlineTab.home) {
                home
            }
            if approved {
                Tab("Activity", systemImage: "tray", value: FatlineTab.activity) {
                    activity
                }
                .badge(model.newActivityCount)
            }
        }
        // Two tabs make a small bar, so it stays full while you read, with Activity's count in view.
        .tabBarMinimizeBehavior(.never)
        // A sidebar on iPad, when the app gets there.
        .tabViewStyle(.sidebarAdaptable)
        .tint(FatlineStyle.action)
        // A picture, name, or @username opens that member's card. Your own card's Edit Profile opens Settings at Profile.
        .memberCards {
            settingsPath = [.profile]
            showingSettings = true
        }
        // iOS 27 requires the selection to be a tab that shows, and Activity goes if the network stops letting you in.
        .onChange(of: approved) { _, approved in
            if !approved, tab == .activity { tab = .home }
        }
        // Beside the tab bar on both tabs' first screens. A post has its reply bar there instead.
        .overlay {
            ZStack {
                if approved, showsCompose {
                    ComposeButton(zoom: composeZoom) {
                        composingStory = false
                        composing = true
                    }
                        .transition(.opacity)
                }
            }
            .animation(.snappy(duration: 0.2), value: showsCompose)
        }
        .sheet(isPresented: $showingSettings) { settings }
        // Once per network on this device, after its first read: the welcome, then what it may send.
        // Only their own buttons close them.
        .onChange(of: dueIntro, initial: true) { _, due in
            if intro == nil { intro = due }
        }
        .fullScreenCover(item: $intro) { shown in
            NetworkIntroScreens(intro: shown, notifications: { dueNotifications(afterWelcome: true) }) { intro = nil }
        }
        // After the welcome, never over it: a member with no passkey on a network that takes them.
        .task(id: PasskeyPromptKey(approved: approved, intro: intro == nil && dueIntro == nil, homeInFront: homeInFront,
                                   nudge: model.passkeyNudge, left: tellingLeft || model.leftFarcasterDue(membership.host))) {
            await askForPasskeyIfDue()
        }
        .fullScreenCover(isPresented: $askingPasskey) {
            MakePasskeyScreen(membership: membership, nudge: askingNudge, day: model.leavingDay(membership.host)) { askingPasskey = false }
        }
        // The first time the app hears this network left Farcaster, for a member who came with it.
        .task(id: LeftPromptKey(approved: approved, intro: intro == nil && dueIntro == nil, homeInFront: homeInFront,
                                left: membership.leftFarcaster)) {
            await tellLeftIfDue()
        }
        .fullScreenCover(isPresented: $tellingLeft) {
            LeftFarcasterScreen(membership: membership, hasPasskey: leftHasPasskey) { tellingLeft = false }
        }
        .onChange(of: feedInFront, initial: true) { _, inFront in model.feedShows(membership.host, inFront) }
        .onDisappear { model.feedShows(membership.host, false) }
        // A post link opens its thread on Home, once this network has let you in.
        .task(id: approved ? model.linkedPost : nil) { await openLinkedPost() }
        // A tapped notification opens its screen here.
        .task(id: NotificationKey(opening: model.notificationOpening(in: membership.host), approved: approved)) { await openNotification() }
        // This view lasts as long as its network shows, so the composer posts to the one it opened on.
        .sheet(isPresented: $composing) {
            NetworkComposer(host: membership.host, story: composingStory)
                .tint(FatlineStyle.action)
                .navigationTransition(.zoom(sourceID: ComposeZoom.id, in: composeZoom))
        }
        .fullScreenCover(item: $watching) { watch in
            StoryViewer(people: watch.people, host: membership.host, current: $watchingFID, hash: watch.hash)
                .navigationTransition(.zoom(sourceID: watchingFID, in: storyZoom))
                // A story is someone's face and words, so either rule leaves it out whole.
                .screenshotHiddenScreen(forNames: true)
        }
        // A reply's line opens the story it answers, where stories show.
        .environment(\.openStory, model.showsStories ? { reply in watchReplied(reply) } : nil)
        // Screens and sheets inside leave out what the network says.
        .environment(\.screenshotRule, screenshotRule)
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.userDidTakeScreenshotNotification)) { _ in
            model.screenshotTaken(screenshotRule)
        }
    }

    /// The tab bar's choice. Tapping the tab you're on sets it again, unchanged, which takes that tab back up.
    private var selection: Binding<FatlineTab> {
        Binding(get: { tab }, set: { picked in
            if picked == tab { backToTop(picked) }
            tab = picked
        })
    }

    /// The tab you're on, tapped again: a post open goes back to the tab's first screen, as on X, and
    /// that screen goes to its top, stories and all.
    private func backToTop(_ tab: FatlineTab) {
        let animation: Animation? = Platform.reduceMotion ? nil : .default
        switch tab {
        case .home:
            guard path.isEmpty else { path = []; return }
            withAnimation(animation) { feedPosition.scrollTo(edge: .top) }
        case .activity:
            guard activityPath.isEmpty else { activityPath = []; return }
            withAnimation(animation) { activityPosition.scrollTo(edge: .top) }
        }
    }

    private var home: some View {
        NavigationStack(path: $path) {
            Group {
                switch membership.status {
                case .approved:
                    feed.screenshotHiddenScreen()
                case .pending:
                    NetworkStatusView(status: .pending, host: membership.host, button: "Check Again") {
                        Platform.haptic(.tap)
                        Task { await model.checkAgain(membership.host) }
                    }
                    // Request sent: the notifications step asks, once, so this request hears "You're in."
                    .asksNotificationsWhileWaiting(on: membership.host)
                case .refused:
                    NetworkStatusView(status: .refused, host: membership.host, removed: membership.removed, button: "Remove from This iPhone") {
                        model.forget(membership.host)
                    }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(FatlineStyle.paper.ignoresSafeArea())
            .foregroundStyle(FatlineStyle.ink)
            // Small and centered, as in Messages. The network is the mark beside it.
            .networkTitle("Home")
            .toolbar { bar { path.append($0) } }
            .networkRoutes { path.append($0) }
        }
        .background { screenshotCard }
        .homeBarGuard()
        .tabBar(showingPost: !path.isEmpty)
    }

    private var activity: some View {
        NavigationStack(path: $activityPath) {
            NetworkActivityView(membership: membership, showing: tab == .activity, position: $activityPosition,
                                open: { post in post.isStory ? watchYours(post) : activityPath.append(.thread(post)) },
                                openJoined: { activityPath.append(.joined($0)) },
                                openWhatsNew: { activityPath.append(.whatsNew(readBefore: $0)) })
                .toolbar { bar { activityPath.append($0) } }
                .networkRoutes { activityPath.append($0) }
        }
        .background { screenshotCard }
        .homeBarGuard()
        .tabBar(showingPost: !activityPath.isEmpty)
    }

    /// What a screenshot shows of a network that leaves its screens out. Behind a tab's stack, the
    /// nearest place under its screens that has no background of its own (ScreenshotHiding).
    @ViewBuilder private var screenshotCard: some View {
        if screenshotRule == .posts { ScreenshotCard(membership: membership) }
    }

    /// Settings, from the network menu, as a sheet with its own navigation.
    private var settings: some View {
        NavigationStack(path: $settingsPath) {
            SettingsSheet {
                NetworkSettingsView(membership: membership) { settingsPath.append($0) }
            }
            .navigationDestination(for: NetworkSettingsRoute.self) { route in
                switch route {
                case .profile: NetworkProfileView()
                case .passkeys: NetworkPasskeysView(membership: membership)
                case .notifications: NetworkNotificationsView(membership: membership)
                case .muted: NetworkMutedView()
                case .labs: LabsView()
                case .debug:
                    DebugView(scope: membership.host, testsNotifications: true, forgetNetworks: { model.forgetEverything() }) { next in
                        switch next {
                        case .checks: settingsPath.append(.checks)
                        case .log: settingsPath.append(.log)
                        case .pushTest: settingsPath.append(.pushTest)
                        }
                    }
                case .checks: ChecksView(.network(host: membership.host, model: model))
                case .pushTest: PushTestView(host: membership.host, model: model)
                case .log: LaunchLogView(place: membership.title, scope: membership.host)
                case .whatsNew(let readBefore): WhatsNewView(readBefore: readBefore, linksMembers: true)
                }
            }
        }
        // Members open their cards here, over Settings. Your own card's Edit Profile goes on to Profile.
        .memberCards { settingsPath.append(.profile) }
        .tint(FatlineStyle.action)
    }

    /// The mark at the top left of both tabs, opening the network menu, and Members across from it,
    /// which `open` pushes on that tab. Option D on the canvas's "Members, easier to find" page: a less
    /// frequent place than the feed, so the bottom stays Home, Activity, and Compose.
    @ToolbarContentBuilder private func bar(open: @escaping (NetworkRoute) -> Void) -> some ToolbarContent {
        FeedBar(name: approved ? membership.title : membership.host, label: menuLabel,
                addNetwork: addNetwork, openSettings: { showingSettings = true }) {
            if approved {
                NetworkMark(name: membership.title, icon: membership.icon, size: FatlineStyle.toolbarMark, dot: model.othersHaveNews)
            } else {
                NetworkWaitingMark(size: FatlineStyle.toolbarMark)
                    .unreadDot(model.othersHaveNews, inset: -3) // layout-ok: the dot sits over the mark's corner, as on a network's mark
            }
        }
        if approved {
            // Labs' Lobby: its own glass circle beside Members (the Lobby refinements canvas, A).
            if model.showsLobby {
                ToolbarItem(placement: .topBarTrailing) {
                    NetworkLobbyButton { open(.lobby) }
                }
                ToolbarSpacer(.fixed, placement: .topBarTrailing)
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button { open(.members) } label: {
                    // person.2 draws wider than most glyphs, and the bar widens its glass to fit; smaller
                    // and in the mark's square, it keeps the button the mark's round size.
                    Image(systemName: "person.2")
                        .imageScale(.small)
                        .frame(width: FatlineStyle.toolbarMark, height: FatlineStyle.toolbarMark)
                }
                .accessibilityLabel("Members")
                .accessibilityIdentifier("network-members")
            }
        }
    }

    /// Compose shows on each tab's first screen, not on a post.
    private var showsCompose: Bool {
        switch tab {
        case .home: path.isEmpty
        case .activity: activityPath.isEmpty
        }
    }

    private var menuLabel: String {
        "\(approved ? membership.label : membership.host). Networks and Settings" + (model.othersHaveNews ? ", news in another network" : "")
    }

    private var feed: some View {
        ScrollView {
            LazyVStack(spacing: 0) {
                let threads = model.threads
                let stories = model.storyRow
                // Always, on a network that takes stories, so your + is there to share one.
                if approved && model.showsStories {
                    NetworkStoriesRow(people: stories, you: model.ownFID, host: membership.host, zoom: storyZoom,
                                      watch: watch, add: addStory)
                }
                CastDivider()
                // One conversation a stack (docs/FEED-THREADING.md). Who joined is in Activity.
                ForEach(threads) { thread in
                    NetworkFeedStack(thread: thread) { lit in path.append(.thread(thread.post, lit: lit)) }
                    if thread.id != threads.last?.id { CastDivider() }
                }
            }
        }
        .scrollPosition($feedPosition)
        // Stays under the title until the problem clears.
        .safeAreaInset(edge: .top, spacing: 0) {
            VStack(spacing: 0) {
                if let problem = model.problem, !model.posts.isEmpty {
                    FeedProblemBanner(message: problem, lastRead: model.feedReadAt, ends: model.problemEnds, checking: model.loading) {
                        Platform.haptic(.tap)
                        Task { await model.refresh() }
                    }
                    FatlineDivider()
                }
                // Until one of this member's passkeys has answered the network, before it leaves Farcaster.
                if approved {
                    PasskeyBannerView(membership: membership, active: homeInFront && !askingPasskey && !tellingLeft)
                }
            }
            .background(FatlineStyle.paper)
        }
        .overlay {
            if model.posts.isEmpty {
                Text(emptyMessage)
                    .font(FatlineStyle.body)
                    .foregroundStyle(FatlineStyle.secondary)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, FatlineStyle.gutter)
                    .allowsHitTesting(false)
            }
        }
        .refreshable { await model.refresh() }
    }

    /// Watches from `fid` on through the row: your own alone, or everyone else from them.
    private func watch(_ fid: UInt64) {
        let row = model.storyRow
        let people = fid == model.ownFID ? row.filter { $0.fid == fid } : row.filter { $0.fid != model.ownFID }
        guard people.contains(where: { $0.fid == fid }) else { return }
        watchingFID = fid
        watching = StoryWatch(people: people, start: fid)
    }

    /// A like on your story, from Activity: the story while it's live.
    private func watchYours(_ story: NetworkPost) {
        guard let yours = model.yourStories, yours.stories.contains(where: { $0.hash.lowercased() == story.hash.lowercased() }) else {
            model.storyEnded("That story has ended.")
            return
        }
        watchingFID = yours.fid
        watching = StoryWatch(people: [yours], start: yours.fid, hash: story.hash)
    }

    /// The story a reply answers, from its line in the feed: that person's stories from it, while it's
    /// live. Once it's gone, the line says so (the Replies to Stories canvas, After 24 hours).
    private func watchReplied(_ reply: NetworkPost.StoryReply) {
        let hash = reply.hash.lowercased()
        guard let person = model.storyRow.first(where: { $0.fid == reply.fid }),
              person.stories.contains(where: { $0.hash.lowercased() == hash }) else {
            model.storyEnded("\(model.handle(for: reply.fid))’s story has ended")
            return
        }
        watchingFID = person.fid
        watching = StoryWatch(people: [person], start: person.fid, hash: reply.hash)
    }

    private func addStory() {
        composingStory = true
        composing = true
    }

    private var emptyMessage: String {
        if model.problem != nil { return "Couldn’t load this network. Pull down to try again." }
        if model.lastRead == nil { return "Loading…" }
        return "No posts yet"
    }
}

extension View {
    /// A network screen's title, small and centered as `fatlineTitle` sets it. The network's
    /// confirmations, such as Reply sent, take its place for a moment, as on X.
    /// `subtitle` goes under it in gray, after a green dot when `live`, as the Lobby says who's here.
    func networkTitle(_ text: String, subtitle: String? = nil, live: Bool = false) -> some View {
        navigationTitle(text)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    NetworkTitle(text: text, subtitle: subtitle, live: live)
                }
                .sharedBackgroundVisibility(.hidden)
            }
    }
}

/// The title, and over it the network's latest confirmation, which the model clears after a couple of
/// seconds. The title fades out as the toast fades in, and back as it goes. The toast fades out in
/// place rather than being taken away, so a screen that changes while it goes can't leave it behind.
private struct NetworkTitle: View {
    let text: String
    var subtitle: String?
    var live = false
    @Environment(NetworkModel.self) private var model
    /// The last toast, which stays to fade out.
    @State private var last: String?

    var body: some View {
        let shown = model.toast
        ZStack {
            VStack(spacing: 0) {
                Text(verbatim: text)
                    .font(.headline)
                    .foregroundStyle(FatlineStyle.ink)
                    .lineLimit(1)
                if let subtitle {
                    HStack(spacing: FatlineStyle.castGap) {
                        if live {
                            Circle()
                                .fill(FatlineStyle.mention)
                                .frame(width: FatlineStyle.unreadDot, height: FatlineStyle.unreadDot)
                        }
                        Text(verbatim: subtitle)
                            .font(FatlineStyle.meta)
                            .foregroundStyle(FatlineStyle.secondary)
                            .lineLimit(1)
                    }
                    .accessibilityElement(children: .combine)
                }
            }
            .opacity(shown == nil ? 1 : 0)
            .animation(shown == nil ? .easeOut(duration: 0.18) : .snappy(duration: 0.28), value: shown == nil)
            .accessibilityAddTraits(.isHeader)
            if let text = shown ?? last {
                NetworkToastView(text: text, symbol: model.toastSymbol ?? "checkmark.circle.fill")
                    .toastPresence(shown != nil, from: .top)
                    .transition(Platform.reduceMotion ? .opacity : .toast(from: .top))
            }
        }
        .animation(.snappy(duration: 0.28), value: shown ?? last)
        .onChange(of: shown, initial: true) { _, new in
            if let new { last = new }
        }
    }
}

/// A network's confirmation, such as Reply sent: a glass capsule as tall as the bar's buttons, with a
/// check, where the title was.
private struct NetworkToastView: View {
    let text: String
    let symbol: String

    var body: some View {
        HStack(spacing: FatlineStyle.itemGap) {
            Image(systemName: symbol)
                .font(FatlineStyle.bigGlyph)
                .foregroundStyle(FatlineStyle.action)
                .accessibilityHidden(true)
            Text(text)
                .font(FatlineStyle.bodyStrong)
                .foregroundStyle(FatlineStyle.ink)
                .lineLimit(1)
        }
        .padding(.horizontal, FatlineStyle.gutter)
        .frame(height: FatlineStyle.buttonHitHeight)
        .glassEffect(.regular, in: .capsule)
        .allowsHitTesting(false)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("network-toast")
    }
}

/// A post with Reply and Like under it, each in a fixed 64-point slot so the heart stays put. Holding
/// it opens the system menu in the Mac's order: Reply, Copy Text, Copy Link, then Mute and Report for
/// someone else's post, or Delete for your own, and neither on feedback's reply, which is no member's.
/// Opened, at the top of its replies, it's laid out as X lays one out, with the full time, bigger Reply
/// and Like, Share, and the same menu from More in the bar.
struct NetworkPostRow: View {
    /// `stack` is a reply in a feed stack, under what it answers: a feed row without "Replying to".
    enum Place { case feed, root, reply, stack }

    let post: NetworkPost
    var place = Place.feed
    /// The reply a notification was about, lit for a moment with the menu's background.
    var lit = false
    /// Opens the post's replies, from the feed, or a reply on its own screen, from a post's.
    var open: (() -> Void)? = nil
    /// What Reply does on a post's screen: opens the card to answer this one. From the feed, Reply opens
    /// the replies.
    var reply: (() -> Void)? = nil
    /// After a like goes through, for a list that holds its own copy of the post.
    var liked: () async -> Void = {}

    @Environment(NetworkModel.self) private var model
    @Environment(\.openMember) private var openMember
    @Environment(\.openStory) private var openStory
    /// The stack's line this row is on, drawn over its background (threadLine).
    @Environment(\.networkThreadLine) private var threadLine
    /// The like as tapped, shown until the network's answer replaces it.
    @State private var pending: (liked: Bool, likes: Int)?
    @State private var confirmingDelete = false
    @State private var confirmingMute = false
    @State private var deleting = false
    @State private var reporting = false
    @State private var reportNote = ""
    @State private var problem: Problem?
    /// Liked by, from an opened post's line.
    @State private var likers: NetworkLikersTarget?

    private struct Problem: Identifiable {
        let id = UUID()
        let title: String
        let message: String
    }

    /// Opens the author's card, from their picture or name. Feedback isn't a member, so it has none.
    private var openAuthor: (() -> Void)? {
        guard let openMember, !post.isFeedback else { return nil }
        let fid = post.fid
        return { openMember(fid) }
    }
    private var isLiked: Bool { pending?.liked ?? post.liked }
    private var likes: Int { pending?.likes ?? post.likes }
    private var handle: String { model.handle(for: post.fid) }
    private var isOwn: Bool { post.fid == model.ownFID }
    private var replyAction: (() -> Void)? { reply ?? open }
    /// In the feed a reply says whose post it answers. Under that post it needn't.
    private var replyingTo: String? {
        guard place == .feed, post.parent != nil, let fid = post.parentFid else { return nil }
        return model.handle(for: fid)
    }

    var body: some View {
        let authorHandle = handle
        let rowTop = place == .root ? FatlineStyle.rowPadding : FatlineStyle.postTop
        VStack(alignment: .leading, spacing: 0) {
            // A reply to a story says whose, above the name, as X's "reposted" does (the Replies to Stories canvas).
            if let storyReply = post.storyReply {
                storyLine(storyReply)
                    .padding(.top, rowTop)
            }
            CastRow(cast: model.cast(for: post, underCards: true), handle: authorHandle,
                    topInset: post.storyReply == nil ? rowTop : FatlineStyle.castGap, bottomInset: 0, highlighted: lit,
                    paintsBackground: false, replyingTo: replyingTo, opened: place == .root, openAuthor: openAuthor)
            ForEach(model.linkCards(for: post)) { card in
                NetworkLinkCard(card: card)
                    .padding(.leading, place == .root ? FatlineStyle.gutter : FatlineStyle.textColumn)
                    .padding(.trailing, FatlineStyle.gutter)
                    .padding(.top, FatlineStyle.castGap)
            }
            if place == .root {
                CastFullTime(date: Date(timeIntervalSince1970: TimeInterval(post.time)))
                    .padding(.horizontal, FatlineStyle.gutter)
                    .padding(.top, FatlineStyle.groupGap)
                openedActions
                if post.likes > 0 && !post.isStory {
                    NetworkLikedByLine(post: post) { likers = NetworkLikersTarget(post: post, count: post.likes) }
                }
            } else {
                actions
            }
        }
        // The stack's line over the background and under the post, so a swiped row of pictures covers it.
        .background {
            ZStack {
                lit ? FatlineStyle.quiet : FatlineStyle.paper
                if let threadLine { NetworkThreadLineView(spec: threadLine) }
            }
        }
        .opacity(deleting ? 0.4 : 1)
        .likersSheet($likers)
        .contentShape(.rect)
        .onTapGesture { open?() }
        .contextMenu { menu }
        .toolbar {
            if place == .root {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu { menu } label: { Label("More", systemImage: "ellipsis") }
                        .accessibilityIdentifier("network-post-more")
                }
            }
        }
        .accessibilityActions {
            if let open { Button("Open Replies", action: open) }
            if let replyAction, reply != nil { Button("Reply", action: replyAction) }
            if !post.text.isEmpty { Button("Copy Text", action: copyText) }
            if let openAuthor { Button("Show \(authorHandle)’s Profile", action: openAuthor) }
            if isOwn {
                Button("Delete…") { confirmingDelete = true }
            } else if !post.isFeedback {
                Button("Mute \(authorHandle)…") { confirmingMute = true }
                Button("Report…", action: startReport)
            }
        }
        .muteConfirmation(authorHandle, isPresented: $confirmingMute, mute: mute)
        .confirmationDialog("Delete this post?", isPresented: $confirmingDelete, titleVisibility: .visible) {
            Button("Delete", role: .destructive, action: delete)
        } message: {
            Text(post.replies > 0 ? "Its replies stay, under “This post was deleted.”" : "It’s removed for everyone in this network.")
        }
        .alert("Report this post?", isPresented: $reporting) {
            TextField("Note", text: $reportNote, prompt: Text("Optional note"))
            Button("Cancel", role: .cancel) {}
            Button("Report", action: report)
        } message: {
            Text("The admin of \(model.selected?.title ?? "this network") will see it.")
        }
        .alert(problem?.title ?? "", isPresented: Binding(get: { problem != nil }, set: { if !$0 { problem = nil } }), presenting: problem) { _ in
            Button("OK", role: .cancel) {}
        } message: { problem in
            Text(problem.message)
        }
    }

    /// "Replied to devon’s story": a glyph in the avatar's column and the words on the text column, in
    /// gray. It opens the story while it's live, and says when it's ended.
    @ViewBuilder private func storyLine(_ reply: NetworkPost.StoryReply) -> some View {
        let who = model.handle(for: reply.fid)
        let line = HStack(spacing: FatlineStyle.avatarGap) {
            Image(systemName: "arrowshape.turn.up.left")
                .font(FatlineStyle.meta)
                .frame(width: FatlineStyle.avatarSize)
            // It goes when the story does, so the line says when (the November 30 canvas, A).
            TimelineView(.periodic(from: .now, by: 60)) { context in
                let left = NetworkStories.goneIn(ends: post.ends, now: Int64(context.date.timeIntervalSince1970))
                Text("Replied to \(Text(verbatim: who).font(FatlineStyle.metaStrong))’s story\(left.map { " · " + $0 } ?? "")")
                    .font(FatlineStyle.meta)
                    .lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .foregroundStyle(FatlineStyle.secondary)
        .padding(.horizontal, FatlineStyle.gutter)
        if let openStory {
            Button { openStory(reply) } label: { line.contentShape(.rect) }
                .buttonStyle(.plain)
                .accessibilityLabel("Replied to \(who)’s story. Opens it")
                .accessibilityIdentifier("network-story-line")
        } else {
            line
                .accessibilityElement(children: .combine)
        }
    }

    @ViewBuilder private var menu: some View {
        if let replyAction {
            Button("Reply", systemImage: "arrowshape.turn.up.left", action: replyAction)
        }
        if !post.text.isEmpty {
            Button("Copy Text", systemImage: "doc.on.doc", action: copyText)
        }
        if let link = model.link(for: post) {
            Button("Copy Link", systemImage: "link") {
                UIPasteboard.general.string = link.absoluteString
                Platform.haptic(.tap)
            }
        }
        // Feedback's reply is the network's own, from no member, so there's no one to mute or report.
        if !post.isFeedback {
            Divider()
            if isOwn {
                if !deleting {
                    // Red, as its word is: the app's tint would otherwise color the glyph.
                    Button("Delete…", systemImage: "trash", role: .destructive) { confirmingDelete = true }
                        .tint(FatlineStyle.danger)
                }
            } else {
                Button("Mute \(handle)…", systemImage: "speaker.slash") { confirmingMute = true }
                Button("Report…", systemImage: "exclamationmark.bubble", action: startReport)
            }
        }
    }

    private func copyText() {
        UIPasteboard.general.string = post.text
        Platform.haptic(.tap)
    }

    /// Runs `work`, and says `title` with the reason if it fails.
    private func attempt(_ title: String, _ work: () async throws -> Void) async {
        do {
            try await work()
        } catch {
            Platform.haptic(.problem)
            problem = Problem(title: title, message: error.localizedDescription)
        }
    }

    private func delete() {
        deleting = true
        Task {
            await attempt("Couldn’t delete the post") { try await model.delete(post) }
            deleting = false
        }
    }

    private func mute() {
        Task { await attempt("Couldn’t mute \(handle)") { try await model.setMuted(post.fid, true) } }
    }

    private func startReport() {
        reportNote = ""
        reporting = true
    }

    private func report() {
        let note = String(reportNote.trimmingCharacters(in: .whitespacesAndNewlines).prefix(NetworkMessages.maxCharacters))
        Task { await attempt("Couldn’t report the post") { try await model.report(post, note: note) } }
    }

    private var actions: some View {
        HStack(spacing: 0) {
            // Replies can answer replies, so every row has Reply, and its count is its own replies.
            slot(symbol: "bubble.left", count: post.replies, color: FatlineStyle.secondary) { (reply ?? open)?() }
                .accessibilityLabel("Reply")
                .accessibilityValue(post.replies == 1 ? "1 reply" : "\(post.replies) replies")
            slot(symbol: isLiked ? "heart.fill" : "heart", count: likes,
                 color: isLiked ? FatlineStyle.action : FatlineStyle.secondary, action: like)
                .accessibilityLabel(isLiked ? "Unlike" : "Like")
                .accessibilityValue(likes == 1 ? "1 like" : "\(likes) likes")
        }
        .font(FatlineStyle.meta)
        .foregroundStyle(FatlineStyle.secondary)
        // Each slot insets its icon by 12, so the icons start on the text column. Nothing above, so the
        // icons sit right under the text, as X's do (Feed Density B).
        .padding(.leading, FatlineStyle.textColumn - FatlineStyle.groupGap)
        .padding(.bottom, FatlineStyle.castGap)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// An opened post's: Reply and Like from the gutter, in 64-point slots, with 20-point glyphs and
    /// body-size counts, and Share on the trailing gutter. One 44-point row.
    private var openedActions: some View {
        HStack(spacing: 0) {
            openedSlot(symbol: "bubble.left", count: post.replies, color: FatlineStyle.secondary) { replyAction?() }
                .accessibilityLabel("Reply")
                .accessibilityValue(post.replies == 1 ? "1 reply" : "\(post.replies) replies")
            openedSlot(symbol: isLiked ? "heart.fill" : "heart", count: likes,
                       color: isLiked ? FatlineStyle.action : FatlineStyle.secondary, action: like)
                .accessibilityLabel(isLiked ? "Unlike" : "Like")
                .accessibilityValue(likes == 1 ? "1 like" : "\(likes) likes")
            Spacer(minLength: 0)
            if let link = model.link(for: post) {
                ShareLink(item: link) {
                    Image(systemName: "square.and.arrow.up")
                        .font(FatlineStyle.bigGlyph)
                        .frame(minWidth: FatlineStyle.buttonHitHeight, minHeight: FatlineStyle.buttonHitHeight, alignment: .trailing)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Share")
                .accessibilityIdentifier("network-post-share")
            }
        }
        .font(FatlineStyle.body)
        .foregroundStyle(FatlineStyle.secondary)
        .padding(.horizontal, FatlineStyle.gutter)
    }

    private func openedSlot(symbol: String, count: Int, color: Color, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: FatlineStyle.actionIconGap) {
                Image(systemName: symbol)
                    .font(FatlineStyle.bigGlyph)
                    .foregroundStyle(color)
                if count > 0 { Text("\(count)").monospacedDigit() }
            }
            .frame(minWidth: FatlineStyle.actionSlotWidth, minHeight: FatlineStyle.buttonHitHeight, alignment: .leading)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }

    /// A 44-point target that takes 36 points of a feed row, right under the text, so the icons center 18
    /// under the text's last line and 22 over the rule, as X's do (Feed Density B). Under an opened post,
    /// replies are a little denser: it takes 32. Counts are hidden at zero. The slot grows past 64 by 44 only for the largest text sizes,
    /// where its icon and count don't fit.
    private func slot(symbol: String, count: Int, color: Color, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: FatlineStyle.actionIconGap) {
                Image(systemName: symbol)
                    .font(FatlineStyle.post)
                    .foregroundStyle(color)
                if count > 0 { Text("\(count)").monospacedDigit() }
            }
            .padding(.leading, FatlineStyle.groupGap)
            .frame(minWidth: FatlineStyle.actionSlotWidth, minHeight: FatlineStyle.buttonHitHeight, alignment: .leading)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .padding(.vertical, place == .reply ? -(FatlineStyle.buttonHitHeight - FatlineStyle.compactButtonHeight) / 2 : -FatlineStyle.castGap)
    }

    private func like() {
        Platform.haptic(.pick)
        let now = !isLiked
        pending = (now, max(0, likes + (now ? 1 : -1)))
        Task {
            await model.toggleLike(post)
            await liked()
            pending = nil
        }
    }
}

/// A post's screen, pushed from the feed or another post's screen, with a glass bar at the bottom to
/// reply, as on X. It opens the conversation's post, or a reply with what it answers above it. Under the
/// open post, each reply to it is a stack, as in the feed: that reply, then its newest reply, after that
/// one's parent, with "Show more" opening the reply when others are behind them
/// (docs/FEED-THREADING.md, "The post's screen"). Reply on any reply answers that one. A post deleted
/// since it was opened shows a placeholder, and its replies stay under it with no bar. So does a post that
/// doesn't check out (NetworkSignatures), as "Post hidden".
struct NetworkThreadView: View {
    let post: NetworkPost
    /// A reply the feed or a notification was about: shown in its stack, and lit when it first shows,
    /// then fading to paper.
    var lit: String? = nil
    /// Opens `post` itself, a reply, rather than its conversation's post.
    var opensReply = false
    /// Goes on to another post's screen, in the same navigation.
    var open: (NetworkRoute) -> Void = { _ in }

    @Environment(NetworkModel.self) private var model
    @Environment(\.scenePhase) private var scenePhase
    /// The reply lit now, and whether it has been, so a later read doesn't light it again.
    @State private var litShown: String?
    @State private var litDone = false
    @State private var root: NetworkPost?
    @State private var replies: [NetworkPost] = []
    @State private var loaded = false
    @State private var failure: String?
    @State private var reply = ""
    @State private var images: [NetworkImage] = []
    @State private var choosingPhotos = false
    @State private var pickedPhotos: [PhotosPickerItem] = []
    /// The clipboard holds a picture, so Photo offers Paste Picture. Asking doesn't read it.
    @State private var canPaste = false
    @State private var sending = false
    @State private var sendFailure: String?
    /// The reply just sent, in its stack from the moment Reply is tapped until the network's copy
    /// replaces it, and the last one sent here, which keeps its place in its stack after that.
    @State private var sent: NetworkPost?
    @State private var lastSent: String?
    /// The reply the card answers, lit while you write, when it isn't the open post.
    @State private var target: NetworkPost?
    /// The lit reply has been made the card's target, or passed over, once: a later read leaves the
    /// card answering whatever you picked since.
    @State private var aimed = false
    /// The network this thread is on, which a reply goes to whatever is showing later.
    @State private var host: String?
    @FocusState private var replyFocused: Bool
    /// The bottom took room while the thread was at its end, so it's going back there.
    @State private var keepingEnd = false
    /// Every reply between the conversation's post and the open reply, once "Show more" above it is tapped.
    @State private var wholeChain = false
    @State private var position = ScrollPosition()
    @State private var conversationCache = ConversationCache()

    private struct ConversationKey: Equatable {
        let root: NetworkPost
        let replies: [NetworkPost]
        let sent: NetworkPost?
        let focus: String
        let lit: String?
        let wholeChain: Bool
    }

    @MainActor
    private final class ConversationCache {
        var key: ConversationKey?
        var value: (conversation: NetworkConversation, items: [Item])?

        func resolve(root: NetworkPost?, replies: [NetworkPost], sent: NetworkPost?, focus: String,
                     lit: String?, wholeChain: Bool) -> (conversation: NetworkConversation, items: [Item])? {
            guard let root else {
                key = nil
                value = nil
                return nil
            }
            let currentKey = ConversationKey(root: root, replies: replies, sent: sent, focus: focus, lit: lit, wholeChain: wholeChain)
            if key == currentKey, let value { return value }
            let listed: [NetworkPost]
            if let sent, !replies.contains(where: { $0.hash == sent.hash }) {
                listed = replies + [sent]
            } else {
                listed = replies
            }
            let built = NetworkConversation(root: root, replies: listed, focus: focus, lit: lit, wholeChain: wholeChain)
            let resolved = (built, NetworkThreadView.items(built))
            key = currentKey
            value = resolved
            return resolved
        }
    }

    /// A reply opened from Activity, or a notification's, opens its conversation with it lit.
    private var litReply: String? { lit ?? (opensReply || post.parent == nil ? nil : post.hash) }
    private var listed: [NetworkPost] {
        guard let sent, !replies.contains(where: { $0.hash == sent.hash }) else { return replies }
        return replies + [sent]
    }
    private var resolvedConversation: (conversation: NetworkConversation, items: [Item])? {
        guard let root else {
            _ = conversationCache.resolve(root: nil, replies: [], sent: nil, focus: "", lit: nil, wholeChain: wholeChain)
            return nil
        }
        return conversationCache.resolve(root: root, replies: replies, sent: sent,
                                         focus: opensReply ? post.hash : root.hash,
                                         lit: lastSent ?? litReply, wholeChain: wholeChain)
    }
    private var conversation: NetworkConversation? { resolvedConversation?.conversation }
    /// The open post. Until the conversation is read, the post opened, when that's what shows.
    private var shown: NetworkPost? {
        conversation?.focus ?? (post.parent == nil || opensReply ? post : nil)
    }

    private var canSend: Bool {
        !sending && host != nil
            && (!reply.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !images.isEmpty)
            && NetworkMessages.characterCount(reply) <= NetworkMessages.maxCharacters
    }
    /// How many pictures the thread's network says a post can have. Nil until it says, or if it never will.
    private var networkPictures: Int? { host != nil && host == model.selectedHost ? model.maxPictures : nil }
    private var roomForPhotos: Int {
        max(NetworkMessages.pictureLimit(network: networkPictures, link: false) - images.count, 0)
    }
    /// The bar opens into the card while you write, and stays open while it holds a draft or a send error.
    private var writing: Bool {
        replyFocused || choosingPhotos || !reply.isEmpty || !images.isEmpty || sendFailure != nil
    }

    var body: some View {
        let resolved = resolvedConversation
        let currentConversation = resolved?.conversation
        let currentShown = currentConversation?.focus ?? (post.parent == nil || opensReply ? post : nil)
        VStack(spacing: 0) {
            ScrollView {
                VStack(spacing: 0) {
                    // Outside the lazy stack, so they stay loaded, and More stays in the bar, however far down.
                    if let currentConversation {
                        ForEach(currentConversation.ancestors) { conversationRow($0) }
                    }
                    if let currentShown {
                        Group {
                            if currentShown.hidden {
                                NetworkHiddenRow(post: currentShown, top: FatlineStyle.rowPadding)
                            } else if currentShown.deleted {
                                NetworkDeletedRow()
                            } else {
                                NetworkPostRow(post: currentShown, place: .root, reply: { answer(nil) }, liked: { await load() })
                            }
                        }
                        // The line from what it answers comes down into its avatar, on the row's padding.
                        .threadLine(above: !(currentConversation?.ancestors.isEmpty ?? true), below: false, avatarTop: FatlineStyle.rowPadding)
                        .id(currentShown.id)
                        FatlineDivider()
                    }
                    LazyVStack(spacing: 0) {
                        if let failure {
                            FeedMessage(text: failure, color: FatlineStyle.danger)
                        }
                        if let items = resolved?.items {
                            ForEach(items) { item in
                                switch item {
                                case .row(let row): conversationRow(row)
                                case .rule: CastDivider()
                                }
                            }
                        }
                    }
                }
            }
            // Not a ScrollViewReader: its scrollTo came to nothing once the post sat outside the lazy stack.
            .scrollPosition($position)
            // The keyboard, the card, a send error, or a longer reply takes room from the bottom. A reply
            // being answered stays just above the card. Otherwise, if the thread was at its end, it goes
            // back there, so the last reply isn't left under the bar; scrolled up to read, it stays where
            // it was. The keyboard shrinks the view a moment before it adds its inset, so this keeps going
            // to the end until the thread is there again.
            .onScrollGeometryChange(for: ThreadViewport.self, of: ThreadViewport.init) { old, new in
                if let target, new.height < old.height {
                    keepingEnd = false
                    position.scrollTo(id: target.id, anchor: .bottom)
                    return
                }
                // Replies loading change the content, not the room, so they don't count.
                if new.contentHeight != old.contentHeight {
                    keepingEnd = false
                } else if new.height < old.height, old.atEnd {
                    keepingEnd = true
                }
                if new.height > old.height || new.atEnd { keepingEnd = false }
                guard keepingEnd else { return }
                withAnimation(Platform.reduceMotion ? nil : .default) { position.scrollTo(edge: .bottom) }
            }
            .scrollDismissesKeyboard(.interactively)
            .refreshable { await load() }
            // A reply you send scrolls into view, under what it answers. The thread opens at its post, as
            // on X, and others' replies coming in don't move it.
            .onChange(of: sent?.hash) { _, hash in
                guard let hash else { return }
                withAnimation(Platform.reduceMotion ? nil : .default) { position.scrollTo(id: hash, anchor: .bottom) }
            }
            // The lit reply comes into view when it's further down, scrolling only as far as that takes.
            // Centered, a reply near either end of the thread asked for a place past its top or end, and
            // the scroll view went there: a gap above the post until the thread was dragged.
            .onChange(of: litShown) { _, lit in
                guard let lit else { return }
                position.scrollTo(id: lit)
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if let currentShown, !currentShown.deleted, !currentShown.hidden { replyBar }
        }
        .foregroundStyle(FatlineStyle.ink)
        .background(FatlineStyle.paper.ignoresSafeArea())
        .networkTitle(model.selected?.title ?? "")
        .photosPicker(isPresented: $choosingPhotos, selection: $pickedPhotos, maxSelectionCount: max(roomForPhotos, 1),
                      selectionBehavior: .ordered, matching: .images, preferredItemEncoding: .current)
        .onChange(of: pickedPhotos) { _, items in
            guard !items.isEmpty else { return }
            pickedPhotos = []
            Task {
                // Each shows as it's ready, so ten don't all wait for the last.
                for item in items {
                    if let picture = await NetworkComposer.image(from: item), roomForPhotos > 0 { images.append(picture) }
                }
            }
        }
        .task(id: writing) {
            guard writing else { return }
            await Task.yield()
            canPaste = UIPasteboard.general.hasImages
        }
        .onReceive(NotificationCenter.default.publisher(for: UIPasteboard.changedNotification)) { _ in
            if writing { canPaste = UIPasteboard.general.hasImages }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active, writing { canPaste = UIPasteboard.general.hasImages }
        }
        // Back to the text once the library closes, picked or not, as on X.
        .onChange(of: choosingPhotos) { _, choosing in
            if !choosing { replyFocused = true }
        }
        // Closing the card with nothing in it goes back to answering the open post.
        .onChange(of: writing) { _, writing in
            if !writing { target = nil }
        }
        .task {
            if host == nil { host = model.selectedHost }
            let first = !loaded
            await load()
            // A reply opens at itself, as on X, with what it answers a scroll up.
            if first, opensReply, conversation?.ancestors.isEmpty == false {
                position.scrollTo(id: post.id, anchor: .top)
            }
            await light()
        }
        // Its conversation's notifications don't show while it's open.
        .onAppear { if let host = host ?? model.selectedHost { model.threadOnScreen = (host, post.conversation) } }
        .onDisappear {
            if model.threadOnScreen?.hash == post.conversation { model.threadOnScreen = nil }
        }
        // The feed reads each minute, and its posts changing means this thread may have too.
        .onChange(of: model.posts) {
            guard !sending else { return }
            Task { await load() }
        }
    }

    /// The stacks under the open post as one list, a rule between stacks, so each row can be scrolled to.
    private enum Item: Identifiable {
        case row(NetworkConversation.Row)
        case rule(String)

        var id: String {
            switch self {
            case .row(let row): row.id
            case .rule(let after): "rule " + after
            }
        }
    }

    private static func items(_ conversation: NetworkConversation) -> [Item] {
        conversation.stacks.enumerated().flatMap { index, stack in
            stack.map(Item.row) + (index < conversation.stacks.count - 1 ? [.rule(stack[0].id)] : [])
        }
    }

    /// A post or reply above or under the open one, on the line, or "Show more".
    @ViewBuilder private func conversationRow(_ row: NetworkConversation.Row) -> some View {
        switch row {
        case .post(let item, let above, let below):
            Group {
                if item.hidden {
                    Button { go(to: item) } label: { NetworkHiddenRow(post: item) }
                        .buttonStyle(.plain)
                } else if item.deleted {
                    Button { go(to: item) } label: { NetworkStackDeletedRow() }
                        .buttonStyle(.plain)
                } else {
                    NetworkPostRow(post: item, place: .reply, lit: item.hash == litShown || (writing && item.hash == target?.hash),
                                   open: { go(to: item) }, reply: { answer(item) }, liked: { await load() })
                        // Not liked, answered or deleted until the network has it.
                        .allowsHitTesting(item.hash != sent?.hash)
                }
            }
            .threadLine(above: above, below: below)
            .id(row.id)
        case .more(let reply):
            NetworkShowMoreRow { go(to: reply) }
                .id(row.id)
        case .earlier:
            NetworkShowMoreRow { withAnimation(Platform.reduceMotion ? nil : .snappy) { wholeChain = true } }
                .id(row.id)
        }
    }

    /// Opens a reply on its own screen, or the conversation's post on its.
    private func go(to item: NetworkPost) {
        open(item.hash == root?.hash ? .thread(item) : .reply(item))
    }

    /// Opens the card to answer `item`, lit and kept just above the card, or the open post for nil.
    private func answer(_ item: NetworkPost?) {
        target = item
        replyFocused = true
        if let item { withAnimation(Platform.reduceMotion ? nil : .default) { position.scrollTo(id: item.id, anchor: .bottom) } }
    }

    /// The glass capsule, or the card while writing, riding the keyboard. It stops growing where Reply
    /// would crowd out the text, as the composer's header does.
    private var replyBar: some View {
        let open = shown.map { model.handle(for: $0.fid) } ?? ""
        return NetworkReplyBar(text: $reply, images: $images, focused: $replyFocused, open: writing,
                               replyingTo: target.map { model.handle(for: $0.fid) } ?? open, canSend: canSend,
                               canAddPhoto: roomForPhotos > 0 && !sending, photoLimit: NetworkMessages.pictureLimitText(network: networkPictures),
                               canPaste: canPaste, failure: sendFailure,
                               answerOpenPost: target == nil ? nil : (open, { target = nil }),
                               host: host, suggest: mentionSuggestions,
                               addPhoto: { choosingPhotos = true },
                               pastePicture: { Task { attachPasted(await PastedPictures.fromClipboard()) } },
                               attachPasted: attachPasted, send: send)
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    }

    /// Pasted pictures go in while there's room, as picked ones do, and the keyboard stays up.
    private func attachPasted(_ pictures: [NetworkImage]) {
        guard !pictures.isEmpty else {
            sendFailure = "Couldn’t paste the picture."
            return
        }
        let room = roomForPhotos
        images.append(contentsOf: pictures.prefix(room))
        sendFailure = pictures.count > room ? NetworkMessages.pictureLimitText(network: networkPictures) : nil
        replyFocused = true
    }

    /// The members an @name in the reply could be: whom it answers first, then the others in this
    /// conversation, then people you've talked with.
    private func mentionSuggestions(matching name: String, startsPost: Bool) -> [NetworkMember] {
        guard let host else { return [] }
        let posts = (root.map { [$0] } ?? []) + listed
        return model.mentionSuggestions(matching: name, for: host, conversation: posts, answering: (target ?? shown)?.fid,
                                        startsPost: startsPost)
    }

    /// The card empties and closes with the keyboard, as on X, and the reply shows under what it answers
    /// at once. Reply sent shows at the top once the network has it. If it doesn't go, it comes off the
    /// list and its text, pictures, and what it answered go back in the card.
    private func send() {
        guard canSend, let host, let shown else { return }
        let text = reply
        let pictures = images
        let answered = target
        let parent = answered ?? shown
        Platform.haptic(.done)
        sending = true
        sendFailure = nil
        reply = ""
        images = []
        replyFocused = false
        Task {
            do {
                try await model.post(to: host, text: text, images: pictures, parent: parent) {
                    sent = $0
                    lastSent = $0.hash
                }
                // Set here, not by the model, which the Mac shares: its thread is answer enough there.
                model.toast = "Reply sent"
                sending = false
                await load()
            } catch {
                Platform.haptic(.problem)
                sent = nil
                sending = false
                sendFailure = error.localizedDescription
                if reply.isEmpty { reply = text }
                if images.isEmpty { images = pictures }
                if target == nil { target = answered }
            }
        }
    }

    /// The reply you came for (from Activity, a notification, or tapped in a feed stack) is what Reply
    /// answers, as if you'd tapped Reply on it; × goes back to the open post. Not your own, which you'd
    /// more likely add to under the open post. Members' feedback, November 30, 2026: a reply meant for the lit
    /// reply went under the post instead.
    private func aimAtLit() {
        guard !aimed else { return }
        aimed = true
        guard target == nil, reply.isEmpty, images.isEmpty, let lit = litReply,
              let item = replies.first(where: { $0.hash == lit }),
              item.fid != model.ownFID, !item.deleted, !item.hidden else { return }
        target = item
    }

    /// The reply the feed or a notification was about: lit with the menu's background, then back to paper.
    private func light() async {
        guard let lit = litReply, !litDone, replies.contains(where: { $0.hash == lit }) else { return }
        litDone = true
        litShown = lit
        try? await Task.sleep(for: .seconds(1.5))
        withAnimation(.easeOut(duration: 1)) { litShown = nil }
    }

    private func load() async {
        do {
            let thread = try await model.thread(post.conversation)
            root = thread.post
            replies = thread.replies
            if replies.contains(where: { $0.hash == sent?.hash }) { sent = nil }
            failure = nil
            aimAtLit()
        } catch is CancellationError {
            return
        } catch {
            failure = error.localizedDescription
        }
        loaded = true
    }
}

/// How much of a thread shows above the reply bar and keyboard, and whether that reaches its end.
private struct ThreadViewport: Equatable {
    let height: CGFloat
    let atEnd: Bool
    /// The room the reply bar and keyboard take, so a change to it alone is seen too.
    let inset: CGFloat
    let contentHeight: CGFloat

    init(_ geometry: ScrollGeometry) {
        // The container's size leaves out the insets (the title bar, the reply bar, the keyboard), and the
        // offset counts from under the title bar.
        height = geometry.containerSize.height
        inset = geometry.contentInsets.bottom
        contentHeight = geometry.contentSize.height
        let shownTo = geometry.contentOffset.y + geometry.contentInsets.top + geometry.containerSize.height
        // Within a small gap of the end counts, for rounding as the bar and keyboard move.
        atEnd = shownTo >= geometry.contentSize.height - FatlineStyle.itemGap
    }
}

/// Replying, as on X, in glass. At rest it's a "Post your reply" capsule floating over the thread's end,
/// with the paper fading in behind it. Writing, it opens into a card above the keyboard: whom it
/// answers, the text, its pictures, then Photo on the card's keyline and Reply in its corner. Typing @
/// suggests members in a second glass card just above it, as the composer does over its bar.
private struct NetworkReplyBar: View {
    @Binding var text: String
    @Binding var images: [NetworkImage]
    var focused: FocusState<Bool>.Binding
    let open: Bool
    let replyingTo: String
    let canSend: Bool
    let canAddPhoto: Bool
    /// What Photo says when the reply can take no more.
    let photoLimit: String
    /// The clipboard holds a picture, so Photo is a menu with Paste Picture.
    let canPaste: Bool
    let failure: String?
    /// While the card answers a reply: whom the open post is by, and going back to answering it.
    let answerOpenPost: (name: String, action: () -> Void)?
    /// The network the reply goes to, whose members' pictures the suggestions show.
    let host: String?
    /// The members an @name could be, given what's typed after the @.
    /// The members an @name could be; true when it starts the reply, where @feedback is offered.
    let suggest: (String, Bool) -> [NetworkMember]
    let addPhoto: () -> Void
    let pastePicture: () -> Void
    /// Pictures the text's own Paste hands over.
    let attachPasted: ([NetworkImage]) -> Void
    let send: () -> Void

    /// The caret, for the @name being typed.
    @State private var selection: TextSelection?

    private var count: Int { NetworkMessages.characterCount(text) }
    /// A capsule at rest, and the card's corners open.
    private var shape: RoundedRectangle {
        RoundedRectangle(cornerRadius: open ? FatlineStyle.glassCardRadius : FatlineStyle.regularButtonHeight / 2, style: .continuous)
    }
    /// The @name just before the caret, while the text has focus.
    private var mention: (range: Range<String.Index>, name: String)? {
        guard focused.wrappedValue, case .selection(let range)? = selection?.indices, range.isEmpty,
              range.upperBound <= text.endIndex else { return nil }
        return MentionSuggestions.query(in: text, caret: range.upperBound)
    }

    var body: some View {
        VStack(spacing: FatlineStyle.itemGap) {
            if let host, let mention {
                let members = suggest(mention.name, MentionSuggestions.startsPost(text, before: mention.range))
                if !members.isEmpty { suggestions(members, host: host) }
            }
            card
        }
        .padding(.horizontal, FatlineStyle.gutter)
        .padding(.bottom, FatlineStyle.itemGap)
        .background { fade }
        .animation(Platform.reduceMotion ? nil : .snappy(duration: 0.28), value: open)
    }

    /// The members as rows in their own glass card, with the reply card's corners, each picture on the
    /// reply's text keyline, 12 in. 4 above the first row and under the last makes it 12 there too.
    private func suggestions(_ members: [NetworkMember], host: String) -> some View {
        MentionList(members: members, host: host, inCard: true, pick: complete)
            .padding(.vertical, FatlineStyle.castGap)
            .glassEffect(.regular, in: RoundedRectangle(cornerRadius: FatlineStyle.glassCardRadius, style: .continuous))
    }

    /// Puts in the member's whole @username and a space, with the caret after it.
    private func complete(_ member: NetworkMember) {
        guard let mention else { return }
        Platform.haptic(.pick)
        let done = MentionSuggestions.complete(text, range: mention.range, with: member.username)
        text = done.text
        selection = TextSelection(insertionPoint: done.caret)
    }

    /// The capsule, or the card while writing.
    private var card: some View {
        VStack(alignment: .leading, spacing: FatlineStyle.itemGap) {
            if open {
                HStack(spacing: FatlineStyle.itemGap) {
                    Text("Replying to \(Text(verbatim: replyingTo).font(FatlineStyle.metaStrong))")
                        .font(FatlineStyle.meta)
                        .foregroundStyle(FatlineStyle.secondary)
                        .lineLimit(1)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if let answerOpenPost {
                        // A 32-point target on the card's keyline, reaching past the line, which keeps its height.
                        Button(action: answerOpenPost.action) {
                            Image(systemName: "xmark")
                                .font(FatlineStyle.metaStrong)
                                .foregroundStyle(FatlineStyle.secondary)
                                .frame(width: FatlineStyle.compactButtonHeight, height: FatlineStyle.compactButtonHeight, alignment: .trailing)
                                .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .frame(height: 0)
                        .accessibilityLabel("Reply to \(answerOpenPost.name) instead")
                        .accessibilityIdentifier("network-reply-target-clear")
                    }
                }
                if let failure {
                    Text(failure)
                        .font(FatlineStyle.meta)
                        .foregroundStyle(FatlineStyle.danger)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            TextField("Reply", text: $text, selection: $selection,
                      prompt: Text("Post your reply").foregroundStyle(FatlineStyle.secondary), axis: .vertical)
                .font(FatlineStyle.body)
                .lineSpacing(FatlineStyle.bodyLineSpacing)
                .lineLimit(1...5)
                .focused(focused)
                .pastesPictures(focused: focused.wrappedValue, canPaste: canPaste, attachPasted)
                .accessibilityIdentifier("network-reply-text")
            if !images.isEmpty { pictures }
            // 12 under the text, like the card's padding.
            if open { tools.padding(.top, FatlineStyle.castGap) }
        }
        // 12 all round the card. The capsule is 44 tall, with its text on the gutter's 16.
        .padding(.horizontal, open ? FatlineStyle.groupGap : FatlineStyle.gutter)
        .padding(.vertical, FatlineStyle.groupGap)
        .frame(maxWidth: .infinity, minHeight: FatlineStyle.regularButtonHeight, alignment: .leading)
        .contentShape(shape)
        // A tap anywhere on the glass goes to the text.
        .onTapGesture { focused.wrappedValue = true }
        .glassEffect(.regular, in: shape)
    }

    /// Each picture as a small square with its × on the corner, in a row that swipes sideways once
    /// they pass the card's width, out to the card's edges.
    private var pictures: some View {
        ScrollView(.horizontal) {
            HStack(spacing: FatlineStyle.itemGap) {
                ForEach(images) { image in
                    Image(decorative: image.thumbnail, scale: 1)
                        .resizable()
                        .interpolation(.high)
                        .scaledToFill()
                        .frame(width: FatlineStyle.replyAttachmentSide, height: FatlineStyle.replyAttachmentSide)
                        .clipShape(.rect(cornerRadius: FatlineStyle.cardRadius, style: .continuous))
                        .accessibilityElement()
                        .accessibilityLabel("Picture")
                        .overlay(alignment: .topTrailing) {
                            // The circle sits 4 in from the corner.
                            RemoveAttachmentButton(label: "Remove picture", target: FatlineStyle.removeButtonSize + 2 * FatlineStyle.castGap) {
                                images.removeAll { $0.id == image.id }
                            }
                        }
                }
            }
        }
        .scrollIndicators(.hidden)
        // The card's 12 on each side, which the row swipes into.
        .contentMargins(.horizontal, FatlineStyle.groupGap, for: .scrollContent)
        .frame(height: FatlineStyle.replyAttachmentSide)
        .padding(.horizontal, -FatlineStyle.groupGap)
    }

    /// Photo on the card's keyline, and Reply in its corner, with the count before it from 250.
    private var tools: some View {
        HStack(spacing: FatlineStyle.itemGap) {
            photo
                .buttonStyle(.plain)
                .disabled(!canAddPhoto)
                .accessibilityLabel(canAddPhoto ? "Add Photo" : "Add Photo. \(photoLimit)")
                .accessibilityIdentifier("network-reply-photo")
            Spacer(minLength: FatlineStyle.itemGap)
            if count >= NetworkMessages.maxCharacters - 30 {
                Text("\(count) / \(NetworkMessages.maxCharacters)")
                    .font(FatlineStyle.meta)
                    .monospacedDigit()
                    .foregroundStyle(count > NetworkMessages.maxCharacters ? FatlineStyle.danger : FatlineStyle.secondary)
                    .accessibilityLabel("\(count) of \(NetworkMessages.maxCharacters) characters")
            }
            // It stays Reply: the reply shows in the thread as it goes.
            Button("Reply", action: send)
                .buttonStyle(FatlinePrimaryButton(compact: true, minWidth: FatlineStyle.postPillWidth))
                .disabled(!canSend)
                .accessibilityIdentifier("network-reply-post")
        }
        // The pill's 44-point target reaches past the row, which keeps the pill's own 32.
        .frame(height: FatlineStyle.compactButtonHeight)
    }

    /// The library in one tap, or, while the clipboard holds a picture, the composer's menu: Photo
    /// Library, then Paste Picture.
    @ViewBuilder private var photo: some View {
        if canPaste {
            Menu {
                Button("Photo Library", systemImage: "photo.on.rectangle", action: addPhoto)
                Button("Paste Picture", systemImage: "doc.on.clipboard", action: pastePicture)
            } label: {
                photoGlyph
            }
            .menuStyle(.button)
            .menuOrder(.fixed)
        } else {
            Button(action: addPhoto) { photoGlyph }
        }
    }

    private var photoGlyph: some View {
        Image(systemName: "photo")
            .font(FatlineStyle.bigGlyph)
            .foregroundStyle(canAddPhoto ? FatlineStyle.action : FatlineStyle.outline)
            .frame(minWidth: FatlineStyle.compactButtonHeight, minHeight: FatlineStyle.compactButtonHeight, alignment: .leading)
            .contentShape(.rect)
    }

    /// The thread fades into the paper under the bar, so text doesn't run behind the glass.
    private var fade: some View {
        LinearGradient(stops: [.init(color: FatlineStyle.paper.opacity(0), location: 0),
                               .init(color: FatlineStyle.paper.opacity(0.92), location: 0.6)], // layout-ok: the fade's ink, as on the canvas
                       startPoint: .top, endPoint: .bottom)
            .padding(.top, -FatlineStyle.sectionGap)
            .ignoresSafeArea(edges: .bottom)
            .allowsHitTesting(false)
    }
}

/// Where a deleted post was: an empty dashed circle where the avatar goes, and one line.
private struct NetworkDeletedRow: View {
    var body: some View {
        HStack(spacing: FatlineStyle.avatarGap) {
            Circle()
                .strokeBorder(FatlineStyle.outline, style: StrokeStyle(lineWidth: 1.5, dash: [4, 3]))
                .frame(width: FatlineStyle.avatarSize, height: FatlineStyle.avatarSize)
                .accessibilityHidden(true)
            Text("This post was deleted")
                .font(FatlineStyle.post)
                .foregroundStyle(FatlineStyle.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, FatlineStyle.gutter)
        .padding(.vertical, FatlineStyle.rowPadding)
    }
}

private extension View {
    /// A post has its reply bar where the tab bar was. The post hides the bar, so it's gone as the post
    /// slides in. The tab's stack shows it again as soon as Back empties the stack, so it comes in with the
    /// feed and Compose; left to the post alone, it came back a beat after the post had gone.
    func tabBar(showingPost: Bool) -> some View {
        toolbar(showingPost ? .hidden : .visible, for: .tabBar)
    }
}

/// A network's first screens on this device, in one full-screen cover: its welcome, when that's due,
/// then its notifications step.
struct NetworkIntro: Identifiable, Hashable {
    let host: String
    let welcome: NetworkWelcome?

    var id: String { host }
}

private struct NetworkIntroScreens: View {
    let intro: NetworkIntro
    /// The notifications step, if it's due as the welcome ends.
    let notifications: () -> NetworkNotificationsAsk?
    let done: () -> Void

    @Environment(NetworkModel.self) private var model
    @State private var asking: NetworkNotificationsAsk?

    init(intro: NetworkIntro, notifications: @escaping () -> NetworkNotificationsAsk?, done: @escaping () -> Void) {
        self.intro = intro
        self.notifications = notifications
        self.done = done
        // Without a welcome, the cover is the notifications step alone.
        _asking = State(initialValue: intro.welcome == nil ? notifications() : nil)
    }

    var body: some View {
        ZStack {
            if let asking {
                NetworkNotificationsAskScreen(ask: asking) {
                    model.askedNotifications(asking.host)
                    done()
                }
                .transition(.move(edge: .trailing))
            } else if let welcome = intro.welcome {
                NetworkWelcomeScreen(welcome: welcome) {
                    model.welcomed(welcome.host)
                    guard let next = notifications() else { return done() }
                    withAnimation(.snappy(duration: 0.28)) { asking = next }
                }
                .transition(.move(edge: .leading))
            } else {
                // The step stopped being due as the cover opened: nothing to show, so it closes.
                FatlineStyle.paper.ignoresSafeArea().onAppear(perform: done)
            }
        }
    }
}
