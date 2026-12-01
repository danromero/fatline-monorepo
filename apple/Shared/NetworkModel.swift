import CryptoKit
import Foundation

/// The Fatline networks this device belongs to, and the one being looked at.
@MainActor
@Observable
final class NetworkModel {
    private static let selectedKey = "selectedNetwork" + DevProfile.suffix
    private static let seenPostsKey = "networkSeenPosts" + DevProfile.suffix
    private static let seenActivityKey = "networkSeenActivity" + DevProfile.suffix
    private static let seenLikesKey = "networkSeenLikes" + DevProfile.suffix
    private static let seenJoinsKey = "networkSeenJoins" + DevProfile.suffix
    private static let welcomedKey = "networkWelcomed" + DevProfile.suffix
    private static let notificationsAskedKey = "networkNotificationsAsked" + DevProfile.suffix
    private static let firstPostTipKey = "networkFirstPostTipDone" + DevProfile.suffix
    private static let labsLobbyKey = "networkLabsLobby" + DevProfile.suffix
    private static let watchedYoursKey = "networkWatchedOwnStories" + DevProfile.suffix
    private static let passkeyAskedKey = "networkPasskeyAsked" + DevProfile.suffix
    private static let passkeyNudgesShownKey = "networkPasskeyNudgesShown" + DevProfile.suffix
    private static let leftFarcasterShownKey = "networkLeftFarcasterShown" + DevProfile.suffix
    static let pollInterval: TimeInterval = 60
    /// How often a poll also reads members and the network's name and icon.
    static let slowPollInterval: TimeInterval = 10 * 60

    private(set) var device: NetworkDevice?
    private(set) var memberships: [NetworkMembership] = []
    /// The network showing. Nil only with no networks on this device, when the first run shows.
    private(set) var selectedHost: String? {
        didSet {
            if selectedHost != oldValue { clearRowCaches() }
        }
    }
    // The selected network's feed.
    private(set) var posts: [NetworkPost] = []
    /// The feed one conversation a stack, as iPhone shows it. On the Mac each post and reply is its own,
    /// as the feed was before. `posts` is every post in them, newest first.
    private(set) var threads: [NetworkThread] = [] {
        didSet { posts = NetworkThread.posts(in: threads) }
    }
    /// Who joined, newest first, as the poll or Activity last read them, for Activity's "sam joined"
    /// lines (`Platform.showsJoinsInActivity`). iPhone only: the Mac reads none.
    @ObservationIgnored private(set) var joins: [NetworkJoin] = []
    /// The selected network's Activity as last read, by the poll or by Activity itself, so the tab shows
    /// it at once and its own read only brings it up to date. Kept on disk for the next launch (KeptNetwork).
    @ObservationIgnored private(set) var keptActivity: [NetworkActivity.Item] = []
    /// For the selected network's admin: the newest errors from members' apps and feedback copies, as
    /// the poll or Activity last read them (`Platform.showsInboxInActivity`). Empty for everyone else.
    @ObservationIgnored private(set) var inbox: [NetworkInboxItem] = []
    /// The browsers signed in to this account on the selected network lately, signed-out ones too, as
    /// the poll or Activity last read them (`Platform.showsBrowsersInActivity`).
    @ObservationIgnored private(set) var browsers: [NetworkBrowserNote] = []
    /// When the feed kept on disk was read. It shows until this launch's first read (KeptNetwork).
    @ObservationIgnored private var keptReadAt: Date?
    private(set) var members: [NetworkMember] = [] {
        didSet { rebuildMemberIndex() }
    }
    @ObservationIgnored private var memberByFID: [UInt64: NetworkMember] = [:]
    @ObservationIgnored private var castCache: [CastCacheKey: FeedCast] = [:]
    @ObservationIgnored private var linkCardsCache: [LinkCardsCacheKey: [LinkCard]] = [:]
    @ObservationIgnored private var appliedFeeds: [String: AppliedFeed] = [:]
    @ObservationIgnored private var appliedActivities: [String: AppliedActivity] = [:]
    @ObservationIgnored private var appliedStories: [String: AppliedStories] = [:]

    private static let rowCacheLimit = 512

    private struct CastCacheKey: Hashable {
        let hash: String
        let fid: UInt64
        let time: Int64
        let text: String
        let embeds: [NetworkPost.Embed]
        let mentions: [NetworkPost.Mention]
        let underCards: Bool
    }

    private struct LinkCardsCacheKey: Hashable {
        let hash: String
        let embeds: [NetworkPost.Embed]
    }

    nonisolated private struct AppliedFeed: Sendable {
        let etag: String?
        let raw: [NetworkThread]
        let checked: [NetworkThread]
        let hasUnchecked: Bool
    }

    nonisolated private struct AppliedActivity: Sendable {
        let etag: String?
        let raw: [NetworkActivity.Item]
        let checked: [NetworkActivity.Item]
        let hasUnchecked: Bool
    }

    nonisolated private struct AppliedStories: Sendable {
        let etag: String?
        let raw: [NetworkStoryPerson]
        let checked: [NetworkStoryPerson]
        let hasUnchecked: Bool
    }

    private func rebuildMemberIndex() {
        var index = [UInt64: NetworkMember](minimumCapacity: members.count)
        for member in members where index[member.fid] == nil {
            index[member.fid] = member
        }
        memberByFID = index
        clearRowCaches()
    }

    private func clearRowCaches() {
        castCache.removeAll(keepingCapacity: true)
        linkCardsCache.removeAll(keepingCapacity: true)
    }

    private(set) var loading = false
    /// When the read under way started, for Debug's check on a stuck read.
    @ObservationIgnored private(set) var readStarted: Date?
    /// The read under way, and the network it's reading.
    @ObservationIgnored private var reading: (host: String, task: Task<Void, Never>)?
    /// When the selected network's members and name were last read.
    @ObservationIgnored private var slowReadAt: Date?
    /// Authors in the feed who weren't in the last members list read, such as someone who left.
    @ObservationIgnored private var lookedUp: Set<UInt64> = []
    private(set) var problem: String?
    /// When reads start again, for a problem that's the network's daily limit: trying before then can't help.
    private(set) var problemEnds: Date?
    /// Reads that couldn't reach the network, so one dropped request doesn't put up the banner.
    @ObservationIgnored private var outage = NetworkOutage()
    /// The quick try again after a read that couldn't reach the network, while the banner waits.
    @ObservationIgnored private var retry: Task<Void, Never>?
    private(set) var lastRead: Date?
    /// You, as the selected network knows you.
    private(set) var you: NetworkMember?
    /// How long the selected network keeps posts, as it says, for its welcome.
    private(set) var retention: String?
    /// How many pictures a post can have on the selected network, as it says. Nil until it says, and
    /// from a network from before November 25, 2026, which takes 2 attachments in all.
    private(set) var maxPictures: Int?
    /// Whether the selected network has feedback on, so the composer offers @feedback first.
    private(set) var feedback = false
    /// Whether the selected network takes stories, as it says (NetworkStories).
    private(set) var storiesOn = false
    /// Whether the selected network has the Lobby, as it says (NetworkLobby), whether or not Labs has it on.
    private(set) var lobbyOn = false
    /// Whether its Lobby has the live room, which says when to read instead of the app asking every few seconds.
    private(set) var lobbyLiveOn = false
    /// A read of the open room is under way, and whether another was asked for meanwhile (`readLobby`).
    @ObservationIgnored private var lobbyReading = false
    @ObservationIgnored private var lobbyReadAgain = false
    /// Labs' Lobby switch: one for this iPhone, off to start (the owner, November 30, 2026: "lobby is a
    /// labs feature for now"). Off, the app never asks a network for its Lobby and shows nothing of it.
    var labsLobby = UserDefaults.standard.bool(forKey: labsLobbyKey) {
        didSet {
            guard labsLobby != oldValue else { return }
            UserDefaults.standard.set(labsLobby, forKey: Self.labsLobbyKey)
            if !labsLobby { lobby = NetworkLobbyRoom() }
        }
    }
    /// The selected network's Lobby as last read. A new one with each network, so one never shows another's.
    private(set) var lobby = NetworkLobbyRoom()
    /// The selected network's live stories by person, as it last sent them, each checked against its
    /// author's signature. Empty where stories don't show.
    private(set) var stories: [NetworkStoryPerson] = []
    /// Stories watched on this device, seen at once here before the network's next answer says so.
    private(set) var seenStories: Set<String> = []
    /// Your own stories watched on this iPhone, by hash, with each story's time, on every network: until
    /// you watch one, your ring lights (NetworkStories.markingYours). Kept while the story is live.
    private var watchedYours: [String: Int64] = UserDefaults.standard.dictionary(forKey: watchedYoursKey) as? [String: Int64] ?? [:]
    /// The networks whose welcome has shown on this device.
    private var welcomedHosts = Set(UserDefaults.standard.stringArray(forKey: welcomedKey) ?? [])
    /// The networks whose notifications step is done on this device: turned on, or Not Now.
    private var notificationsAskedHosts = Set(UserDefaults.standard.stringArray(forKey: notificationsAskedKey) ?? [])
    /// The networks where the composer's first-post tip is done on this device: posted to, or closed.
    private var firstPostTipHosts = Set(UserDefaults.standard.stringArray(forKey: firstPostTipKey) ?? [])
    /// A confirmation, such as Sent. On iPhone it clears itself after a couple of seconds and is read out
    /// once, whichever screen is showing. The Mac's own toast view clears it.
    var toast: String? {
        didSet {
            if toast != nil { toastSymbol = nil }
            toastTimer?.cancel()
            toastTimer = nil
            guard let toast else { return }
            Platform.announce(toast)
            toastTimer = Task { [weak self] in
                do { try await Task.sleep(for: .seconds(FatlineStyle.toastSeconds)) } catch { return }
                guard let self, self.toast == toast else { return }
                self.toast = nil
            }
        }
    }
    @ObservationIgnored private var toastTimer: Task<Void, Never>?
    /// The toast's symbol, when it isn't the check: the eye after a screenshot, the clock for a story that ended.
    private(set) var toastSymbol: String?

    /// Says a story is gone, with the clock rather than the check (the Replies to Stories canvas, After 24 hours).
    func storyEnded(_ text: String) {
        toast = text
        toastSymbol = "clock.circle.fill"
    }

    /// After a screenshot of a network that leaves something out of them, says so, as a toast.
    func screenshotTaken(_ rule: ScreenshotRule) {
        switch rule {
        case .allowed: return
        case .names: toast = "Names hidden"
        case .posts: toast = "Screenshots are off"
        }
        toastSymbol = "eye.slash.circle.fill"
    }

    // What's new, by host: the newest post by someone else and the newest activity, against the
    // newest of each that was on screen. Seen times are kept, so a dot survives quitting.
    private var newestPost: [String: Int64] = [:]
    private var newestActivity: [String: Int64] = [:]
    private var seenPosts: [String: Int64] = UserDefaults.standard.dictionary(forKey: seenPostsKey) as? [String: Int64] ?? [:]
    private var seenActivity: [String: Int64] = UserDefaults.standard.dictionary(forKey: seenActivityKey) as? [String: Int64] ?? [:]
    /// How many replies and mentions in each network came after the newest Activity showed, for the
    /// count on iPhone's Activity tab. Known only after a read of Activity's list.
    private var unseenActivity: [String: Int] = [:]
    /// The newest like Activity has shown, on iPhone. Likes have a seen time of their own, so a like
    /// newer than every reply doesn't hide a reply's New, nor a reply a like's. They never reach the
    /// dot or the count on the tab: the poll reads them only to keep Activity's list (`keptActivity`).
    private var seenLikes: [String: Int64] = UserDefaults.standard.dictionary(forKey: seenLikesKey) as? [String: Int64] ?? [:]
    /// The newest join Activity has shown, on iPhone, the way likes have theirs: joins never reach the dot
    /// or the count either.
    private var seenJoins: [String: Int64] = UserDefaults.standard.dictionary(forKey: seenJoinsKey) as? [String: Int64] ?? [:]

    init() {
        #if DEBUG
        // `-FatlineForgetNetworks YES` starts with no networks and no device key, for testing.
        if UserDefaults.standard.bool(forKey: "FatlineForgetNetworks") {
            Self.forgetAll()
            seenPosts = [:]
            seenActivity = [:]
            seenLikes = [:]
            seenJoins = [:]
            welcomedHosts = []
            notificationsAskedHosts = []
            firstPostTipHosts = []
            watchedYours = [:]
            passkeyAskedHosts = []
            passkeyNudgesShown = [:]
            leftFarcasterShown = []
        }
        #endif
        // The key a Farcaster member's recovery phrase approved, before Fatline left Farcaster. It still
        // approves that member's network keys on the networks they joined with it.
        device = try? NetworkKeychain.device.load()
        memberships = (try? NetworkKeychain.memberships.load()) ?? []
        #if DEBUG
        if UserDefaults.standard.bool(forKey: "FatlineForgetNetworks") { for host in entries.store.load().map(\.host) { entries.finished(host) } }
        #endif
        Self.clearKeptVerdictsOnce(UserDefaults.standard, keys: .shared)
        loadPending()
        let saved = UserDefaults.standard.string(forKey: Self.selectedKey)
        // Builds that had Farcaster saved nil for its feed: the first network shows instead.
        selectedHost = memberships.contains { $0.host == saved } ? saved : memberships.first?.host
        takeKept(selectedHost)
    }

    var selected: NetworkMembership? { memberships.first { $0.host == selectedHost } }

    /// The kept verdicts' version. A development build before November 28, 2026 kept "good" for keys a
    /// network vouched for whatever their FID, Farcaster IDs included; this build checks again from
    /// nothing, once, so none of those survives.
    nonisolated static let keptVerdictsVersion = 2
    nonisolated static let keptVerdictsVersionKey = "networkCheckedKeysVersion" + DevProfile.suffix

