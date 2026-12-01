import Foundation
import Observation
import SwiftUI

/// One update to Fatline: a headline of two to four words and one line, up to 100 characters together
/// (70 until November 30, 2026); the app wraps any length. The owner posts them on admin.fatline.tech,
/// and fatline.tech/updates.json serves them to the iPhone and the web (design/release-notes-plan.md,
/// option A). One for the iPhone can name the build it's in.
struct ReleaseNote: Identifiable, Equatable, Sendable, Codable {
    /// Where an update applies. Every update shows on the iPhone, the web's too, unmarked since November
    /// 30, 2026, when the console began posting each for both. One for neither is left out.
    enum Place: String, Codable, Sendable {
        case both, iphone, web
    }

    let id: Int
    let place: Place
    /// The TestFlight build it ships in, for an iPhone update that names one. The iPhone holds it back
    /// until it runs that build.
    let build: Int?
    /// When the owner posted it, in seconds. An edit keeps it.
    let posted: Int64
    let title: String
    /// Empty for a note that's only a headline, such as build 31's "Bug fixes and improvements".
    let line: String

    /// What's New's small line: "Build 36 · Nov 28", or "Nov 25" for an update with no build.
    var meta: String {
        let day = Date(timeIntervalSince1970: TimeInterval(posted)).formatted(.dateTime.month(.abbreviated).day())
        return ([build.map { "Build \($0)" }, day] as [String?]).compactMap(\.self).joined(separator: " · ")
    }

    /// Each @username in `text`, shown in semibold, found as admin.fatline.tech and the web find them
    /// ("Thanks, @phil." has "@phil"; an email address has none). 20 at most.
    static func names(in text: String) -> [Range<String.Index>] {
        let pattern = try? NSRegularExpression(pattern: "(?<![\\w@])@[a-z0-9][a-z0-9-]*(?:\\.eth)?", options: [.caseInsensitive])
        let matches = pattern?.matches(in: text, range: NSRange(text.startIndex..., in: text)) ?? []
        return matches.prefix(20).compactMap { Range($0.range, in: text) }
    }

    /// The feed's updates, held to what the app draws: another site's list is read, not trusted. Newest
    /// first, 100 at most, as the network's `cleanUpdates` does for the web. Nil when it isn't a list.
    static func feed(_ data: Data) -> [ReleaseNote]? {
        guard let body = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let list = body["updates"] as? [Any]
        else { return nil }
        var notes: [ReleaseNote] = []
        for case let raw as [String: Any] in list.prefix(100) {
            let platforms = Set((raw["platforms"] as? [Any] ?? []).compactMap { $0 as? String })
            let place: Place? = switch (platforms.contains("iphone"), platforms.contains("web")) {
            case (true, true): .both
            case (true, false): .iphone
            case (false, true): .web
            case (false, false): nil
            }
            let title = text(raw["headline"], most: 100)
            guard let id = whole(raw["id"]), let posted = whole(raw["posted"]), let place, !title.isEmpty else { continue }
            notes.append(ReleaseNote(id: id, place: place, build: whole(raw["build"]), posted: Int64(posted),
                                     title: title, line: text(raw["line"], most: 200)))
        }
        return notes.sorted { ($0.posted, $0.id) > ($1.posted, $1.id) }
    }

    private static func whole(_ value: Any?) -> Int? {
        // A JSON true is an NSNumber too, and reads as 1.
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
              let whole = Int(exactly: number.doubleValue), whole > 0
        else { return nil }
        return whole
    }

    private static func text(_ value: Any?, most: Int) -> String {
        guard let string = value as? String else { return "" }
        let spaced = String(String.UnicodeScalarView(string.unicodeScalars.map { $0.value < 0x20 || $0.value == 0x7F ? " " : $0 }))
        return String(spaced.trimmingCharacters(in: .whitespaces).prefix(most))
    }
}

