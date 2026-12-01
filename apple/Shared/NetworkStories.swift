import Foundation

/// Stories v1 (design/stories-plan.md, docs/NETWORK.md's Stories): a picture, a line, or both, shared
/// with one network and gone 24 hours after it's posted. Kept out of `NetworkModel`, so tests run it alone.
enum NetworkStories {
    /// iPhone only: the Mac never asks. Stories show where this is true and the network says
    /// `"stories": true`, for everyone since build 40 (before, behind Settings › Labs › Stories, off to
    /// start; Labs is gone, [owner], November 29, 2026).
    static var available: Bool {
        true
    }

    /// The `parent_url` (field 7) that makes a post a story. The signature covers it.
    static let mark = "fatline:story"
    /// One line, up to this many characters as a person sees them.
    static let maxCharacters = 140
    /// Live this long after its timestamp, whatever the network keeps posts for.
    static let lifetime: Int64 = 24 * 60 * 60
    /// A member's live stories at once.
    static let maxLive = 20
    /// How many pictures the composer takes at once, each its own story.
    static let picksAtOnce = 10
    /// How long each story shows in the viewer. A picture's time starts once it's loaded. Debug builds
    /// take `-FatlineStorySeconds 30` at launch, for walking the viewer by hand or from a script.
    static var showSeconds: Double {
        #if DEBUG
        let set = UserDefaults.standard.double(forKey: "FatlineStorySeconds")
        if set > 0 { return set }
        #endif
        return 5
    }

    /// How long a reply to a story has left, for its line: "gone in 3h", "gone in 40m". Nil once it's
    /// ended, or for a post that doesn't end (`NetworkPost.ends`; the owner, November 30, 2026).
    static func goneIn(ends: Int64?, now: Int64) -> String? {
        guard let ends, ends > now else { return nil }
        let left = ends - now
        if left >= 60 * 60 { return "gone in \((left + 30 * 60) / (60 * 60))h" }
        return "gone in \(max(1, left / 60))m"
    }

    /// Whether a story is still live at `now`, Unix seconds.
    static func isLive(_ story: NetworkPost, at now: Int64) -> Bool {
        story.time + lifetime > now
    }

    /// The row's people: their live stories only, each person's oldest first as the network sends
    /// them, and nobody with none.
    static func live(_ people: [NetworkStoryPerson], at now: Int64) -> [NetworkStoryPerson] {
        people.compactMap { person in
            var person = person
            person.stories = person.stories.filter { isLive($0, at: now) }
            return person.stories.isEmpty ? nil : person
        }
    }

    /// The row's order: you, then people with a story you haven't seen, by their newest story, then the
    /// rest by their newest. `seen` is stories watched here that the network may not have counted yet.
    static func ordered(_ people: [NetworkStoryPerson], you: UInt64?, seen: Set<String> = []) -> [NetworkStoryPerson] {
        let marked = people.map { $0.marking(seen) }
        let yours = marked.filter { $0.fid == you }
        let others = marked.filter { $0.fid != you }
        let byNewest = { (a: NetworkStoryPerson, b: NetworkStoryPerson) in
            a.newest != b.newest ? a.newest > b.newest : a.fid < b.fid
        }
        return yours + others.filter(\.hasUnseen).sorted(by: byNewest) + others.filter { !$0.hasUnseen }.sorted(by: byNewest)
    }

    /// Yours as this iPhone has watched them. The network counts your own as seen, so here each is unseen
    /// until you watch it on this iPhone: your ring lights when you share one, and opens on it.
    static func markingYours(_ people: [NetworkStoryPerson], you: UInt64?, watched: Set<String>) -> [NetworkStoryPerson] {
        guard let you else { return people }
        return people.map { person in
            guard person.fid == you else { return person }
            var person = person
            person.stories = person.stories.map { story in
                var story = story
                story.seen = watched.contains(story.hash.lowercased())
                return story
            }
            return person
        }
    }

    /// Your watched stories worth keeping, by hash with each story's time: the ones still live at `now`.
    static func keptWatched(_ watched: [String: Int64], at now: Int64) -> [String: Int64] {
        watched.filter { $0.value + lifetime > now }
    }

    /// Where watching someone starts: their first story you haven't seen, or else their first.
    static func start(of person: NetworkStoryPerson) -> Int {
        person.stories.firstIndex { !$0.isSeen } ?? 0
    }

    /// What a story's text may be: one line, trimmed, up to `maxCharacters`. Nil past that or with a
    /// line break, which the network refuses.
    static func text(_ typed: String) -> String? {
        let trimmed = typed.trimmingCharacters(in: .whitespaces)
        guard !trimmed.contains(where: \.isNewline), trimmed.count <= maxCharacters else { return nil }
        return trimmed
    }

    /// The people a network sent that fit what an honest one sends: a member's live stories at most,
    /// each a story, short usernames and links.
    static func kept(_ people: [NetworkStoryPerson]) -> [NetworkStoryPerson] {
        people.prefix(NetworkLimits.members).compactMap { person in
            guard NetworkLimits.fits(person.username, NetworkLimits.usernameBytes),
                  NetworkLimits.fits(person.avatar, NetworkLimits.addressBytes) else { return nil }
            var person = person
            person.stories = person.stories.prefix(maxLive).filter { $0.fitsLimits && $0.story == true && $0.fid == person.fid }
            return person.stories.isEmpty ? nil : person
        }
    }
}

/// One person's live stories, as `GET /stories` sends them.
struct NetworkStoryPerson: Codable, Hashable, Identifiable, Sendable {
    let fid: UInt64
    let username: String
    /// A signed link to their picture's thumb size.
    var avatar: String?
    /// Oldest first.
    var stories: [NetworkPost]

    var id: UInt64 { fid }
    var hasUnseen: Bool { stories.contains { !$0.isSeen } }
    var newest: Int64 { stories.map(\.time).max() ?? 0 }

    /// With the stories watched here marked seen, before the network's next answer says so.
    func marking(_ seen: Set<String>) -> NetworkStoryPerson {
        guard !seen.isEmpty else { return self }
        var person = self
        person.stories = stories.map { story in
            guard !story.isSeen, seen.contains(story.hash.lowercased()) else { return story }
            var story = story
            story.seen = true
            return story
        }
        return person
    }
}

/// Who watched one of your stories (`GET /stories/{hash}/views`), newest first.
struct NetworkStoryViews: Codable, Hashable, Sendable {
    struct Viewer: Codable, Hashable, Identifiable, Sendable {
        let fid: UInt64
        let username: String
        var avatar: String?
        let time: Int64
        let liked: Bool

        var id: UInt64 { fid }
    }

    let viewers: [Viewer]
    let count: Int

    /// What an honest network sends: no more viewers than members, with short names and links.
    var kept: NetworkStoryViews {
        let fitting = viewers.prefix(NetworkLimits.members).filter {
            NetworkLimits.fits($0.username, NetworkLimits.usernameBytes) && NetworkLimits.fits($0.avatar, NetworkLimits.addressBytes)
        }
        return NetworkStoryViews(viewers: Array(fitting), count: max(min(count, NetworkLimits.members), fitting.count))
    }
}

extension NetworkPost {
    var isStory: Bool { story == true }
    /// Watched, as the network says or as this device marked it. Your own are always seen.
    var isSeen: Bool { seen ?? true }
}