    nonisolated static func clearKeptVerdictsOnce(_ defaults: UserDefaults, keys: NetworkCheckedKeys) {
        guard defaults.integer(forKey: keptVerdictsVersionKey) < keptVerdictsVersion else { return }
        keys.forgetAll()
        defaults.set(keptVerdictsVersion, forKey: keptVerdictsVersionKey)
    }

    /// The selected network's welcome, until it has shown on this device. It waits for the network's
    /// first read, which brings how long it keeps posts and who its admins are.
    func welcome(for host: String) -> NetworkWelcome? {
        guard host == selectedHost, let membership = selected, membership.status == .approved,
              let retention, !members.isEmpty, !welcomedHosts.contains(host) else { return nil }
        return NetworkWelcome(membership: membership, retention: retention, members: members, you: you?.fid)
    }

    func welcomed(_ host: String) {
        guard welcomedHosts.insert(host).inserted else { return }
        UserDefaults.standard.set(welcomedHosts.sorted(), forKey: Self.welcomedKey)
    }

    /// Whether `host`'s welcome has shown on this device.
    func wasWelcomed(_ host: String) -> Bool { welcomedHosts.contains(host) }

    // MARK: Leaving Farcaster

    /// The networks whose "left Farcaster" screen has been seen on this device (`LeftFarcasterScreen`).
    private var leftFarcasterShown = Set(UserDefaults.standard.stringArray(forKey: leftFarcasterShownKey) ?? [])

    /// Whether the selected network's "left Farcaster" screen is due: the app has heard it left while this
    /// device was in it, and the screen hasn't been seen here. Every member is told, whatever kind of
    /// account: from then the app takes the network's word for every member's keys. Recording that the network left is what makes it due, so the app never
    /// takes a network's word for a Farcaster member's keys without the member being told.
    func leftFarcasterDue(_ host: String) -> Bool {
        guard host == selectedHost, let membership = memberships.first(where: { $0.host == host }),
              membership.status == .approved, membership.leftFarcaster != nil else { return false }
        return !leftFarcasterShown.contains(host)
    }

    /// What `GET /` said of when each network left Farcaster, heard before this device is in it too, such
    /// as on the way into it: someone who joins a network that has already left isn't told it left (`add`).
    private var leftHeard: [String: Int64] = [:]

    func leftFarcasterSeen(_ host: String) {
        guard leftFarcasterShown.insert(host).inserted else { return }
        UserDefaults.standard.set(leftFarcasterShown.sorted(), forKey: Self.leftFarcasterShownKey)
    }

    /// Notes that `host` left Farcaster, the first time it says so (`leftFarcaster` in `GET /` or `GET
    /// /network`). One way: nothing but joining again clears it (`keepingLeft`). It drives the sheet that
    /// says so (`LeftFarcasterScreen`); posts are checked the same way before and after.
    private func recordLeft(_ host: String, at left: Int64) {
        guard left > 0, var membership = memberships.first(where: { $0.host == host }), membership.leftFarcaster == nil else { return }
        membership.leftFarcaster = left
        guard (try? update(membership)) == true else { return }
        appliedFeeds[host] = nil
        appliedActivities[host] = nil
        appliedStories[host] = nil
        LaunchLog.record(.info, "Left Farcaster", scope: host)
    }

    /// Whether `host`'s notifications step is done on this device.
    func notificationsAsked(_ host: String) -> Bool { notificationsAskedHosts.contains(host) }

    func askedNotifications(_ host: String) {
        guard notificationsAskedHosts.insert(host).inserted else { return }
        UserDefaults.standard.set(notificationsAskedHosts.sorted(), forKey: Self.notificationsAskedKey)
    }

    /// The composer's tip for the selected network, until a post from this device or its ×. It waits
    /// for the network's first read, which says how long it keeps posts.
    func firstPostTip(for host: String) -> NetworkFirstPostTip? {
        guard host == selectedHost, let membership = selected, membership.status == .approved,
              let retention, !firstPostTipHosts.contains(host) else { return nil }
        return NetworkFirstPostTip(name: membership.title, retention: retention)
    }

    func firstPostTipDone(_ host: String) {
        guard firstPostTipHosts.insert(host).inserted else { return }
        UserDefaults.standard.set(firstPostTipHosts.sorted(), forKey: Self.firstPostTipKey)
    }

    func select(_ host: String?) {
        guard host != selectedHost else { return }
        selectedHost = host
        UserDefaults.standard.set(host, forKey: Self.selectedKey)
        inbox = []
        browsers = []
        takeKept(host)
        you = nil
        retention = nil
        maxPictures = nil
        feedback = false
        storiesOn = false
        lobbyOn = false
        lobbyLiveOn = false
        lobby = NetworkLobbyRoom()
        passkeyNudge = nil
        leavesFarcaster = nil
        stories = []
        seenStories = []
        problem = nil
        problemEnds = nil
        outage = NetworkOutage()
        retry?.cancel()
        retry = nil
        lastRead = nil
        slowReadAt = nil
        lookedUp = []
    }

    // MARK: What's new

    /// Replies to you and mentions of you that the selected network has and Activity hasn't shown, and
    /// on iPhone quotes, an admin's errors and feedback, and browsers signed in to your account.
    var hasNewActivity: Bool {
        guard let host = selectedHost else { return false }
        return (newestActivity[host] ?? 0) > (seenActivity[host] ?? .max)
    }

    /// How many of those there are: at least 1 while there's news, 0 without.
    var newActivityCount: Int {
        guard hasNewActivity, let host = selectedHost else { return 0 }
        return max(1, unseenActivity[host] ?? 0)
    }

    /// New posts or activity in a network that isn't showing.
    func hasNews(_ host: String) -> Bool {
        guard host != selectedHost else { return false }
        return (newestPost[host] ?? 0) > (seenPosts[host] ?? .max) || (newestActivity[host] ?? 0) > (seenActivity[host] ?? .max)
    }

    /// Whether any network other than the one showing has something new.
    var othersHaveNews: Bool { memberships.contains { $0.status == .approved && hasNews($0.host) } }

    /// The newest post by someone else, reply, or mention read in any network you're in, the one showing
    /// included, for the Mac's menu bar dot. Nil before any has been read.
    var newestNews: Int64? {
        memberships.filter { $0.status == .approved }
            .flatMap { [newestPost[$0.host], newestActivity[$0.host]] }
            .compactMap { $0 }.filter { $0 > 0 }.max()
    }

    /// The newest reply or mention Activity has shown for the selected network. Anything after it is new.
    var activitySeen: Int64? { selectedHost.flatMap { seenActivity[$0] } }
    /// The newest like Activity has shown for the selected network, by when it was liked. Likes after it are new.
    var likesSeen: Int64? { selectedHost.flatMap { seenLikes[$0] } }
    /// The newest join Activity has shown for the selected network. Joins after it are new.
    var joinsSeen: Int64? { selectedHost.flatMap { seenJoins[$0] } }

    func markActivitySeen() {
        guard let host = selectedHost, let newest = newestActivity[host] else { return }
        if seenActivity[host] != newest {
            seenActivity[host] = newest
            UserDefaults.standard.set(seenActivity, forKey: Self.seenActivityKey)
        }
        if unseenActivity[host] != 0 { unseenActivity[host] = 0 }
    }

    /// Records what a network has. The first look at a network counts as seen, so joining shows no dots.
    /// Without `activity`, as after a read of the feed alone, what's known about Activity stays.
    private func note(_ host: String, posts: [NetworkPost], activity: [NetworkActivity.Item]? = nil, inbox: [NetworkInboxItem] = [],
                      browsers: [NetworkBrowserNote] = [], fid: UInt64) {
        let newestPost = posts.first { $0.fid != fid }?.time ?? 0
        if self.newestPost[host] != newestPost { self.newestPost[host] = newestPost }
        if host == selectedHost || seenPosts[host] == nil {
            let nextSeen = max(newestPost, posts.first?.time ?? 0)
            if seenPosts[host] != nextSeen {
                seenPosts[host] = nextSeen
                UserDefaults.standard.set(seenPosts, forKey: Self.seenPostsKey)
            }
        }
        if host == selectedHost, feedOnScreen { feedRead(host, upTo: max(newestPost, posts.first?.time ?? 0)) }
        guard let activity else { return }
        // A browser signed in to your account is news as a reply is, by when a device approved it.
        let news = NetworkActivityEntry.merged(activity, inbox, browsers)
        let newestActivity = news.first?.when ?? 0
        if self.newestActivity[host] != newestActivity { self.newestActivity[host] = newestActivity }
        if seenActivity[host] == nil {
            seenActivity[host] = newestActivity
            UserDefaults.standard.set(seenActivity, forKey: Self.seenActivityKey)
        }
        let seen = seenActivity[host] ?? .max
        let unseen = news.filter { $0.when > seen }.count
        if unseenActivity[host] != unseen { unseenActivity[host] = unseen }
    }

    // MARK: Read, for twice-a-day summaries

    /// iPhone: the app is active with nothing over it, such as Add Network.
    @ObservationIgnored var appInFront = false {
        didSet { if appInFront != oldValue { feedMayHaveCome() } }
    }
    /// iPhone: the network whose feed is the screen in front: Home, or a post opened from it, with no
    /// Settings or composer over it. The Mac doesn't set it yet, since its poll also runs with the window
    /// behind others (docs/NETWORK.md, Twice a day).
    @ObservationIgnored private var feedShowing: String? {
        didSet { if feedShowing != oldValue { feedMayHaveCome() } }
    }
    /// Only while the selected network's feed is on screen does reading it count as read for twice-a-day
    /// summaries, and clear its new-post notifications.
    private var feedOnScreen: Bool { appInFront && feedShowing != nil && feedShowing == selectedHost }
    /// Called with the network whose feed was on screen, so its new-post notifications can go.
    @ObservationIgnored var postsRead: ((String) -> Void)?
    @ObservationIgnored private var seenReports = SeenReports()

    /// A network's screen says whether its feed is the one in front. One going away only clears its own,
    /// so the next network's coming in first doesn't get undone.
    func feedShows(_ host: String, _ showing: Bool) {
        if showing { feedShowing = host } else if feedShowing == host { feedShowing = nil }
    }

    /// Coming back to a feed, from Activity or Settings or the app coming forward, reads what it shows.
    /// A kept feed, before this launch's first read, never counts: what came since isn't in it.
    private func feedMayHaveCome() {
        guard feedOnScreen, lastRead != nil, let host = selectedHost, let newest = posts.first?.time else { return }
        feedRead(host, upTo: newest)
    }

    private func feedRead(_ host: String, upTo time: Int64) {
        seenReports.show(host, upTo: time)
        if let due = seenReports.due(host) { tellSeen(host, due) }
        postsRead?(host)
    }

    /// On going to the background: every network told what its feed showed, without waiting out the minute.
    func reportSeenNow() {
        for (host, time) in seenReports.allDue() { tellSeen(host, time) }
    }

    /// `PUT /me/seen`. One that doesn't get through waits for the next newer post; the worst it does is an
    /// extra summary.
    private func tellSeen(_ host: String, _ time: Int64) {
        Task { _ = try? await signedIn(host) { try await $0.setSeen(time) } }
    }

    private static let checksAtOnce = 4

    nonisolated private struct OtherCheck: Sendable {
        let host: String
        let fid: UInt64
        let posts: [NetworkPost]
        let activity: [NetworkActivity.Item]
        let inbox: [NetworkInboxItem]
        let browsers: [NetworkBrowserNote]
    }

    /// Looks for news in the networks that aren't showing.
    func checkOthers() async {
        let others = memberships.filter { $0.status == .approved && $0.host != selectedHost }
        guard !others.isEmpty else { return }
        await withTaskGroup(of: OtherCheck?.self) { group in
            var started = 0
            for membership in others {
                if started >= Self.checksAtOnce, let done = await group.next() {
                    if let done { applyOtherCheck(done) }
                }
                started += 1
                group.addTask { [weak self] in
                    await self?.fetchOther(membership)
                }
            }
            while let done = await group.next() {
                if let done { applyOtherCheck(done) }
            }
        }
    }

    private func fetchOther(_ membership: NetworkMembership) async -> OtherCheck? {
        let inbox = membership.isAdmin && Platform.showsInboxInActivity
        guard let (posts, activity) = try? await signedIn(membership.host, { client in
            async let page = Self.readFeed(client)
            async let activity = client.activityPage(likes: Platform.showsLikesInActivity,
                                                     quotes: Platform.showsQuotesInActivity,
                                                     inbox: inbox,
                                                     browsers: Platform.showsBrowsersInActivity,
                                                     joins: Platform.showsJoinsInActivity)
            return try await (NetworkThread.posts(in: page.value.threads), activity)
        }) else { return nil }
        return OtherCheck(host: membership.host, fid: membership.fid, posts: posts,
                          activity: activity.items.filter { !$0.isLike },
                          inbox: activity.inbox, browsers: activity.browsers)
    }

    private func applyOtherCheck(_ done: OtherCheck) {
        guard memberships.contains(where: { $0.host == done.host && $0.status == .approved }) else { return }
        note(done.host, posts: done.posts, activity: done.activity, inbox: done.inbox, browsers: done.browsers,
             fid: done.fid)
    }

    // MARK: Joining

    /// What joining a network came to, for the screen after it.
    struct JoinResult: Hashable, Sendable {
        let host: String
        let status: NetworkMembership.Status
        var name: String?
        var icon: String?
        var memberCount: Int?
        /// The username an account the network keeps was given, for the first run's screens.
        var username: String?
        var fid: UInt64?
        /// This device was in already: nothing was sent, and the network shows.
        var alreadyIn = false
    }

