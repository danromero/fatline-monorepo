import Foundation
import Observation

/// The notice for people who use Fatline with a Farcaster account (design/relaunch-plan.md, T): Fatline
/// is becoming private networks only, the Farcaster feed is going, and the client lives on as Tethys.
///
/// fatline.tech/ios/notice.json is its switch. While that file holds a notice, the iPhone shows the
/// screen once, full screen, the next time the app is opened. The file names the day the feed goes, if
/// there is one, and Tethys's two links:
/// `{ "farcaster": { "id": 1, "date": "2027-01-15", "source": "https://…", "guide": "https://…" } }`.
struct FarcasterNotice: Equatable, Sendable, Codable {
    /// Which notice this is. A larger number asks everyone again, as for a new day.
    let id: Int
    /// The day the Farcaster feed comes out of Fatline, as `2027-01-15`. Nil while there's none.
    let date: String?
    /// Tethys's source.
    let source: URL
    /// The guide for building it with an agent.
    let guide: URL

    /// Where the two links may lead. The file is another site's word, so a link anywhere else is no notice.
    static let linkHosts = ["github.com", "fatline.tech"]

    /// The file's notice, held to what the screen shows. Nil when it has none, or one that's missing a part.
    static func read(_ data: Data) -> FarcasterNotice? {
        guard let body = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let raw = body["farcaster"] as? [String: Any],
              let id = whole(raw["id"]), let source = link(raw["source"]), let guide = link(raw["guide"])
        else { return nil }
        let date = (raw["date"] as? String).flatMap { day($0) == nil ? nil : $0 }
        return FarcasterNotice(id: id, date: date, source: source, guide: guide)
    }

    /// What the screen's second group is called: "Leaving on January 15", or "Leaving soon" with no day.
    func leaving(timeZone: TimeZone = .current, locale: Locale = .current) -> String {
        var gregorian = Calendar(identifier: .gregorian)
        gregorian.timeZone = timeZone
        guard let parts = Self.day(date), let day = gregorian.date(from: parts) else { return "Leaving soon" }
        return "Leaving on \(day.formatted(Date.FormatStyle(locale: locale, timeZone: timeZone).month(.wide).day()))"
    }

    /// Whether this iPhone is in a network as a Farcaster account. An account a network keeps itself has
    /// a device key of its own there, and isn't one; nor is any account on a network that has left
    /// Farcaster. This build has no Farcaster sign-in of its own to count.
    static func applies(memberships: [NetworkMembership]) -> Bool {
        memberships.contains { $0.onFarcaster && $0.status != .refused }
    }

    /// The networks the screen lists under Staying: every one this iPhone is in or waiting on.
    static func staying(_ memberships: [NetworkMembership]) -> [NetworkMembership] {
        memberships.filter { $0.status != .refused }
    }

    /// A real day written as year, month, day, at noon so no time zone moves it.
    private static func day(_ text: String?) -> DateComponents? {
        guard let text else { return nil }
        let numbers = text.split(separator: "-", omittingEmptySubsequences: false)
        guard text.utf8.count == 10, numbers.count == 3, numbers.allSatisfy({ $0.allSatisfy(\.isASCII) && $0.allSatisfy(\.isNumber) }),
              let year = Int(numbers[0]), let month = Int(numbers[1]), let day = Int(numbers[2]), year >= 2026
        else { return nil }
        let parts = DateComponents(year: year, month: month, day: day, hour: 12)
        return parts.isValidDate(in: Calendar(identifier: .gregorian)) ? parts : nil
    }

    private static func link(_ value: Any?) -> URL? {
        guard let text = value as? String, text.utf8.count <= 300, let parts = URLComponents(string: text),
              parts.scheme == "https", parts.user == nil, parts.password == nil, parts.port == nil,
              let host = parts.host?.lowercased(), linkHosts.contains(where: { host == $0 || host.hasSuffix("." + $0) })
        else { return nil }
        return parts.url
    }

    private static func whole(_ value: Any?) -> Int? {
        // A JSON true is an NSNumber too, and reads as 1.
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
              let whole = Int(exactly: number.doubleValue), whole > 0
        else { return nil }
        return whole
    }
}

/// This iPhone's copy of the notice, and the newest one its reader has gone on from.
@MainActor @Observable
final class FarcasterNoticeStore {
    /// The notice fatline.tech last gave. Nil while it gives none.
    private(set) var notice: FarcasterNotice?
    /// The newest notice Continue was tapped on. Zero for none.
    private(set) var seen: Int
    /// Whether this iPhone has a Farcaster account in Fatline (`FarcasterNotice.applies`), as the app's
    /// root last said.
    var hasFarcaster = false

    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private let feed: URL?
    @ObservationIgnored private var lastAsked = Date.distantPast
    @ObservationIgnored private let keptKey: String
    @ObservationIgnored private let seenKey: String

    /// Between reads of the file, as for what's new (`ReleaseNoteStore`).
    private static let restSeconds: TimeInterval = 5 * 60
    private static let mostBytes = 16 * 1024

