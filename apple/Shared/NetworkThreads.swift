import Foundation

/// One conversation in a network's feed (`/feed?threads=1`): the post, then its newest reply, after that
/// reply's parent when the parent is another reply, and whether other replies are behind them, for
/// "Show more". The rules and every case: docs/FEED-THREADING.md.
struct NetworkThread: Codable, Hashable, Identifiable, Sendable {
    let post: NetworkPost
    /// 0 to 2, oldest first.
    let replies: [NetworkPost]
    let more: Bool

    var id: String { post.hash }

    /// A page as the network sent it: conversations, or from a network before them, its posts and
    /// replies, each its own item. Only what fits, from the first page's worth.
    static func page(items: [NetworkThread]?, posts: [NetworkPost]?) -> [NetworkThread] {
        guard let items else {
            return NetworkPost.kept(posts ?? [], limit: NetworkLimits.page).map { NetworkThread(post: $0, replies: [], more: false) }
        }
        return items.prefix(NetworkLimits.page).filter {
            $0.post.fitsLimits && $0.replies.count <= 2 && $0.replies.allSatisfy(\.fitsLimits)
        }
    }

    /// Every post in these conversations, newest first, as the feed was before it came in stacks.
    static func posts(in threads: [NetworkThread]) -> [NetworkPost] {
        var seen: Set<String> = []
        return threads.flatMap { [$0.post] + $0.replies }
            .filter { seen.insert($0.hash).inserted }
            .sorted { ($0.time, $0.hash) > ($1.time, $1.hash) }
    }

    /// `reply`, just sent to `parent`, at the bottom of its conversation's stack, and that stack on top,
    /// before the network has it. A conversation that isn't in the feed waits for the next read.
    static func adding(_ reply: NetworkPost, to parent: NetworkPost, in threads: [NetworkThread]) -> [NetworkThread] {
        guard let index = threads.firstIndex(where: { $0.post.hash == parent.conversation }) else { return threads }
        let old = threads[index]
        let shown = (parent.hash == old.post.hash ? [] : [parent]) + [reply]
        // A reply that showed before and doesn't now is behind "Show more".
        let behind = old.replies.contains { earlier in !shown.contains { $0.hash == earlier.hash } }
        var threads = threads
        threads.remove(at: index)
        return [NetworkThread(post: old.post, replies: shown, more: old.more || behind)] + threads
    }
}

/// Someone who joined, for a "sam joined" line in Activity. The network sends them beside each page that
/// asks, newest first: not you, nor anyone you muted, and only joins since it started showing them.
struct NetworkJoin: Codable, Hashable, Sendable {
    let fid: UInt64
    let username: String
    /// A signed link to their picture, as a member's is.
    let avatar: String?
    let time: Int64

    var fitsLimits: Bool {
        NetworkLimits.fits(username, NetworkLimits.usernameBytes) && NetworkLimits.fits(avatar, NetworkLimits.addressBytes)
    }

    /// The joins that fit, from the first page's worth.
    static func kept(_ joins: [NetworkJoin]) -> [NetworkJoin] {
        joins.prefix(NetworkLimits.page).filter(\.fitsLimits)
    }
}

/// The feed's first page as iPhone reads it.
struct NetworkFeedPage: Sendable {
    var threads: [NetworkThread]
}