/// The updates the app ships with, for an iPhone that hasn't reached fatline.tech yet, and this iPhone's
/// copy of the list. Activity shows one Fatline row however many are unread; What's New lists them all.
enum ReleaseNotes {
    /// fatline.tech/updates.json as of November 28, 2026, newest first. The app reads the list itself at
    /// launch and on Activity, so a build's note is drafted on the console (AGENTS.md, Release pass), not here.
    static let seed: [ReleaseNote] = [
        ReleaseNote(id: 13, place: .iphone, build: 35, posted: 1_795_799_520,
                    title: "Back to the top", line: "Tap Home or Activity again to jump up. Thanks, @phil."),
        ReleaseNote(id: 12, place: .web, build: nil, posted: 1_795_626_660,
                    title: "Web client now available at https://37.fatline.tech", line: ""),
        ReleaseNote(id: 11, place: .iphone, build: 33, posted: 1_795_626_600,
                    title: "Bug fixes and improvements", line: ""),
        ReleaseNote(id: 10, place: .iphone, build: 32, posted: 1_795_626_540,
                    title: "Bug fixes and improvements", line: ""),
        ReleaseNote(id: 9, place: .iphone, build: 31, posted: 1_795_626_480,
                    title: "Bug fixes and improvements", line: ""),
        ReleaseNote(id: 8, place: .iphone, build: 30, posted: 1_795_626_420,
                    title: "Introducing Labs", line: "Opt-in new features."),
        ReleaseNote(id: 7, place: .iphone, build: 29, posted: 1_795_626_360,
                    title: "Screenshot protection", line: "Faster feeds. Reply fix, tks @libovness."),
        ReleaseNote(id: 6, place: .iphone, build: 28, posted: 1_795_626_300,
                    title: "10 pictures", line: "Plus quote posts, @ in replies, and @feedback."),
        ReleaseNote(id: 5, place: .iphone, build: 27, posted: 1_795_539_840,
                    title: "Who’s here", line: "Members now sits at the top right, with faces."),
        ReleaseNote(id: 4, place: .iphone, build: 26, posted: 1_795_539_780,
                    title: "Invites and faces", line: "Invite links, member cards, and Mute."),
        ReleaseNote(id: 3, place: .iphone, build: 25, posted: 1_795_539_720,
                    title: "Checked posts", line: "Every post’s signature is checked. Fakes stay hidden."),
        ReleaseNote(id: 2, place: .iphone, build: 24, posted: 1_795_539_660,
                    title: "Stacked threads", line: "Each conversation is one stack. Reply to replies."),
        ReleaseNote(id: 1, place: .iphone, build: 23, posted: 1_795_539_600,
                    title: "A new post screen", line: "Posts open bigger, with a glass reply card."),
    ]

    /// The build this app is, for holding back updates that name a later one. A development build has
    /// its own numbers, so it holds nothing back.
    static var runningBuild: Int {
        #if DEBUG
        Int.max
        #else
        Int(Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "") ?? 0
        #endif
    }

    /// Where the list is read from, as `FatlineUpdatesFeed` in Info.plist names it. Only the owner's
    /// settings name one, so an open source build asks nobody and shows the updates it shipped with.
    static var feed: URL? {
        guard let address = Bundle.main.object(forInfoDictionaryKey: "FatlineUpdatesFeed") as? String,
              let feed = URL(string: address), feed.scheme == "https"
        else { return nil }
        return feed
    }

    /// This iPhone's copy, in the app's own settings.
    @MainActor static let shared = ReleaseNoteStore(defaults: .standard, seed: seed, running: runningBuild,
                                                    feed: feed, suffix: DevProfile.suffix)
}

/// Activity's Fatline row: the newest unread update, or once they're read the newest, how many are
/// unread, and when it was posted.
struct ReleaseUpdate: Equatable, Sendable {
    let note: ReleaseNote
    /// Unread updates when this visit began. Zero once read, when the row sits under Earlier.
    let unread: Int
    /// When the update was posted, in seconds, as Activity's items: where the row sits once read.
    let when: Int64

    var isNew: Bool { unread > 0 }

    /// What the row says, on one line: "What’s new: " and the headline in semibold. Only the headline;
    /// the line is What's New's.
    var row: AttributedString {
        var headline = AttributedString(note.title)
        headline[AttributeScopes.SwiftUIAttributes.FontAttribute.self] = FatlineStyle.bodyStrong
        return AttributedString("What’s new: ") + headline
    }
}

/// This iPhone's list of updates and which of them are read. Reading Activity, or opening What's New,
/// reads the ones on screen, on every network at once.
///
/// What's read is a line and a set. The line is where this iPhone started: everything posted by then,
/// in a build it had, is read. The set is each update read since, by its id, because an update with a
/// build shows only once the iPhone runs that build, which can be days after newer ones were read.
@MainActor @Observable
final class ReleaseNoteStore {
    /// The updates this iPhone shows, newest first: the list without those for a later build.
    private(set) var notes: [ReleaseNote]
    /// The updates read since the line, by id. A visit's snapshot of it says what was read before.
    private(set) var read: Set<Int>

    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private let running: Int
    @ObservationIgnored private let feed: URL?
    @ObservationIgnored private var lastAsked = Date.distantPast
    @ObservationIgnored private let keptKey: String
    @ObservationIgnored private let readKey: String
    @ObservationIgnored private let lineKey: String
    @ObservationIgnored private let lineBuildKey: String
    /// From before the list came from fatline.tech: the newest build whose note had been read.
    @ObservationIgnored private let oldReadKey: String