    init(defaults: UserDefaults, feed: URL? = nil, suffix: String = "") {
        self.defaults = defaults
        self.feed = feed
        keptKey = "farcasterNoticeKept" + suffix
        seenKey = "farcasterNoticeSeen" + suffix
        notice = defaults.data(forKey: keptKey).flatMap { try? JSONDecoder().decode(FarcasterNotice.self, from: $0) }
        seen = defaults.integer(forKey: seenKey)
    }

    /// The notice to show now: the one fatline.tech gives, until its reader goes on from it.
    var due: FarcasterNotice? {
        guard let notice, notice.id > seen else { return nil }
        return notice
    }

    /// The notice for as long as fatline.tech gives it, gone on from or not, on an iPhone it's for: what
    /// Settings' row opens again, so Tethys's links outlast Continue.
    var standing: FarcasterNotice? { hasFarcaster ? notice : nil }

    /// Reads the file, at launch and when the app comes forward, at most every five minutes. The file's
    /// answer is the switch: a notice turns it on, and no file, or one with no notice, turns it off.
    /// Anything else, such as no connection, leaves the last answer standing.
    func refresh(now: Date = .now) async {
        guard let feed, now.timeIntervalSince(lastAsked) >= Self.restSeconds else { return }
        lastAsked = now
        let request = URLRequest(url: feed, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15)
        guard let (data, response) = try? await URLSession.shared.data(for: request),
              let status = (response as? HTTPURLResponse)?.statusCode
        else { return }
        if status == 200, data.count <= Self.mostBytes {
            take(data)
        } else if status == 404 {
            take(nil)
        }
    }

    /// The file as fatline.tech just gave it, or nil for no file: kept for the next launch.
    func take(_ data: Data?) {
        let given = data.flatMap(FarcasterNotice.read)
        guard given != notice else { return }
        notice = given
        if let given, let kept = try? JSONEncoder().encode(given) {
            defaults.set(kept, forKey: keptKey)
        } else {
            defaults.removeObject(forKey: keptKey)
        }
    }

    /// Continue was tapped: this notice, and any before it, isn't shown again.
    func markSeen(_ notice: FarcasterNotice) {
        guard notice.id > seen else { return }
        seen = notice.id
        defaults.set(seen, forKey: seenKey)
    }
}

enum FarcasterNotices {
    /// Where the switch is read from, as `FatlineNoticeFeed` in Info.plist names it. Only the owner's
    /// settings name one, so an open source build asks nobody and never shows the notice. Neither does
    /// the tests' host, or a Debug build opened with a profile, so a walk or a recording isn't covered.
    static var feed: URL? {
        guard ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] == nil, DevProfile.suffix.isEmpty,
              let address = Bundle.main.object(forInfoDictionaryKey: "FatlineNoticeFeed") as? String,
              let feed = URL(string: address), feed.scheme == "https"
        else { return nil }
        return feed
    }

    /// This iPhone's copy, in the app's own settings.
    @MainActor static let shared = FarcasterNoticeStore(defaults: .standard, feed: feed, suffix: DevProfile.suffix)

    /// What Settings' Farcaster Is Leaving opens, or nil for no row.
    @MainActor static var standing: FarcasterNotice? {
        #if DEBUG
        if let forced { return forced }
        #endif
        return shared.standing
    }

    /// The networks the screen lists under Staying, of this iPhone's.
    static func staying(_ memberships: [NetworkMembership]) -> [NetworkMembership] {
        #if DEBUG
        if forced != nil, let forcedNetworks { return forcedNetworks }
        #endif
        return FarcasterNotice.staying(memberships)
    }

    #if DEBUG
    /// A Debug build opened with `-FatlineNotice show` shows the screen at launch whatever fatline.tech
    /// says, with made-up links, for looking at it in the Simulator. `-FatlineNoticeDate 2027-01-15`
    /// gives it a day.
    static var forced: FarcasterNotice? {
        guard UserDefaults.standard.string(forKey: "FatlineNotice") == "show",
              let link = URL(string: "https://github.com") else { return nil }
        return FarcasterNotice(id: 1, date: UserDefaults.standard.string(forKey: "FatlineNoticeDate"), source: link, guide: link)
    }

    /// With it, `-FatlineNoticeNetworks "37 Club,Stories"` lists those under Staying in place of this
    /// iPhone's own networks, and `-FatlineNoticeNetworks ""` lists none.
    static var forcedNetworks: [NetworkMembership]? {
        guard let names = UserDefaults.standard.string(forKey: "FatlineNoticeNetworks") else { return nil }
        return names.split(separator: ",").enumerated().map { index, name in
            var membership = NetworkMembership(host: "notice-\(index).example", fid: 1, key: Data(), issued: 0, approval: "", status: .approved)
            membership.name = name.trimmingCharacters(in: .whitespaces)
            return membership
        }
    }
    #endif
}