    /// A network this device is in already, let in: it shows, with "You're already in", and nothing is
    /// sent, so no way in replaces the membership it has there. Nil for any other.
    func alreadyIn(_ host: String) -> JoinResult? {
        guard let membership = memberships.first(where: { $0.host == host && $0.status == .approved }) else { return nil }
        toast = "You’re already in \(membership.title)"
        return JoinResult(host: host, status: .approved, name: membership.name, icon: membership.icon,
                          username: membership.username, fid: membership.fid, alreadyIn: true)
    }

    /// Joins `host` with a network key `signer` approves: a device key the network took itself (an
    /// account it keeps, or a device a passkey let in), which the membership keeps.
    private func join(host: String, invite: String?, signer: NetworkDeviceSigner,
                      username: String? = nil) async throws -> JoinResult {
        // Where this device hears from the network, once iOS lets notifications show, so a request
        // that waits hears "You're in."
        var target: PushTarget?
        if let push, let token = pushToken, pushAllowed { target = try? await push.prepare(host: host, name: host, token: token) }
        let joined: (membership: NetworkMembership, pushTaken: Bool)
        do {
            joined = try await NetworkClient.joinTellingPush(host: host, signer: signer, invite: invite, push: target)
        } catch {
            if let target { await push?.discard(target) }
            throw error
        }
        var membership = joined.membership
        if signer.custody == nil {
            membership.username = username
            membership.accounts = true
        }
        if membership.status == .approved { membership = try await NetworkClient(membership: membership).signIn() }
        var result = JoinResult(host: host, status: membership.status, username: username, fid: signer.fid)
        if membership.status == .approved {
            let client = NetworkClient(membership: membership)
            if let info = try? await client.info() {
                let name = NetworkMembership.acceptedName(info.name, host: host, others: memberships)
                membership.name = name
                membership.isAdmin = info.you.role == "admin"
                membership.icon = info.icon
                result.name = name
                result.icon = info.icon
            }
            result.memberCount = try? await client.members().count
        }
        try add(membership)
        if var target {
            if joined.pushTaken && membership.status != .refused {
                target.name = membership.title
                await pushWork { model in try? model.push?.keep(target) }
            } else {
                await push?.discard(target)
            }
        } else if membership.status == .approved {
            // iOS gave the token, or let notifications show, while this join was under way: after the
            // sync that would have told this network, so it's told now. A target kept for this host is
            // from before this join's network key, so the network doesn't know it.
            await pushWork { model in
                guard let push = model.push, let token = model.pushToken, model.pushAllowed,
                      let joined = model.memberships.first(where: { $0.host == host && $0.status == .approved }) else { return }
                await push.stop(host, tellNetwork: false)
                try? await push.apply(joined, token: token)
            }
        }
        return result
    }

    // MARK: Accounts the network keeps

    /// The ways into a network that keeps accounts, each kept in this device's Keychain from before
    /// anything is spent until its membership is saved, so it resumes after a failure or a killed app.
    @ObservationIgnored let entries = NetworkEntryFlow(store: .keychain())

    /// The networks with a way in under way on this device, which the join sheet finishes on launch.
    private(set) var pendingHosts: [String] = []

    /// What's kept for `host`, if anything.
    func pendingEntry(_ host: String) -> NetworkPendingEntry? { entries.store.entry(for: host) }

    private func loadPending() {
        for entry in entries.store.load() {
            // A membership saved just before the app stopped leaves its entry behind: it's done. A sign-in
            // left over a day goes, so nobody at this phone can finish it later.
            let saved = memberships.contains { $0.host == entry.host && $0.ownDeviceKey == entry.deviceKey }
            if saved || entry.onLaunch() == .drop { entries.finished(entry.host) }
        }
        pendingHosts = entries.store.load().map(\.host)
    }

    /// The way in kept on this device, if any, and whether it carries on by itself when the app opens or
    /// asks first ("Finish opening @ada?").
    var keptEntry: (entry: NetworkPendingEntry, ask: Bool)? {
        guard let entry = entries.store.load().first else { return nil }
        return (entry, entry.onLaunch() != .run)
    }

    /// Start Over: the kept way in goes. An account it may have opened is left with no way in from here,
    /// which the screen asks about first.
    func startOver(_ host: String) {
        entries.finished(host)
        loadPending()
    }

    /// A way in kept for another network finishes, or starts over, before a new one begins.
    private func noOtherEntry(than host: String) throws {
        if let other = pendingHosts.first(where: { $0 != host }) { throw NetworkEntryError.kept(other) }
    }

    /// Opens an account with an invite that can open one and a username, with a device key for this
    /// network alone, then joins and signs in. No recovery phrase and no Farcaster account. With one
    /// under way for `host`, finishes that one, with its own name.
    func openAccount(host: String, invite: String, username: String) async throws -> JoinResult {
        if let already = alreadyIn(host) { return already }
        try noOtherEntry(than: host)
        return try await adopt { try await $0.openAccount(host: host, invite: invite, username: username) }
    }

    /// Signs this device in to `host` with a passkey made on another device: a device key for this
    /// network alone, which the passkey lets in, then the join. `assert` shows the passkey sheet, once.
    func signInWithPasskey(host: String, assert: @escaping @Sendable (PasskeyUseOptions) async throws -> PasskeyAssertion) async throws -> JoinResult {
        if let already = alreadyIn(host) { return already }
        try noOtherEntry(than: host)
        return try await adopt { try await $0.signInWithPasskey(host: host, assert: assert) }
    }

    /// Signs this device in to `host` with a welcome-back link the admin made, good once.
    func openWelcomeBack(host: String, code: String) async throws -> JoinResult {
        if let already = alreadyIn(host) { return already }
        try noOtherEntry(than: host)
        return try await adopt { try await $0.openWelcomeBack(host: host, code: code) }
    }

    /// Takes up `host`'s kept way in where it stopped.
    func resumeEntry(_ host: String) async throws -> JoinResult {
        if let already = alreadyIn(host) {
            entries.finished(host)
            loadPending()
            return already
        }
        return try await adopt { try await $0.resume(host: host) }
    }

    /// Runs a way in, then saves its membership with the network's name and size, clears its entry, and
    /// tells the network where this device hears from it.
    private func adopt(_ way: (NetworkEntryFlow) async throws -> NetworkEntryFlow.Joined) async throws -> JoinResult {
        let joined: NetworkEntryFlow.Joined
        do {
            joined = try await way(entries)
        } catch {
            loadPending()
            throw error
        }
        var membership = joined.membership
        let host = membership.host
        var result = JoinResult(host: host, status: membership.status, username: joined.account.username, fid: joined.account.fid)
        if membership.status == .approved {
            let client = NetworkClient(membership: membership)
            if let info = try? await client.info() {
                let name = NetworkMembership.acceptedName(info.name, host: host, others: memberships)
                membership.name = name
                membership.isAdmin = info.you.role == "admin"
                membership.icon = info.icon
                result.name = name
                result.icon = info.icon
            }
            result.memberCount = try? await client.members().count
        }
        do {
            try add(membership)
        } catch {
            // The membership wasn't saved: the entry, and its key, stay to try again.
            loadPending()
            throw NetworkEntryError.unfinished(error.localizedDescription, rateLimited: false)
        }
        entries.finished(host)
        loadPending()
        if membership.status == .approved {
            await pushWork { model in
                guard let push = model.push, let token = model.pushToken, model.pushAllowed,
                      let joined = model.memberships.first(where: { $0.host == host && $0.status == .approved }) else { return }
                await push.stop(host, tellNetwork: false)
                try? await push.apply(joined, token: token)
            }
        }
        return result
    }

    /// Makes a passkey for this member on `host` and keeps it there. `make` shows the passkey sheet.
    /// `label` says what made it, such as "iPhone".
    func makePasskey(on host: String, label: String? = nil, make: (PasskeyMakeOptions) async throws -> PasskeyMade) async throws -> NetworkPasskey {
        let options = try await signedIn(host) { try await $0.passkeyOptions() }
        let made = try await make(options)
        let kept = try await signedIn(host) { try await $0.addPasskey(made, label: label) }
        passkeyAsked(host)
        return kept
    }

    /// Checks one of this member's passkeys on `host`: options, the sheet (`assert`), then the network
    /// verifies the answer. No device is let in. Throws `PasskeySheet`'s cancel as it comes, and anything
    /// else as a `PasskeyCheckResult` failure with the network's words.
    func checkPasskey(on host: String, hasPasskeys: Bool,
                      assert: (PasskeyUseOptions) async throws -> PasskeyAssertion) async throws -> PasskeyChecked {
        let options: PasskeyUseOptions
        do {
            options = try await signedIn(host) { try await $0.passkeyCheckOptions() }
        } catch {
            throw PasskeyCheckFailure(result: .from(error, atOptions: true, hasPasskeys: hasPasskeys))
        }
        let assertion = try await assert(options)
        do {
            return try await signedIn(host) { try await $0.checkPasskey(assertion) }
        } catch {
            throw PasskeyCheckFailure(result: .from(error, atOptions: false, hasPasskeys: hasPasskeys))
        }
    }

    /// This member's passkeys on `host`.
    func passkeys(on host: String) async throws -> [NetworkPasskey] {
        try await signedIn(host) { try await $0.passkeys() }
    }

    func removePasskey(_ id: String, on host: String) async throws {
        try await signedIn(host) { try await $0.removePasskey(id) }
    }

    /// Whether `host` keeps accounts of its own, as it says now: invites open accounts there, and a passkey
    /// signs a new device in. What the join and sign-in steps read; `passkeys` alone never counts here.
    @discardableResult
    func checkAccounts(_ host: String) async -> Bool? {
        guard let flags = await readRoot(host) else { return memberships.first { $0.host == host }?.accounts }
        return flags.accounts
    }

    /// Whether members can make passkeys on `host`, as it says now: `passkeys`, or `accounts`, which implies
    /// it. What Settings › Passkeys reads. A member who came with Farcaster banks one there until the
    /// network leaves Farcaster.
    @discardableResult
    func checkPasskeys(_ host: String) async -> Bool? {
        guard let flags = await readRoot(host) else { return memberships.first { $0.host == host }?.takesPasskeys }
        return flags.passkeys
    }

    /// `GET /`, kept with the membership. A network that says neither is remembered for this launch, so it
    /// isn't asked again each time a screen looks. One that doesn't answer in `accountsWait` counts as not
    /// saying. `GET /` has no limit a minute.
    private func readRoot(_ host: String) async -> NetworkRootFlags? {
        if noAccountsThisLaunch.contains(host) { return NetworkRootFlags(accounts: false, passkeys: false) }
        let asked = await withTaskGroup(of: NetworkRootFlags?.self) { group in
            group.addTask { try? await NetworkClient.rootFlags(host: host) }
            group.addTask {
                try? await Task.sleep(for: Self.accountsWait)
                return nil
            }
            let first = await group.next() ?? nil
            group.cancelAll()
            return first
        }
        guard let flags = asked else { return nil }
        if !flags.accounts && !flags.passkeys { noAccountsThisLaunch.insert(host) }
        if var membership = memberships.first(where: { $0.host == host }),
           membership.accounts != flags.accounts || membership.passkeys != flags.passkeys {
            membership.accounts = flags.accounts
            membership.passkeys = flags.passkeys
            _ = try? update(membership)
        }
        if let left = flags.leftFarcaster {
            leftHeard[host] = left
            recordLeft(host, at: left)
        }
        return flags
    }

    // MARK: The passkey prompt

    /// When the selected network's admin turned the passkey prompt on, for this member, who has no passkey
    /// there (`GET /network`'s `passkeyNudge`). Nil while it's off, and from older networks.
    private(set) var passkeyNudge: Int64?

    /// The day the selected network's admin plans to leave Farcaster (`GET /network`'s `leavesFarcaster`),
    /// which the prompt names (`LeavingDay`). Nil when none is set, once it has left, and from older networks.
    private(set) var leavesFarcaster: String?

    /// The day `host` plans to leave Farcaster, as the passkey screens say it, while it's the selected
    /// network, whose `GET /network` the model holds. Nil otherwise.
    func leavingDay(_ host: String, abbreviated: Bool = false) -> String? {
        host == selectedHost ? LeavingDay.words(leavesFarcaster, abbreviated: abbreviated) : nil
    }

    /// The last `passkeyNudge` the prompt showed for, by host, so it shows once per time the admin turns
    /// it on: off and on again is a new value, and shows once more.
    private var passkeyNudgesShown: [String: Int64] = UserDefaults.standard.dictionary(forKey: passkeyNudgesShownKey) as? [String: Int64] ?? [:]

    /// Whether the prompt is due for `host`, by `PasskeyNudge.isDue`. `hasPasskey` is what the network's
    /// list says, when it's been read.
    func passkeyNudgeDue(_ host: String, hasPasskey: Bool?) -> Bool {
        host == selectedHost && PasskeyNudge.isDue(nudge: passkeyNudge, shown: passkeyNudgesShown[host], hasPasskey: hasPasskey,
                                                   canUseSheet: PasskeyNudge.ownSheetServes(host))
    }

    /// What the prompt did with `nudge` on `host`, as it ends or as it appears: the value is spent, so it
    /// doesn't ask again for it, or left for the next launch to ask (`PasskeyNudge.spends`).
    func passkeyNudgeOutcome(_ host: String, nudge: Int64?, spent: Bool) {
        guard let nudge else { return }
        if spent {
            passkeyNudgesShown[host] = nudge
        } else if passkeyNudgesShown[host] == nudge {
            passkeyNudgesShown[host] = nil
        }
        UserDefaults.standard.set(passkeyNudgesShown, forKey: Self.passkeyNudgesShownKey)
    }

    /// How long the accounts check waits for an answer, so an unreachable network doesn't hold Checking….
    static let accountsWait: Duration = .seconds(8)
    @ObservationIgnored private var noAccountsThisLaunch: Set<String> = []

    /// The networks whose passkey prompt is done on this device: a passkey saved, or Not Now.
    private var passkeyAskedHosts = Set(UserDefaults.standard.stringArray(forKey: passkeyAskedKey) ?? [])