    /// Between reads of the list: fatline.tech's copy is a minute behind anyway.
    private static let restSeconds: TimeInterval = 5 * 60
    private static let mostBytes = 256 * 1024

    init(defaults: UserDefaults, seed: [ReleaseNote], running: Int, feed: URL? = nil, suffix: String = "") {
        self.defaults = defaults
        self.running = running
        self.feed = feed
        keptKey = "releaseUpdatesKept" + suffix
        readKey = "releaseUpdatesRead" + suffix
        lineKey = "releaseUpdatesLine" + suffix
        lineBuildKey = "releaseUpdatesLineBuild" + suffix
        oldReadKey = "releaseNotesRead" + suffix
        let kept = defaults.data(forKey: keptKey).flatMap { try? JSONDecoder().decode([ReleaseNote].self, from: $0) }
        notes = (kept ?? seed).filter { $0.build ?? 0 <= running }
        read = Set(defaults.array(forKey: readKey) as? [Int] ?? [])
    }

    /// At launch, once: draws the line. A fresh install starts with every update read, since the
    /// network's welcome says hello. An iPhone from before the list keeps what it had read, by build.
    /// One from before notes at all is left only the newest build's unread.
    func start(freshInstall: Bool, now: Date = .now) {
        guard defaults.object(forKey: lineKey) == nil else { return }
        let lineBuild: Int
        if freshInstall {
            lineBuild = running
        } else if defaults.object(forKey: oldReadKey) != nil {
            lineBuild = defaults.integer(forKey: oldReadKey)
        } else {
            lineBuild = (notes.compactMap(\.build).max() ?? 1) - 1
        }
        defaults.set(Int(now.timeIntervalSince1970), forKey: lineKey)
        defaults.set(lineBuild, forKey: lineBuildKey)
    }

    /// Reads the list from fatline.tech, at launch and when Activity shows, at most every five minutes.
    /// Nothing changes when it can't be read: the last copy stays.
    func refresh(now: Date = .now) async {
        guard let feed, now.timeIntervalSince(lastAsked) >= Self.restSeconds else { return }
        lastAsked = now
        let request = URLRequest(url: feed, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15)
        guard let (data, response) = try? await URLSession.shared.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200, data.count <= Self.mostBytes
        else { return }
        take(data)
    }

    /// The list as fatline.tech just gave it: kept for the next launch, and shown. False when it isn't one.
    @discardableResult func take(_ data: Data) -> Bool {
        guard let all = ReleaseNote.feed(data) else { return false }
        if let kept = try? JSONEncoder().encode(all) { defaults.set(kept, forKey: keptKey) }
        let shown = all.filter { $0.build ?? 0 <= running }
        if shown != notes { notes = shown }
        return true
    }

    /// Reads every update showing now.
    func markRead() {
        let unread = notes.filter { isNew($0, readBefore: read) }.map(\.id)
        guard !unread.isEmpty else { return }
        // Ids only grow, so the newest few hundred are all a list of 100 can ask about.
        read = Set(read.union(unread).sorted().suffix(400))
        defaults.set(read.sorted(), forKey: readKey)
    }

    /// Whether an update was unread at `readBefore`, Activity's or What's New's snapshot of `read`.
    func isNew(_ note: ReleaseNote, readBefore: Set<Int>) -> Bool {
        if readBefore.contains(note.id) { return false }
        guard let line = defaults.object(forKey: lineKey) as? Int else { return true }
        return note.posted > Int64(line) || note.build ?? 0 > defaults.integer(forKey: lineBuildKey)
    }

    /// The row, for a visit that began with `readBefore`: unread, first under New, standing for every
    /// unread update; or once read, the newest alone, under Earlier at its time. None with no updates.
    func update(readBefore: Set<Int>) -> ReleaseUpdate? {
        guard let newest = notes.first else { return nil }
        let unread = notes.filter { isNew($0, readBefore: readBefore) }
        let shown = unread.first ?? newest
        return ReleaseUpdate(note: shown, unread: unread.count, when: shown.posted)
    }
}