    func wasAskedForPasskey(_ host: String) -> Bool { passkeyAskedHosts.contains(host) }

    func passkeyAsked(_ host: String) {
        guard passkeyAskedHosts.insert(host).inserted else { return }
        UserDefaults.standard.set(passkeyAskedHosts.sorted(), forKey: Self.passkeyAskedKey)
    }

    /// For a network that's waiting on the admin: asks whether they've decided.
    func checkAgain(_ host: String) async {
        guard let membership = memberships.first(where: { $0.host == host }) else { return }
        do {
            let updated = try await signInMending(membership)
            guard try saveSignedIn(updated, replacing: membership) else { return }
            if updated.status == .approved {
                await refresh()
                await syncPush()
            }
        } catch is CancellationError {
            return
        } catch {
            problem = error.localizedDescription
        }
    }

    #if DEBUG
    /// `-FatlineJoin "CODE@host=username,CODE@host=username"` opens an account with each invite and
    /// username at launch, with no passkey, for trying a build against `npm run demo:phone`'s networks.
    func joinFromLaunch() async {
        guard let list = UserDefaults.standard.string(forKey: "FatlineJoin") else { return }
        for entry in list.split(separator: ",").map(String.init) {
            let parts = entry.split(separator: "=", maxSplits: 1).map(String.init)
            guard parts.count == 2, case let (host?, code?) = Self.parse(parts[0]),
                  !memberships.contains(where: { $0.host == host }) else { continue }
            _ = try? await openAccount(host: host, invite: code, username: parts[1])
        }
    }
    #endif

    /// Takes the address and code from `CODE@host`, or just the address.
    static func parse(_ typed: String) -> (host: String?, invite: String?) {
        let text = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        // An invite's link, pasted whole.
        if let link = URL(string: text).flatMap(InviteLink.init) { return (link.host, link.code) }
        if let at = text.lastIndex(of: "@"), !text.hasPrefix("http") {
            let code = String(text[..<at])
            guard InviteLink.isCode(code) else { return (nil, nil) }
            return (NetworkMessages.host(from: String(text[text.index(after: at)...])), code)
        }
        return (NetworkMessages.host(from: text), nil)
    }

    // MARK: Reading

    var isStale: Bool { lastRead.map { Date.now.timeIntervalSince($0) > Self.pollInterval } ?? true }
    /// When the feed showing was read: this launch's last read, or before it, the kept feed's.
    var feedReadAt: Date? { lastRead ?? keptReadAt }

    /// Reads the selected network's feed, members, name, and activity. A read already under way for it
    /// is awaited rather than skipped or repeated. The read is its own task, so a caller that goes away,
    /// such as the poll restarting when the app comes forward, doesn't stop it halfway.
    func refresh() async {
        guard let host = selectedHost, let title = selected?.title, selected?.status == .approved else { return }
        if let reading, reading.host == host {
            await reading.task.value
            return
        }
        let task = Task { await read(host, title: title) }
        reading = (host, task)
        loading = true
        readStarted = .now
        await task.value
        guard reading?.task == task else { return }
        reading = nil
        loading = false
        readStarted = nil
    }

    private func read(_ host: String, title: String) async {
        let started = Date.now
        do {
            // Members and the network's name change rarely, and each read counts against a member's reads
            // a minute, so they're read every few minutes, or when someone not in the list shows up: an
            // author, or someone who just joined, so they can be @mentioned before they post.
            let slow = slowReadAt.map { Date.now.timeIntervalSince($0) >= Self.slowPollInterval } ?? true
            let known = Set(members.map(\.fid)).union(lookedUp)
            let storiesBefore = storiesOn
            let storiesHere = NetworkStories.available
            let asksInbox = selected?.isAdmin == true && Platform.showsInboxInActivity
            let previousFeed = appliedFeeds[host]
            let previousActivity = appliedActivities[host]
            let previousStories = appliedStories[host]
            let (nextFeed, nextActivity, (inbox, browsers, joins), info, fetched, storyRead, wantsStories) = try await signedIn(host) { client in
                async let page = Self.readFeed(client)
                // What Activity shows, likes too, so the tab can show it at once and its own read of the
                // same address comes back a 304. Likes never reach the dot or the count (`note`).
                async let activity = client.activityPageTagged(likes: Platform.showsLikesInActivity, quotes: Platform.showsQuotesInActivity,
                                                               stories: storiesHere && storiesBefore, inbox: asksInbox,
                                                               browsers: Platform.showsBrowsersInActivity, joins: Platform.showsJoinsInActivity)
                async let infoTask: NetworkInfo? = slow ? try await client.info() : nil
                async let membersTask: [NetworkMember]? = slow ? try await client.members() : nil
                // Stories beside the feed, where they show. One that fails leaves the row as it was.
                async let eagerStories = storiesHere && storiesBefore
                    ? await Self.readStories(client, previous: previousStories) : nil

                let info = try await infoTask
                let wantsStories = storiesHere && (info.map { $0.stories == true } ?? storiesBefore)
                let earlyStories = await eagerStories
                let stories: (people: [NetworkStoryPerson], applied: AppliedStories)?
                if !wantsStories {
                    stories = nil
                } else if storiesBefore {
                    stories = earlyStories
                } else {
                    stories = await Self.readStories(client, previous: previousStories)
                }
                let members = try await membersTask
                let read = try await page
                let answer = try await activity

                let feedSame = previousFeed.map {
                    !$0.hasUnchecked && ((read.etag != nil && read.etag == $0.etag) || read.value.threads == $0.raw)
                } ?? false
                let activitySame = previousActivity.map {
                    !$0.hasUnchecked && ((answer.etag != nil && answer.etag == $0.etag) || answer.value.items == $0.raw)
                } ?? false

                let appliedFeed: AppliedFeed
                let appliedActivity: AppliedActivity
                if feedSame, activitySame, let previousFeed, let previousActivity {
                    appliedFeed = previousFeed
                    appliedActivity = previousActivity
                } else {
                    let verified = await Self.checked(read.value.threads, answer.value.items, client)
                    appliedFeed = AppliedFeed(etag: read.etag, raw: read.value.threads, checked: verified.threads,
                                              hasUnchecked: verified.hasUnchecked)
                    appliedActivity = AppliedActivity(etag: answer.etag, raw: answer.value.items, checked: verified.items,
                                                      hasUnchecked: verified.hasUnchecked)
                }
                return (appliedFeed, appliedActivity,
                        (answer.value.inbox, answer.value.browsers, answer.value.joins),
                        info, members, stories, wantsStories)
            }
            let feed = nextFeed.checked
            let activity = nextActivity.checked
            var members = fetched
            let feedPosts = NetworkThread.posts(in: feed)
            let people = Set(feedPosts.map(\.fid) + joins.map(\.fid)
                             + activity.flatMap { [$0.post.fid] + ($0.parent.map { [$0.fid] } ?? []) })
            if members == nil, !people.isSubset(of: known) {
                members = try await signedIn(host) { try await $0.members() }
            }
            // Before anything that stops for a network no longer on screen, so hearing it left is never lost.
            if let left = info?.leftFarcaster { recordLeft(host, at: left) }
            appliedFeeds[host] = nextFeed
            appliedActivities[host] = nextActivity
            if !wantsStories {
                appliedStories[host] = nil
            } else if let storyRead {
                appliedStories[host] = storyRead.applied
            }
            LaunchLog.read(host: host, name: title, .done, "\(Int(Date.now.timeIntervalSince(started) * 1000)) ms")
            guard host == selectedHost else { return }
            CastImages.feedRead()
            let threadsChanged = threads != feed
            if threadsChanged { threads = feed }
            let joinsChanged = self.joins != joins
            if joinsChanged { self.joins = joins }
            var membersChanged = false
            if let members {
                if self.members != members {
                    self.members = members
                    membersChanged = true
                }
                // Someone who left still has posts here. Looked up once, they don't cause another read.
                lookedUp = people.subtracting(members.map(\.fid))
            }
            let activityChanged = keptActivity != activity
            if activityChanged { keptActivity = activity }
            if self.inbox != inbox { self.inbox = inbox }
            if self.browsers != browsers { self.browsers = browsers }
            if slow { slowReadAt = .now }
            if let info, storiesOn != (info.stories == true) { storiesOn = info.stories == true }
            if let info, lobbyOn != (info.lobby == true) { lobbyOn = info.lobby == true }
            if let info, lobbyLiveOn != (info.lobbyLive == true) { lobbyLiveOn = info.lobbyLive == true }
            if !showsStories {
                if !stories.isEmpty { stories = [] }
            } else if let storyPeople = storyRead?.people {
                takeStories(storyPeople)
            }
            lastRead = .now
            saveKept(host, changed: threadsChanged || joinsChanged || membersChanged || activityChanged)
            reached()
            note(host, posts: feedPosts, activity: activity.filter { !$0.isLike }, inbox: inbox, browsers: browsers,
                 fid: info?.you.fid ?? selected?.fid ?? 0)
            if let info {
                if you != info.you { you = info.you }
                if retention != info.retention { retention = info.retention }
                if maxPictures != info.maxPictures { maxPictures = info.maxPictures }
                let nextFeedback = info.feedback ?? false
                if feedback != nextFeedback { feedback = nextFeedback }
                if passkeyNudge != info.passkeyNudge { passkeyNudge = info.passkeyNudge }
                if leavesFarcaster != info.leavesFarcaster { leavesFarcaster = info.leavesFarcaster }
                let name = NetworkMembership.acceptedName(info.name, host: host, others: memberships)
                let screenshots = ScreenshotRule(said: info.screenshots)
                if var membership = selected,
                   membership.name != name || membership.isAdmin != (info.you.role == "admin") || membership.icon != info.icon
                    || membership.screenshots != screenshots {
                    membership.name = name
                    membership.isAdmin = info.you.role == "admin"
                    membership.icon = info.icon
                    membership.screenshots = screenshots
                    _ = try? update(membership)
                }
            }
        } catch is CancellationError {
            LaunchLog.read(host: host, name: title, .cancelled, "Stopped before it finished")
            return
        } catch {
            LaunchLog.read(host: host, name: title, Task.isCancelled ? .cancelled : .failed, error.localizedDescription)
            guard host == selectedHost else { return }
            failed(error, started: started)
        }
    }

    /// The feed as this platform shows it: iPhone one conversation a stack, the Mac each post and reply
    /// its own, as before. The Mac's development is on hold, so it keeps the read it was tested with.
    nonisolated private static func readFeed(_ client: NetworkClient) async throws -> NetworkClient.Tagged<NetworkFeedPage> {
        try await client.threadsTagged()
    }

    /// The feed and activity without posts that don't check out against their authors' signatures and
    /// keys (NetworkSignatures). iPhone only: the Mac's development is on hold, so it shows what it's sent.
    nonisolated private static func checked(_ threads: [NetworkThread], _ items: [NetworkActivity.Item],
                                _ client: NetworkClient) async -> (threads: [NetworkThread], items: [NetworkActivity.Item], hasUnchecked: Bool) {
        // Every copy, not one per hash: a copy that doesn't check out hides them all.
        let posts = threads.flatMap { [$0.post] + $0.replies } + items.flatMap { [$0.post] + ($0.parent.map { [$0] } ?? []) }
        guard !posts.isEmpty else { return (threads, items, false) }
        let check = await NetworkSignatures.shared.check(posts, client: client)
        return (check.shown(threads), check.kept(items), !check.unchecked.isEmpty)
    }

    /// For Debug's checks: `work` signed in to `host`, as the app's own reads are.
    func withClient<Result: Sendable>(_ host: String, _ work: @Sendable (NetworkClient) async throws -> Result) async throws -> Result {
        try await signedIn(host, work)
    }

    /// Reads the feed alone, after a post, like, or delete of yours, which change nothing else here.
    /// One read where `refresh` makes four, since a network allows each member only so many a minute.
    private func refreshFeed() async {
        guard let host = selectedHost, let membership = selected, membership.status == .approved else { return }
        let started = Date.now
        let previousFeed = appliedFeeds[host]
        do {
            let nextFeed = try await signedIn(host) { client -> AppliedFeed in
                let read = try await Self.readFeed(client)
                if let previousFeed, !previousFeed.hasUnchecked,
                   (read.etag != nil && read.etag == previousFeed.etag) || read.value.threads == previousFeed.raw {
                    return previousFeed
                }
                let verified = await Self.checked(read.value.threads, [], client)
                return AppliedFeed(etag: read.etag, raw: read.value.threads, checked: verified.threads,
                                   hasUnchecked: verified.hasUnchecked)
            }
            appliedFeeds[host] = nextFeed
            guard host == selectedHost else { return }
            CastImages.feedRead()
            let feed = nextFeed.checked
            if threads != feed {
                threads = feed
                saveKept(host)
            }
            reached()
            note(host, posts: posts, fid: membership.fid)
        } catch is CancellationError {
            return
        } catch {
            guard host == selectedHost else { return }
            failed(error, started: started)
        }
    }

    /// A read got through, so whatever was wrong is over.
    private func reached() {
        outage = NetworkOutage()
        retry?.cancel()
        retry = nil
        if problem != nil { problem = nil }
        if problemEnds != nil { problemEnds = nil }
    }

    /// A read failed. What the network itself said shows at once. Not reaching it shows only once reads
    /// have kept failing for a few seconds; until then the posts stay as they are and it tries again soon.
    private func failed(_ error: any Error, started: Date) {
        guard error as? NetworkError == .unreachable else {
            outage = NetworkOutage()
            problem = error.localizedDescription
            let dailyLimit = if case .dailyLimit = error as? NetworkError { true } else { (error as? NetworkRefusal)?.isDailyLimit == true }
            problemEnds = dailyLimit ? NetworkError.dailyLimitEnds() : nil
            return
        }
        if outage.failed(started: started) {
            problem = error.localizedDescription
            problemEnds = nil
        } else if retry == nil {
            retry = Task { [weak self] in
                do { try await Task.sleep(for: NetworkOutage.retryAfter) } catch { return }
                self?.retry = nil
                await self?.refresh()
            }
        }
    }

    /// A post and its replies. On iPhone, one that doesn't check out is hidden in its place (NetworkSignatures).
    func thread(_ hash: String) async throws -> (post: NetworkPost, replies: [NetworkPost]) {
        try await signedIn { client in
            let thread = try await client.thread(hash)
            let check = await NetworkSignatures.shared.check([thread.post] + thread.replies, client: client)
            return (check.shown(thread.post), check.shown(thread.replies))
        }
    }

    /// Activity's list, which marks it seen. iPhone's has likes in it too, which are seen by their own
    /// time and leave the newest reply or mention, and so the tab's dot and count, as they were. With it
    /// on iPhone come an admin's errors and feedback (`inbox`) and the account's browsers (`browsers`).
    func activity() async throws -> [NetworkActivity.Item] {
        let host = selectedHost
        var joinsChanged = false
        var membersChanged = false
        let stories = showsStories
        let asksInbox = selected?.isAdmin == true && Platform.showsInboxInActivity
        let previousActivity = host.flatMap { appliedActivities[$0] }
        let (nextActivity, inbox, browsers, joins) = try await signedIn { client -> (AppliedActivity, [NetworkInboxItem], [NetworkBrowserNote], [NetworkJoin]) in
            let page = try await client.activityPageTagged(likes: true, quotes: true, stories: stories, inbox: asksInbox,
                                                           browsers: Platform.showsBrowsersInActivity, joins: Platform.showsJoinsInActivity)
            if let previousActivity, !previousActivity.hasUnchecked,
               (page.etag != nil && page.etag == previousActivity.etag) || page.value.items == previousActivity.raw {
                return (previousActivity, page.value.inbox, page.value.browsers, page.value.joins)
            }
            let verified = await Self.checked([], page.value.items, client)
            let applied = AppliedActivity(etag: page.etag, raw: page.value.items, checked: verified.items,
                                          hasUnchecked: verified.hasUnchecked)
            return (applied, page.value.inbox, page.value.browsers, page.value.joins)
        }
        let items = nextActivity.checked
        if let host { appliedActivities[host] = nextActivity }
        if host == selectedHost {
            if self.inbox != inbox { self.inbox = inbox }
            if self.browsers != browsers { self.browsers = browsers }
            if self.joins != joins {
                self.joins = joins
                joinsChanged = true
            }
        }
        // Someone who joined since the members were read: read them again, as the poll does, so their
        // card and @mentions know them. One that fails waits for the poll.
        let known = Set(members.map(\.fid)).union(lookedUp)
        if let host, host == selectedHost, !Set(joins.map(\.fid)).isSubset(of: known),
           let fetched = try? await signedIn(host, { try await $0.members() }), host == selectedHost {
            if members != fetched {
                members = fetched
                membersChanged = true
            }
            lookedUp.formUnion(Set(joins.map(\.fid)).subtracting(fetched.map(\.fid)))
        }
        if let host = selectedHost {
            // Zero once Activity has shown no likes, so the first like after that is new. Joins the same way.
            let nextLikes = max(seenLikes[host] ?? 0, items.filter(\.isLike).map(\.when).max() ?? 0)
            if seenLikes[host] != nextLikes {
                seenLikes[host] = nextLikes
                UserDefaults.standard.set(seenLikes, forKey: Self.seenLikesKey)
            }
            let nextJoins = max(seenJoins[host] ?? 0, joins.first?.time ?? 0)
            if seenJoins[host] != nextJoins {
                seenJoins[host] = nextJoins
                UserDefaults.standard.set(seenJoins, forKey: Self.seenJoinsKey)
            }
        }
        if let host, host == selectedHost {
            let activityChanged = keptActivity != items
            if activityChanged { keptActivity = items }
            if activityChanged || joinsChanged || membersChanged {
                saveKept(host)
            }
        }
        if let host = selectedHost,
           let newest = [items.first(where: { !$0.isLike })?.post.time, inbox.first?.time, browsers.first?.added].compactMap({ $0 }).max() {
            let updated = max(newestActivity[host] ?? 0, newest)
            if newestActivity[host] != updated { newestActivity[host] = updated }
        }
        markActivitySeen()
        return items
    }

    /// Keeps the network showing on disk as it is now: its feed, Activity, and members (KeptNetwork). When
    /// nothing `changed`, only once its saved read time is more than `keptReadStale` old, so offline the
    /// app still says how recent its posts are, without a write each minute.
    private func saveKept(_ host: String, changed: Bool = true) {
        guard host == selectedHost else { return }
        let read = feedReadAt
        if !changed {
            guard let read else { return }
            if let saved = keptReadSaved[host], read.timeIntervalSince(saved) < Self.keptReadStale { return }
        }
        keptReadSaved[host] = read
        KeptNetwork.shared.saveAsync(.init(items: keptActivity, members: members, threads: threads, joins: joins, read: read),
                                     for: host)
    }

    /// The read time each network's kept copy last saved, and how old it gets before a read with nothing
    /// new saves it again.
    @ObservationIgnored private var keptReadSaved: [String: Date] = [:]
    private static let keptReadStale: TimeInterval = 5 * 60

    /// A network as last kept, shown until its first read: Home's feed, Activity, and the members their
    /// rows name. None for no network.
    private func takeKept(_ host: String?) {
        let kept = host.map(KeptNetwork.shared.load) ?? KeptNetwork.Kept()
        threads = kept.shownThreads
        joins = kept.joins
        keptActivity = kept.items
        members = kept.members
        keptReadAt = kept.read
    }

    func member(fid: UInt64) -> NetworkMember? {
        _ = members.count
        return memberByFID[fid]
    }

    /// How a member shows: @username, or !fid without one. Feedback (FID 0) is always `feedback`.
    func handle(for fid: UInt64) -> String {
        if fid == MentionSuggestions.feedbackFID { return MentionSuggestions.feedbackSuggestion.handle }
        return member(fid: fid)?.handle ?? "!\(fid)"
    }

    /// How someone a network named shows, such as a liker: as a member shows, or by the name the
    /// network sent for someone not in the list.
    func handle(for fid: UInt64, named username: String) -> String {
        if fid == MentionSuggestions.feedbackFID { return MentionSuggestions.feedbackSuggestion.handle }
        return member(fid: fid)?.handle ?? (username.isEmpty ? "!\(fid)" : username)
    }

    var ownFID: UInt64? { selected?.fid }

    /// The members an @name typed for `host` could be, after the @. None unless `host` is the network
    /// showing, whose members these are. In a reply, whom it answers comes first, then the rest of
    /// `conversation`, then people you've talked with. With feedback on, @feedback comes before them
    /// when the @name `startsPost`.
    func mentionSuggestions(matching name: String, for host: String, conversation: [NetworkPost] = [],
                            answering: UInt64? = nil, startsPost: Bool) -> [NetworkMember] {
        guard host == selectedHost, let you = memberships.first(where: { $0.host == host })?.fid else { return [] }
        return MentionSuggestions.members(matching: name, in: members, you: you,
                                          talkedWith: MentionSuggestions.talkedWith(in: posts, you: you),
                                          inConversation: MentionSuggestions.inConversation(conversation, answering: answering, you: you),
                                          feedback: feedback && startsPost)
    }

    /// A post in the shape the feed's rows take. `underCards`: its link cards show under it
    /// (`linkCards`), so a card's link at the end of the text is left out, as on X and the web. Without
    /// them, as in Activity, the link in the text is all there is, and stays.
    func cast(for post: NetworkPost, underCards: Bool = false) -> FeedCast {
        _ = members.count
        let host = selectedHost
        let key = CastCacheKey(hash: post.hash, fid: post.fid, time: post.time, text: post.text,
                               embeds: post.embeds, mentions: post.mentions, underCards: underCards)
        if let cached = castCache[key] { return cached }
        let quoted = quotedEmbed(of: post)
        let carded = underCards ? linkCards(for: post).map(\.url.absoluteString) : []
        // A quoted post's link at the end of the text is said by its card (design/quote-posts-plan.md),
        // and so is a page's. Again while either took one, for a post that ends with both.
        var shown = post.text
        var before: String
        repeat {
            before = shown
            if let quoted, let host { shown = QuoteLinks.trimmingTrailing(hash: quoted.hash, host: host, from: shown) }
            shown = LinkPreview.trimmingTrailing(links: carded, from: shown)
        } while shown != before
        // A link with a preview shows as a card, and one already in the text is a link there, so
        // neither shows again as a line under the text. Nor does the link of the post it quotes.
        let text = post.text.lowercased()
        let links = post.embeds.compactMap { $0.type == "link" && $0.preview == nil && !isQuoteLink($0) ? $0.url : nil }.filter { url in
            let bare = url.replacingOccurrences(of: #"^https?://(www\.)?"#, with: "", options: .regularExpression).lowercased()
            return !text.contains(url.lowercased()) && !text.contains(bare)
        }
        let quote = quoted.map { embed in embed.post.map { self.quote(of: $0) } ?? FeedCast.Quote.gone(hash: embed.hash) }
        let pictures = post.embeds.filter { $0.type == "image" && $0.src != nil }
        let images = pictures.compactMap(\.src)
        let built = FeedCast(hash: post.hash, fid: post.fid, time: post.time, text: shown,
                             links: links.isEmpty ? nil : links, quote: quote,
                             avatar: memberByFID[post.fid]?.avatar,
                             images: images.isEmpty ? nil : images, mediaHost: host,
                             imageRatios: images.isEmpty ? nil : pictures.map { Self.ratio(of: $0) },
                             mentions: post.mentions.isEmpty ? nil
                                 : Dictionary(post.mentions.map { ($0.username.lowercased(), $0.fid) }, uniquingKeysWith: { first, _ in first }))
        if castCache.count >= Self.rowCacheLimit { castCache.removeAll(keepingCapacity: true) }
        castCache[key] = built
        return built
    }

    /// The post a post quotes, by its hash, with what the network sent of it: the network's own quote,
    /// or else a link to a post on this network, which the network sends with that post. A link the
    /// network sent no post for, as from a network before quotes, stays a link.
    func quotedEmbed(of post: NetworkPost) -> (hash: String, post: NetworkPost.Quoted?)? {
        if let embed = post.embeds.first(where: { $0.type == "post" }), let hash = embed.hash ?? embed.post?.hash {
            return (hash.lowercased(), embed.post)
        }
        if let embed = post.embeds.first(where: { isQuoteLink($0) && $0.post != nil }), let quoted = embed.post {
            return (quoted.hash.lowercased(), quoted)
        }
        return nil
    }

    /// A link to a post on the network showing.
    func isQuoteLink(_ embed: NetworkPost.Embed) -> Bool {
        guard embed.type == "link", let host = selectedHost, let link = embed.url.flatMap(URL.init(string:)).flatMap(PostLink.init) else { return false }
        return link.host == host
    }

    /// A quoted post as its card shows it: who, when, what, and its first picture.
    func quote(of quoted: NetworkPost.Quoted) -> FeedCast.Quote {
        quote(hash: quoted.hash, fid: quoted.fid, text: quoted.text, time: quoted.time, embeds: quoted.embeds ?? [])
    }

    /// The same for a whole post, as the composer has one.
    func quote(of post: NetworkPost) -> FeedCast.Quote {
        quote(hash: post.hash, fid: post.fid, text: post.text, time: post.time, embeds: post.embeds)
    }

    private func quote(hash: String, fid: UInt64, text: String, time: Int64?, embeds: [NetworkPost.Embed]) -> FeedCast.Quote {
        FeedCast.Quote(fid: fid, handle: handle(for: fid), text: text, hash: hash.lowercased(), time: time,
                       avatar: member(fid: fid)?.avatar,
                       picture: embeds.first { $0.type == "image" && $0.src != nil }?.src)
    }

    /// The post a link names, to quote: the feed's copy, or else the network's. Nil when it isn't
    /// there, is deleted, or doesn't check out.
    func quotable(_ hash: String) async -> NetworkPost? {
        let hash = hash.lowercased()
        let found: NetworkPost?
        if let copy = posts.first(where: { $0.hash.lowercased() == hash }) {
            found = copy
        } else {
            found = try? await thread(hash).post
        }
        guard let found, !found.deleted, !found.hidden else { return nil }
        return found
    }

    /// A post's first picture, for its Activity row.
    func firstPicture(of post: NetworkPost) -> FeedCast.Picture? {
        cast(for: post).pictures.first
    }

    /// An image's width over its height, or zero when the network didn't say.
    private static func ratio(of embed: NetworkPost.Embed) -> Double {
        guard let width = embed.width, let height = embed.height, width > 0, height > 0 else { return 0 }
        return Double(width) / Double(height)
    }

    /// A link the network has read, for a card under the post.
    struct LinkCard: Identifiable, Hashable {
        let url: URL
        let title: String?
        let description: String?
        /// The page's picture, from the network's own host.
        let image: URL?

        var id: URL { url }
    }

    /// The post's links that have a title, description, or picture. Only HTTPS links open.
    func linkCards(for post: NetworkPost) -> [LinkCard] {
        let host = selectedHost
        guard !post.embeds.isEmpty else { return [] }
        let key = LinkCardsCacheKey(hash: post.hash, embeds: post.embeds)
        if let cached = linkCardsCache[key] { return cached }
        let built: [LinkCard] = post.embeds.compactMap { embed in
            // A link to a post here shows as its quote, never as a card that says only "Fatline".
            guard embed.type == "link", !isQuoteLink(embed), let preview = embed.preview, let link = embed.url,
                  let url = URL(string: link), url.scheme == "https", url.host() != nil else { return nil }
            let image = preview.image.flatMap { image in host.flatMap { FeedCast.networkMediaURL(image, host: $0) } }
            guard preview.title != nil || preview.description != nil || image != nil else { return nil }
            return LinkCard(url: url, title: preview.title, description: preview.description, image: image)
        }
        if linkCardsCache.count >= Self.rowCacheLimit { linkCardsCache.removeAll(keepingCapacity: true) }
        linkCardsCache[key] = built
        return built
    }

    // MARK: Changing

    /// Posts, or replies when `parent` is set, to `host`, the network the composer opened on. Pictures
    /// go up first, as many as the network takes (`maxPictures`), then the post, with the link after
    /// them while there's room for it. Returns once the network has it. If another network is showing
    /// by now, nothing is sent and the draft stays, since its mentions name the members of the network
    /// it was written for. `signed` gets the post as it will read back, with its hash, once it's signed
    /// and before it goes, so a thread can show a reply at once and the network's copy takes its place
    /// without a jump.
    /// `quote` is a post on this network it quotes, after the pictures. Without one, a link in the text
    /// to a post here quotes that post and leaves the text, as the iPhone composer's does as it's pasted
    /// (design/quote-posts-plan.md): so a reply, or the Mac, quotes the same way, with no Quote button.
    func post(to host: String, text: String, link: String? = nil, images: [NetworkImage] = [], quote: NetworkPost? = nil,
              parent: NetworkPost? = nil, signed: ((NetworkPost) -> Void)? = nil) async throws {
        guard let membership = memberships.first(where: { $0.host == host }) else { throw NetworkError.notSignedIn }
        guard host == selectedHost else {
            throw NetworkError.server(status: 0, message: "This post is for \(membership.title). Switch back to it to post.")
        }
        // What the network said before the pictures went up, in case another is chosen meanwhile.
        let networkPictures = maxPictures
        var text = text
        var quote = quote
        if quote == nil, NetworkMessages.hasRoomForLink(pictures: images.count, network: networkPictures),
           let found = QuoteLinks.first(in: text, host: host), let quoted = await quotable(found.link.hash),
           let again = QuoteLinks.first(in: text, host: host), again.link == found.link {
            text = QuoteLinks.removing(again.range, from: text)
            quote = quoted
        }
        let handles = Dictionary(members.map { ($0.username.lowercased(), $0.fid) }, uniquingKeysWith: { first, _ in first })
        // A quote takes a link's place: beside the pictures where links have their own room, or one of
        // two attachments on a network from before that.
        let limit = NetworkMessages.pictureLimit(network: networkPictures, link: quote != nil)
        var embeds = try await upload(Array(images.prefix(limit)), to: membership.host).map(NetworkMessages.Embed.link)
        let pictures = embeds.count
        let quoting = quote.flatMap { NetworkMessages.hasRoomForLink(pictures: pictures, network: networkPictures) ? $0 : nil }
        if let quoting { embeds.append(.post(fid: quoting.fid, hash: quoting.hash)) }
        let linkRoom = NetworkMessages.hasRoomForLink(pictures: embeds.count, network: networkPictures)
            && embeds.count - pictures < NetworkMessages.maxLinks
        let links = link.flatMap { linkRoom ? [$0] : nil } ?? []
        embeds += links.map(NetworkMessages.Embed.link)
        let date = Date.now
        let message = try NetworkMessages.post(fid: membership.fid, text: text, handles: handles, embeds: embeds,
                                               parent: parent.map { ($0.fid, $0.hash) }, key: membership.signingKey, date: date)
        // The quote shows on a reply at once, as the network will send it.
        let shownQuote = quoting.map { quoted in
            NetworkPost.Embed(type: "post", hash: quoted.hash,
                              post: NetworkPost.Quoted(hash: quoted.hash, fid: quoted.fid, text: quoted.text, time: quoted.time,
                                                       mentions: quoted.mentions, embeds: quoted.embeds.filter { $0.type == "image" },
                                                       message: quoted.message))
        }
        // Its mentions as the network will send them, each member once, so each @username links before
        // the network's copy is in.
        var named = Set<UInt64>()
        let mentions = CastMentions(draft: text, handles: handles).fids.filter { named.insert($0).inserted }.compactMap { fid in
            memberByFID[fid].map { NetworkPost.Mention(fid: fid, username: $0.username) }
        }
        let sent = NetworkPost(hash: message.hash, fid: membership.fid, time: Int64(date.timeIntervalSince1970), text: text,
                               mentions: mentions, parent: parent?.hash, parentFid: parent?.fid, root: parent?.conversation,
                               embeds: shownQuote.map { [$0] } ?? [],
                               replies: 0, likes: 0, liked: false, deleted: false)
        signed?(sent)
        // Its stack goes to the top of the feed now, and the network's copy takes its place on the next read.
        if let parent { threads = NetworkThread.adding(sent, to: parent, in: threads) }
        // The network it was signed for, even if another was chosen while pictures went up. With a
        // link, this app reads the page itself and the network reads nothing.
        try await signedIn(membership.host) { try await $0.submit(message, readsLinks: !links.isEmpty) }
        // A reply shows in its thread, which is answer enough.
        if parent == nil { toast = "Sent" }
        // The post is in. The composer closes now, and the feed catches up behind it, then again once
        // the link's preview is there. A preview that fails leaves the post as it is.
        Task { await refreshFeed() }
        guard !links.isEmpty else { return }
        let hash = message.hash
        Task {
            _ = try? await signedIn(host) { await NetworkPreviews.send(links: links, hash: hash, client: $0) }
            if host == selectedHost { await refreshFeed() }
        }
    }

    /// Pictures sent at once after the first.
    private static let uploadsAtOnce = 3

    /// Uploads `images` and gives their links in the same order. The first goes alone, so a sign-in the
    /// session needs happens once, then the rest go `uploadsAtOnce` at a time: ten one after another is
    /// slow on a phone's connection. The first that fails stops the rest, and the post isn't sent.
    private func upload(_ images: [NetworkImage], to host: String) async throws -> [String] {
        guard let first = images.first else { return [] }
        let firstLink = try await uploadPicture(first, to: host)
        let rest = Array(images.dropFirst())
        let restLinks = try await withThrowingTaskGroup(of: (Int, String).self, returning: [String].self) { group in
            var links = [String](repeating: "", count: rest.count)
            for (index, image) in rest.enumerated() {
                if index >= Self.uploadsAtOnce, let done = try await group.next() { links[done.0] = done.1 }
                group.addTask {
                    let link = try await self.uploadPicture(image, to: host)
                    return (index, link)
                }
            }
            while let done = try await group.next() { links[done.0] = done.1 }
            return links
        }
        return [firstLink] + restLinks
    }

    private func uploadPicture(_ image: NetworkImage, to host: String) async throws -> String {
        let (data, type) = (image.data, image.type)
        return try await signedIn(host) { try await $0.upload(data, type: type) }.url
    }

    /// Likes the post or takes the like back. `liked` is whether it's liked now, where the screen shows
    /// that before the network does, as the story viewer does.
    func toggleLike(_ post: NetworkPost, liked: Bool? = nil) async {
        guard let membership = selected else { return }
        do {
            let message = try NetworkMessages.like(!(liked ?? post.liked), fid: membership.fid, target: (post.fid, post.hash), key: membership.signingKey)
            try await signedIn(membership.host) { try await $0.submit(message) }
            if post.isStory { await refreshStories() } else { await refreshFeed() }
        } catch is CancellationError {
            return
        } catch {
            problem = error.localizedDescription
        }
    }

    func delete(_ post: NetworkPost) async throws {
        guard let membership = selected else { return }
        let message = try NetworkMessages.removal(fid: membership.fid, target: post.hash, key: membership.signingKey)
        try await signedIn(membership.host) { try await $0.submit(message) }
        toast = "Deleted"
        await refreshFeed()
    }

    func adminLink() async throws -> URL {
        try await signedIn { try await $0.adminLink() }
    }

    /// The one-time link, landing on an error or a feedback copy on the admin pages rather than Requests.
    func adminLink(to item: NetworkInboxItem) async throws -> URL {
        let link = try await adminLink()
        guard var parts = URLComponents(url: link, resolvingAgainstBaseURL: false) else { return link }
        parts.queryItems = (parts.queryItems ?? []) + [URLQueryItem(name: "next", value: item.landing.page)]
        parts.fragment = item.landing.item
        return parts.url ?? link
    }

    /// Tells the selected network's admin about an error a screen shows (NetworkErrorReports).
    func reportShown(_ error: any Error) {
        NetworkErrorReports.shared.report(error, membership: selected)
    }

    func waitingRequests() async throws -> Int {
        try await signedIn { try await $0.waitingRequests() }
    }

    // MARK: Stories

    /// Whether the selected network's stories show here: on iPhone, on a network that takes them.
    var showsStories: Bool { NetworkStories.available && storiesOn }

    /// The row at the top of the feed: you, then people with stories you haven't seen, then the rest,
    /// live ones only. Empty when nobody has a live story.
    var storyRow: [NetworkStoryPerson] {
        guard showsStories else { return [] }
        let live = NetworkStories.live(stories, at: Int64(Date.now.timeIntervalSince1970))
        return NetworkStories.ordered(NetworkStories.markingYours(live, you: ownFID, watched: Set(watchedYours.keys)),
                                      you: ownFID, seen: seenStories)
    }

    /// Your live stories here, oldest first.
    var yourStories: NetworkStoryPerson? { storyRow.first { $0.fid == ownFID } }

    /// Live stories, without any whose signature doesn't check out. Nil when they couldn't be read.
    nonisolated private static func readStories(_ client: NetworkClient,
                                                previous: AppliedStories? = nil) async -> (people: [NetworkStoryPerson], applied: AppliedStories)? {
        guard let tagged = try? await client.storiesTagged() else { return nil }
        if let previous, !previous.hasUnchecked,
           (tagged.etag != nil && tagged.etag == previous.etag) || tagged.value == previous.raw {
            return (previous.checked, previous)
        }
        let all = tagged.value.flatMap(\.stories)
        let check = all.isEmpty ? .none : await NetworkSignatures.shared.check(all, client: client)
        let checked: [NetworkStoryPerson] = tagged.value.compactMap { person in
            var person = person
            person.stories = person.stories.filter { !check.fails($0) }
            return person.stories.isEmpty ? nil : person
        }
        let applied = AppliedStories(etag: tagged.etag, raw: tagged.value, checked: checked, hasUnchecked: !check.unchecked.isEmpty)
        return (checked, applied)
    }

    /// Takes a fresh read, and forgets what was marked seen here once the network says so too.
    private func takeStories(_ people: [NetworkStoryPerson]) {
        if stories != people { stories = people }
        let unseen = Set(people.flatMap(\.stories).filter { !$0.isSeen }.map { $0.hash.lowercased() })
        let nextSeen = seenStories.intersection(unseen)
        if seenStories != nextSeen { seenStories = nextSeen }
    }

    /// Reads stories alone, after one of yours is shared, liked, or deleted.
    func refreshStories() async {
        guard showsStories, let host = selectedHost else { return }
        let previous = appliedStories[host]
        let read = try? await signedIn(host) { await Self.readStories($0, previous: previous) }
        guard let result = read ?? nil else { return }
        appliedStories[host] = result.applied
        guard host == selectedHost else { return }
        takeStories(result.people)
    }

    /// You watched a story: it's seen here at once, then the network hears, for its author's Seen by.
    /// Your own is kept on this iPhone only, so your ring goes back to a hairline; the network hears nothing.
    func markSeen(_ story: NetworkPost) {
        if story.fid == ownFID {
            let hash = story.hash.lowercased()
            guard watchedYours[hash] == nil else { return }
            var kept = NetworkStories.keptWatched(watchedYours, at: Int64(Date.now.timeIntervalSince1970))
            kept[hash] = story.time
            watchedYours = kept
            UserDefaults.standard.set(kept, forKey: Self.watchedYoursKey)
            return
        }
        guard !story.isSeen, seenStories.insert(story.hash.lowercased()).inserted,
              let host = selectedHost else { return }
        let hash = story.hash
        Task { try? await signedIn(host) { try await $0.markSeen(hash) } }
    }

    /// Shares a story to the selected network: the picture goes up first, then the story, signed.
    /// Shares a story, dated `date`. Several from the composer go a second apart, oldest first, so they
    /// show in its order; only the `last` says Shared and reads the row again.
    func postStory(text: String, image: NetworkImage?, date: Date = .now, last: Bool = true) async throws {
        guard showsStories, let membership = selected, membership.status == .approved else { throw NetworkError.notSignedIn }
        let host = membership.host
        var link: String?
        if let image { link = try await uploadPicture(image, to: host) }
        let message = try NetworkMessages.story(fid: membership.fid, text: text, image: link, key: membership.signingKey, date: date)
        try await signedIn(host) { try await $0.submit(message) }
        guard last else { return }
        toast = "Shared"
        if host == selectedHost { await refreshStories() }
    }

    // MARK: Lobby

    /// Whether the selected network's Lobby shows here: on iPhone, with Labs' Lobby on, where the network has one.
    var showsLobby: Bool { NetworkStories.available && labsLobby && lobbyOn }

    /// Reads the Lobby's new lines and who's here. `here` says the room is open, so you count among them.
    /// Quiet when it fails: the next poll tries again.
    func refreshLobby(here: Bool) async {
        guard showsLobby, let host = selectedHost else { return }
        let room = lobby
        let after = room.lastID
        guard let page = try? await signedIn(host, { try await $0.lobby(after: after, here: here) }),
              host == selectedHost, room === lobby else { return }
        room.take(page, now: Int64(Date.now.timeIntervalSince1970))
    }

    /// Keeps the open room fresh while it shows. Where the network has the live room, a socket says when
    /// to read (`liveLobby`). Without one, or while it can't be had, a read every second while people are
    /// talking and every four seconds when it's quiet (`NetworkLobbyRoom.readEvery`). Ends when the task
    /// that runs it is cancelled.
    func keepLobbyFresh() async {
        var lastRead = ContinuousClock.now - .seconds(60)
        var liveAt = ContinuousClock.now
        var wait = NetworkLobby.liveRetry
        while !Task.isCancelled {
            if lobbyLiveOn, let host = selectedHost, ContinuousClock.now >= liveAt {
                // Read first, which counts you here, so the others see you when the room tells them you came.
                await readLobby()
                let opened = ContinuousClock.now
                await liveLobby(host)
                lastRead = .now
                if ContinuousClock.now - opened >= NetworkLobby.liveSteady {
                    wait = NetworkLobby.liveRetry
                    liveAt = .now
                } else {
                    liveAt = .now + wait
                    wait = min(wait * 2, NetworkLobby.liveRetryMost)
                }
                continue
            }
            if ContinuousClock.now - lastRead >= lobby.readEvery(now: Int64(Date.now.timeIntervalSince1970)) {
                lastRead = .now
                await readLobby()
            }
            try? await Task.sleep(for: .milliseconds(250))
        }
    }

    /// Holds the live room open until it closes or fails, or the task is cancelled. Each "new" reads the
    /// room; every 20 seconds a ping keeps the socket up and a read keeps you counted here.
    private func liveLobby(_ host: String) async {
        guard let socket = try? await signedIn(host, { try $0.lobbyLive() }) else { return }
        socket.resume()
        await withTaskCancellationHandler {
            await withTaskGroup(of: Void.self) { group in
                group.addTask {
                    while let message = try? await socket.receive() {
                        if case .string("new") = message { Task { await self.readLobby() } }
                    }
                }
                group.addTask {
                    while !Task.isCancelled {
                        try? await Task.sleep(for: NetworkLobby.liveCheck)
                        guard !Task.isCancelled else { return }
                        try? await socket.send(.string("ping"))
                        await self.readLobby()
                    }
                }
                // The socket closed or failed: stop the pings, and go back to reading.
                await group.next()
                group.cancelAll()
            }
        } onCancel: {
            socket.cancel(with: .goingAway, reason: nil)
        }
        socket.cancel(with: .normalClosure, reason: nil)
    }

    /// Reads the open room, one read at a time: asked again during one, it reads once more after it, so a
    /// burst of "new" costs two reads, not one each.
    private func readLobby() async {
        guard !lobbyReading else {
            lobbyReadAgain = true
            return
        }
        lobbyReading = true
        repeat {
            lobbyReadAgain = false
            await refreshLobby(here: true)
        } while lobbyReadAgain
        lobbyReading = false
    }

    /// Says a line in the selected network's Lobby. It shows at once, marked sending, and lines go to the
    /// network one at a time, in the order they were said, so a quick run of them arrives in order.
    func sayInLobby(_ text: String) {
        guard showsLobby, let fid = selected?.fid else { return }
        lobby.say(text, fid: fid, now: Int64(Date.now.timeIntervalSince1970))
        sendLobbyLines(lobby)
    }

    /// A line that didn't go tries again.
    func retryInLobby(_ id: UUID) {
        lobby.retry(id)
        sendLobbyLines(lobby)
    }

    /// Sends the room's waiting lines, oldest first, one at a time. One that fails is marked and the rest
    /// still go. Stops when the network or the room changes: a new room starts with nothing waiting.
    private func sendLobbyLines(_ room: NetworkLobbyRoom) {
        guard !room.sending, let host = selectedHost else { return }
        room.sending = true
        Task {
            while room === lobby, host == selectedHost, let next = room.nextToSend {
                room.markSending(next.id)
                do {
                    let line = try await signedIn(host) { try await $0.sayInLobby(next.text) }
                    room.sent(next.id, as: line, now: Int64(Date.now.timeIntervalSince1970))
                } catch {
                    room.failed(next.id, error.localizedDescription)
                    Platform.haptic(.problem)
                }
            }
            room.sending = false
        }
    }

    /// Replies to someone's story: a post in the feed that quotes the story, so it carries the story's
    /// mark there (docs/NETWORK.md, Stories), and the story's author hears of it as a reply.
    func replyToStory(_ story: NetworkPost, text: String) async throws {
        guard showsStories, let membership = selected, membership.status == .approved else { throw NetworkError.notSignedIn }
        let handles = Dictionary(members.map { ($0.username.lowercased(), $0.fid) }, uniquingKeysWith: { first, _ in first })
        let message = try NetworkMessages.post(fid: membership.fid, text: text, handles: handles,
                                               embeds: [.post(fid: story.fid, hash: story.hash)], key: membership.signingKey)
        try await signedIn(membership.host) { try await $0.submit(message) }
        toast = "Sent"
        Task { await refreshFeed() }
    }

    /// Deletes one of your stories. It leaves the row here at once.
    func deleteStory(_ story: NetworkPost) async throws {
        guard let membership = selected, story.fid == membership.fid else { return }
        let message = try NetworkMessages.removal(fid: membership.fid, target: story.hash, key: membership.signingKey)
        try await signedIn(membership.host) { try await $0.submit(message) }
        stories = stories.compactMap { person in
            var person = person
            person.stories.removeAll { $0.hash.lowercased() == story.hash.lowercased() }
            return person.stories.isEmpty ? nil : person
        }
        toast = "Deleted"
        await refreshStories()
    }

    /// A page of who liked a post, newest first. Never cached: it follows likes as they come and go.
    func likers(of post: NetworkPost, cursor: String? = nil, limit: Int? = nil) async throws -> NetworkLikers {
        let hash = post.hash
        return try await signedIn { try await $0.likers(of: hash, cursor: cursor, limit: limit) }
    }

    /// Who watched one of your stories, newest first.
    func storyViews(_ story: NetworkPost) async throws -> NetworkStoryViews {
        let hash = story.hash
        return try await signedIn { try await $0.views(of: hash) }
    }

    // MARK: Invites

    /// How long an invite made in the app works.
    static let inviteLifetime: TimeInterval = 7 * 24 * 60 * 60

    /// The selected network's invites that can still let someone in, newest first. Admins only.
    func openInvites() async throws -> [NetworkAdminInvite] {
        let now = Int64(Date.now.timeIntervalSince1970)
        return try await signedIn { try await $0.invites() }.filter { $0.isOpen(at: now) }
    }

    /// A one-use invite, for anyone, that works for 7 days.
    func makeInvite() async throws -> NetworkAdminInvite {
        let expires = Int64(Date.now.addingTimeInterval(Self.inviteLifetime).timeIntervalSince1970)
        return try await signedIn { try await $0.createInvite(expires: expires) }
    }

    func revokeInvite(_ code: String) async throws {
        try await signedIn { try await $0.revokeInvite(code) }
        toast = "Revoked the invite"
    }

    func setMuted(_ fid: UInt64, _ muted: Bool) async throws {
        try await signedIn { try await $0.mute(fid, muted) }
        if let host = selectedHost {
            appliedFeeds[host] = nil
            appliedActivities[host] = nil
        }
        // The list is read every few minutes, so it changes here at once, and the next read brings it again.
        let mark = { if let index = self.members.firstIndex(where: { $0.fid == fid }) { self.members[index].muted = muted } }
        mark()
        slowReadAt = nil
        toast = "\(muted ? "Muted" : "Unmuted") \(handle(for: fid))"
        await refresh()
        // A read already under way when the mute went through can bring the list from before it.
        mark()
    }

    func report(_ post: NetworkPost, note: String) async throws {
        try await signedIn { try await $0.report(post.hash, note: note) }
        toast = "Reported"
    }

    func updateProfile(displayName: String, bio: String) async throws {
        you = try await signedIn { try await $0.updateProfile(displayName: displayName, bio: bio) }
        await refresh()
    }

    /// Uploads a picture for this network.
    func setAvatar(_ image: NetworkImage) async throws {
        guard let host = selectedHost else { return }
        try await setAvatar(image, on: host)
    }

    /// The same for `host`, showing or not, as the first run's picture step does before it shows.
    func setAvatar(_ image: NetworkImage, on host: String) async throws {
        let (data, type) = (image.data, image.type)
        let avatar = try await signedIn(host) { try await $0.upload(data, type: type) }.id
        let member = try await signedIn(host) { try await $0.setAvatar(avatar) }
        guard host == selectedHost else { return }
        you = member
        await refresh()
    }

    // MARK: Post links

    /// A post link that arrived, until its network's screen opens the post. A link to a network this
    /// device isn't in waits here while Add Network runs, with the address filled in.
    private(set) var linkedPost: PostLink?

    /// An invite link that arrived, until Add Network takes it.
    private(set) var linkedInvite: InviteLink?

    /// What a link asks the screens to do.
    enum LinkTarget: Equatable {
        /// Switched to the post's network, which opens it.
        case post
        /// Not a member there: Add Network, with the address or invite filled in.
        case join
        /// An invite to a network this device is already in: switched to it.
        case network
        /// A browser asking to be signed in: the app asks first (`approveBrowser`). Nothing has changed.
        case browser(BrowserLink)
    }

    /// Takes a post's link, an invite's, or a browser's: `fatline://open`, `https://<host>/p/<hash>`,
    /// `fatline://join`, `https://<host>/i/<code>`, or `https://<host>/w/<key>`.
    func open(_ url: URL) -> LinkTarget? {
        if let invite = InviteLink(url) {
            if memberships.contains(where: { $0.host == invite.host && $0.status == .approved }) {
                select(invite.host)
                return .network
            }
            linkedInvite = invite
            return .join
        }
        if let browser = BrowserLink(url) { return .browser(browser) }
        guard let link = PostLink(url) else { return nil }
        linkedPost = link
        guard memberships.contains(where: { $0.host == link.host }) else { return .join }
        select(link.host)
        return .post
    }

    /// The post a link asked for, when `host`'s screen is the one showing. It stays until
    /// `linkedPostOpened`, so a screen that goes away midway leaves it for the next.
    func linkedPost(in host: String) -> PostLink? {
        linkedPost?.host == host ? linkedPost : nil
    }

    /// The link's post showed, or turned out not to be there.
    func linkedPostOpened(_ link: PostLink) {
        if linkedPost == link { linkedPost = nil }
    }

    /// The invite a link brought, for Add Network to fill in. Taking it clears it, so it fills in once.
    func takeLinkedInvite() -> InviteLink? {
        defer { linkedInvite = nil }
        return linkedInvite
    }

    /// Add Network closed. A link to a network that still isn't joined is dropped, so it doesn't open
    /// later by surprise.
    func addNetworkClosed() {
        linkedInvite = nil
        guard let link = linkedPost, !memberships.contains(where: { $0.host == link.host }) else { return }
        linkedPost = nil
    }

    /// The post a link opens: the post itself, or for a reply, the post it answers, as the feed does.
    func linkedThread(_ hash: String) async throws -> NetworkPost {
        let post = try await thread(hash).post
        guard let parent = post.parent else { return post }
        return try await thread(parent).post
    }

    // MARK: Browsers

    /// The membership a browser's link would be approved under, or why this device can't approve it.
    func membership(for link: BrowserLink) -> Result<NetworkMembership, BrowserLink.Problem> {
        link.membership(in: memberships, device: device)
    }

    /// What approves this device's network keys on a membership's network: its own key, or the
    /// Farcaster device key when that's the account's.
    func signer(for membership: NetworkMembership) -> NetworkDeviceSigner? {
        if let own = membership.ownSigner { return own }
        guard let device, device.fid == membership.fid else { return nil }
        return device.signer
    }

    /// Approves a browser's key for this account on the link's network, once the person has said so.
    /// Returns where the account stands there: the browser is in, or waits for the admin as this
    /// device does.
    func approveBrowser(_ link: BrowserLink) async throws -> NetworkMembership.Status {
        let membership = try membership(for: link).get()
        guard let signer = signer(for: membership) else { throw BrowserLink.Problem.notMember }
        let status = try await NetworkClient.approveBrowser(link, signer: signer)
        // An invite in the link, or the admin, let this account in meanwhile: this device signs in too.
        if status == .approved, membership.status == .pending { await checkAgain(link.host) }
        return status
    }

    /// Signs a browser out of this account on the selected network for good, from its line in Activity.
    /// Activity's next read has it as signed out.
    func signOut(_ browser: NetworkBrowserNote) async throws {
        try await signedIn { try await $0.endKey(browser.key) }
    }

    /// The address that opens a post, for sharing with other members.
    func link(for post: NetworkPost) -> URL? {
        guard let host = selectedHost else { return nil }
        return NetworkMessages.origin(host).appending(path: "p/\(post.hash)")
    }

    func leave() async throws {
        guard let membership = selected else { return }
        try await signedIn(membership.host) { try await $0.leave() }
        // Leaving ended every session there already.
        remove(membership.host)
    }

    /// Forgets every network and this device's key, so the next network asks for a recovery phrase,
    /// perhaps another account's. Each network's session ends, but the networks still list this
    /// device until someone leaves them.
    func forgetEverything() {
        if let push { Task { await pushWork { _ in await push.stopAll() } } }
        for membership in memberships { networkGone?(membership.host) }
        Self.endSessions(memberships)
        Self.forgetAll()
        appliedFeeds.removeAll()
        appliedActivities.removeAll()
        appliedStories.removeAll()
        device = nil
        memberships = []
        for host in pendingHosts { entries.finished(host) }
        pendingHosts = []
        forgetSeen()
        select(nil)
    }

    private static func forgetAll() {
        try? NetworkKeychain.memberships.remove()
        try? NetworkKeychain.device.remove()
        try? NetworkPendingStore.keychainValue.remove()
        NetworkCheckedKeys.shared.forgetAll()
        KeptNetwork.shared.forgetAll()
        for key in [selectedKey, seenPostsKey, seenActivityKey, seenLikesKey, seenJoinsKey, welcomedKey, notificationsAskedKey, firstPostTipKey, watchedYoursKey, passkeyAskedKey, passkeyNudgesShownKey, leftFarcasterShownKey] { UserDefaults.standard.removeObject(forKey: key) }
    }

    /// What was seen in one network, or in all of them, so joining again shows no dots, as joining does.
    private func forgetSeen(_ host: String? = nil) {
        for keyPath in [\NetworkModel.newestPost, \.newestActivity, \.seenPosts, \.seenActivity, \.seenLikes, \.seenJoins] {
            if let host { self[keyPath: keyPath][host] = nil } else { self[keyPath: keyPath] = [:] }
        }
        if let host { unseenActivity[host] = nil } else { unseenActivity = [:] }
        UserDefaults.standard.set(seenPosts, forKey: Self.seenPostsKey)
        UserDefaults.standard.set(seenActivity, forKey: Self.seenActivityKey)
        UserDefaults.standard.set(seenLikes, forKey: Self.seenLikesKey)
        UserDefaults.standard.set(seenJoins, forKey: Self.seenJoinsKey)
    }

    /// Takes a network off this device, for one that refused or is gone. Its session ends, but the
    /// network still lists this device.
    func forget(_ host: String) {
        Self.endSessions(memberships.filter { $0.host == host })
        remove(host)
    }

    private func remove(_ host: String) {
        // Leaving or forgetting ended the session there, which took its handle off the network too.
        if let push { Task { await pushWork { _ in await push.stop(host, tellNetwork: false) } } }
        networkGone?(host)
        appliedFeeds[host] = nil
        appliedActivities[host] = nil
        appliedStories[host] = nil
        memberships.removeAll { $0.host == host }
        try? NetworkKeychain.memberships.save(memberships)
        forgetSeen(host)
        KeptNetwork.shared.forget(host)
        if selectedHost == host { select(memberships.first?.host) }
    }

    /// Ends these memberships' sessions on their networks, without waiting and whatever the answer,
    /// since they're being forgotten anyway. The tokens stop working even if a copy of one survives.
    private static func endSessions(_ ending: [NetworkMembership]) {
        for membership in ending where membership.token != nil {
            Task { try? await NetworkClient(membership: membership).endSession() }
        }
    }

    // MARK: Notifications

    /// Keeps each network told where this device hears from it. Only iPhone starts one so far.
    @ObservationIgnored private(set) var push: PushRegistrar?
    /// The device token iOS gave this launch.
    @ObservationIgnored private var pushToken: Data?
    /// iOS lets Fatline's notifications show. Until it does, no network is told anything.
    @ObservationIgnored private(set) var pushAllowed = false
    /// Push work runs one call at a time, so two never save over each other's targets.
    @ObservationIgnored private var pushQueue: Task<Void, Never>?
    /// A network left or forgotten on this device, for the badge.
    @ObservationIgnored var networkGone: ((String) -> Void)?
    /// The thread on screen, whose notifications don't show while it's open.
    @ObservationIgnored var threadOnScreen: (host: String, hash: String)?

    func startPush(store: PushRegistrar.Store) {
        push = PushRegistrar(store: store) { [weak self] host, call in
            guard let self else { return }
            try await self.withClient(host) { client in
                switch call {
                case .set(let target): try await client.setPush(target)
                case .remove: try await client.removePush()
                }
            }
        }
    }

    /// What iOS said this launch: the device token, and whether notifications may show. Either
    /// changing tells the networks.
    func pushReady(token: Data?, allowed: Bool) async {
        let changed = (token != nil && token != pushToken) || allowed != pushAllowed
        if let token { pushToken = token }
        pushAllowed = allowed
        if changed { await syncPush() }
    }

    /// Every network told where this device hears from it, as each launch does.
    func syncPush() async {
        await pushWork { model in
            guard let push = model.push, let token = model.pushToken, model.pushAllowed else { return }
            await push.sync(token: token, networks: model.memberships)
        }
    }

    func pushChoices(for host: String) -> PushChoices {
        memberships.first { $0.host == host }?.pushChoices ?? PushChoices()
    }

    /// New choices for one network, kept with it and told to the network. A network that can't be
    /// told keeps the choices it had.
    func setPushChoices(_ choices: PushChoices, for host: String) async throws {
        guard let saved = memberships.first(where: { $0.host == host }) else { return }
        var membership = saved
        membership.pushChoices = choices
        guard try update(membership) else { return }
        guard let push, pushAllowed, membership.status == .approved else { return }
        let failure: (any Error)?? = await pushWork { model in
            do {
                try await push.apply(membership, token: model.pushToken)
                return nil
            } catch {
                return error
            }
        }
        if let failure = failure ?? nil {
            if var current = memberships.first(where: { $0.host == host }) {
                current.pushChoices = saved.pushChoices
                _ = try? update(current)
            }
            throw failure
        }
    }

    /// After iOS's ask, for a request that's waiting: the join again with a handle, so the network
    /// can say "You're in." when it lets you in.
    func pushForWaiting(_ host: String) async {
        guard let push, let token = pushToken, pushAllowed,
              let membership = memberships.first(where: { $0.host == host && $0.status == .pending }),
              let signer = signer(for: membership),
              !push.targets.contains(where: { $0.host == host }),
              let target = try? await push.prepare(host: host, name: membership.title, token: token) else { return }
        if (try? await NetworkClient.addPush(target, to: membership, signer: signer)) == true {
            await pushWork { _ in try? push.keep(target) }
        } else {
            await push.discard(target)
        }
    }

    /// For Debug's test notification: whether iOS gave this launch a device token.
    var hasPushToken: Bool { pushToken != nil }

    /// For Debug's test notification: makes sure `host` has where this device hears from it, as each
    /// launch does, with a new handle if the relay forgot the old one. Answers the level it hears at.
    func ensurePush(_ host: String) async throws -> PushChoices.Level {
        guard let push else { throw PushTestProblem.noKeys }
        guard let membership = memberships.first(where: { $0.host == host }), membership.status == .approved else { throw PushTestProblem.notIn }
        let choices = membership.pushChoices ?? PushChoices()
        guard choices.hearsAnything(admin: membership.isAdmin) else { throw PushTestProblem.off }
        guard let token = pushToken else { throw PushRegistrar.Problem.noToken }
        let failure: (any Error)?? = await pushWork { _ in
            do {
                try await push.apply(membership, token: token, refresh: true)
                return nil
            } catch {
                return error
            }
        }
        if let failure = failure ?? nil { throw failure }
        return choices.level
    }

    /// Runs `work` after any push work before it.
    @discardableResult
    private func pushWork<Value: Sendable>(_ work: @escaping @MainActor (NetworkModel) async -> Value) async -> Value? {
        let previous = pushQueue
        let task = Task<Value?, Never> { [weak self] in
            await previous?.value
            guard let self else { return nil }
            return await work(self)
        }
        pushQueue = Task { _ = await task.value }
        return await task.value
    }

    // MARK: Opening from a notification

    /// A tapped notification's screen, in its network.
    struct NotificationOpening: Equatable, Hashable, Sendable {
        let host: String
        let target: PushTap.Target
    }

    /// The screen a tapped notification asked for, until its network's screen opens it.
    private(set) var notificationOpening: NotificationOpening?

    /// Shows the notification's network and asks its screen to open the right place. False when this
    /// device isn't in that network any more.
    @discardableResult
    func open(_ tap: PushTap) -> Bool {
        guard let membership = memberships.first(where: { $0.host == tap.host }) else { return false }
        select(tap.host)
        notificationOpening = NotificationOpening(host: tap.host, target: tap.target)
        // "You're in." arrived before this device asked again.
        if membership.status == .pending { Task { await checkAgain(tap.host) } }
        return true
    }

    func notificationOpening(in host: String) -> NotificationOpening? {
        notificationOpening?.host == host ? notificationOpening : nil
    }

    func notificationOpened(_ opening: NotificationOpening) {
        if notificationOpening == opening { notificationOpening = nil }
    }

    /// Whether a notification is about the thread on screen, so it needn't show.
    func isShowing(_ tap: PushTap) -> Bool {
        guard let thread = tap.thread, let showing = threadOnScreen else { return false }
        return showing.host == tap.host && showing.hash == thread && selectedHost == tap.host
    }

    // MARK: Plumbing

    /// Adds a membership, or replaces one for the same host. Only joining adds.
    private func add(_ membership: NetworkMembership) throws {
        var membership = membership
        // Joining a network that has already left Farcaster: nothing changed for this member, so there's
        // nothing to tell them.
        let joinedLeft = membership.leftFarcaster == nil ? leftHeard[membership.host] : nil
        if let joinedLeft { membership.leftFarcaster = joinedLeft }
        let next = try Self.adding(membership, to: memberships)
        // Saved before it's shown, so a Keychain that won't take it leaves nothing half done.
        try NetworkKeychain.memberships.save(next)
        memberships = next
        if joinedLeft != nil { leftFarcasterSeen(membership.host) }
        // With no network showing, the first one added shows: there's no other screen to be on.
        if selectedHost == nil { select(membership.host) }
    }

    /// The memberships with `membership` added, or in place of one for its host that isn't in: waiting,
    /// refused, or signed out everywhere. One this device is in is never replaced by a different key, own
    /// or Farcaster: its network key, if the network lost it, is mended instead (`NetworkKeyRepair`).
    nonisolated static func adding(_ membership: NetworkMembership, to memberships: [NetworkMembership]) throws -> [NetworkMembership] {
        var list = memberships
        guard let index = list.firstIndex(where: { $0.host == membership.host }) else { return list + [membership] }
        let existing = list[index]
        if existing.status == .approved && existing.key != membership.key {
            throw NetworkError.server(status: 0, message: "You’re already in \(existing.title).")
        }
        list[index] = membership
        return list
    }

    /// Signs in, mending the network key once if the network no longer knows it: a new key, approved by
    /// this membership's device key, joined and signed in, one at a time however many reads failed.
    private func signInMending(_ membership: NetworkMembership) async throws -> NetworkMembership {
        try await NetworkKeyRepair.shared.signIn(membership, signer: signer(for: membership))
    }

    /// Saves what a sign-in came to: in place, or with a mended key in place of the old one, and then the
    /// network is told again where this device hears from it, since that goes with the network key.
    @discardableResult
    private func saveSignedIn(_ signedIn: NetworkMembership, replacing old: NetworkMembership) throws -> Bool {
        guard signedIn.key != old.key else { return try update(signedIn) }
        guard let index = memberships.firstIndex(where: { $0.host == old.host && $0.key == old.key }) else {
            // Another read mended it first.
            return memberships.contains { $0.host == signedIn.host && $0.key == signedIn.key }
        }
        var next = memberships
        next[index] = signedIn.keepingLeft(of: memberships[index])
        try NetworkKeychain.memberships.save(next)
        memberships = next
        let host = signedIn.host
        LaunchLog.record(.info, "Network key mended", scope: host)
        Task {
            await pushWork { model in
                guard let push = model.push, let token = model.pushToken, model.pushAllowed,
                      let joined = model.memberships.first(where: { $0.host == host && $0.status == .approved }) else { return }
                try? await push.apply(joined, token: token)
            }
        }
        return true
    }

    /// Saves a change to a membership in place. Returns false, saving nothing, if it was forgotten while
    /// a request was under way, or forgotten and joined again with a new key, so it stays forgotten.
    @discardableResult
    private func update(_ membership: NetworkMembership) throws -> Bool {
        guard let index = memberships.firstIndex(where: { $0.host == membership.host && $0.key == membership.key }) else { return false }
        memberships[index] = membership.keepingLeft(of: memberships[index])
        try NetworkKeychain.memberships.save(memberships)
        return true
    }

    /// Runs `work` signed in to a network, the selected one unless another is named, signing in
    /// again once if the session ended.
    private func signedIn<Result: Sendable>(_ host: String? = nil, _ work: @Sendable (NetworkClient) async throws -> Result) async throws -> Result {
        guard var membership = memberships.first(where: { $0.host == (host ?? selectedHost) }) else { throw NetworkError.notSignedIn }
        if membership.token == nil || (membership.expires ?? 0) < Int64(Date.now.timeIntervalSince1970) + 60 {
            let old = membership
            membership = try await signInMending(old)
            guard try saveSignedIn(membership, replacing: old) else { throw NetworkError.notSignedIn }
        }
        guard membership.status == .approved else { throw membership.status == .refused ? NetworkError.refused : NetworkError.notSignedIn }
        do {
            return try await work(Self.reporting(membership))
        } catch NetworkError.notSignedIn {
            let old = membership
            membership = try await signInMending(old)
            guard try saveSignedIn(membership, replacing: old) else { throw NetworkError.notSignedIn }
            guard membership.status == .approved else { throw NetworkError.refused }
            return try await work(Self.reporting(membership))
        }
    }

    /// A client whose errors from the network go to its admin, on iPhone (NetworkErrorReports).
    nonisolated private static func reporting(_ membership: NetworkMembership) -> NetworkClient {
        var client = NetworkClient(membership: membership)
        client.onError = { NetworkErrorReports.shared.report($0, membership: membership) }
        return client
    }
}

/// Whether reads that couldn't reach a network add up to it being down. The first failure stays quiet and
/// the feed tries again soon. The banner shows once reads have kept failing for `grace` seconds, counted
/// from when the first of them started, so a read that timed out shows at once.
struct NetworkOutage {
    static let grace: TimeInterval = 8
    static let retryAfter: Duration = .seconds(4)
    /// A failure this long after the last one starts a new outage, such as after the app was away.
    static let forgetAfter: TimeInterval = 120

    private var since: Date?
    private var last: Date?

    /// Notes a read that started at `started` and failed at `now`. True once the banner should show.
    mutating func failed(started: Date, now: Date = .now) -> Bool {
        let ongoing = last.map { now.timeIntervalSince($0) <= Self.forgetAfter } ?? false
        let since = ongoing ? self.since ?? started : started
        self.since = since
        last = now
        return now.timeIntervalSince(since) >= Self.grace
    }
}
