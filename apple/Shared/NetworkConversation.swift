import Foundation

/// What a post's screen shows once replies can answer replies, as X does and as the feed stacks them
/// (docs/FEED-THREADING.md, "The post's screen"). The screen opens one post: the conversation's own, or
/// a reply. Above a reply is what it answers. Under the open post is one stack per reply to it, oldest
/// first: that reply, then its newest reply, after that one's parent when it answers another reply, with
/// "Show more" between when other replies are behind them. Only replies that reach the conversation's
/// post through replies that are here show, so a reply to someone you muted stays out with them.
struct NetworkConversation {
    enum Row: Hashable, Identifiable {
        /// A post or reply, with the line coming in from the row above and going on to the row below.
        case post(NetworkPost, above: Bool, below: Bool)
        /// "Show more" in a stack: opens that reply, whose screen shows all its replies.
        case more(NetworkPost)
        /// "Show more" above the open reply: shows the rest of the chain that leads to it.
        case earlier

        var id: String {
            switch self {
            case .post(let post, _, _): post.id
            case .more(let post): "more " + post.id
            case .earlier: "earlier"
            }
        }
    }

    /// The open post or reply.
    let focus: NetworkPost
    /// Above it: the conversation's post, "Show more" when the chain is longer, then what it answers.
    /// Empty when the conversation's post is open.
    let ancestors: [Row]
    /// Under it: a stack per reply to it, oldest first.
    let stacks: [[Row]]

    /// `focus` is the open post's hash. One that isn't here, say deleted since, opens the conversation's
    /// post instead. `lit` is a reply to show even when it isn't the newest in its stack, as when the feed
    /// or a notification opened it. `wholeChain` shows every reply between the post and the open reply.
    init(root: NetworkPost, replies: [NetworkPost], focus: String, lit: String? = nil, wholeChain: Bool = false) {
        let order: (NetworkPost, NetworkPost) -> Bool = { ($0.time, $0.hash) < ($1.time, $1.hash) }
        var children: [String: [NetworkPost]] = [:]
        for reply in replies where reply.hash != root.hash {
            if let parent = reply.parent { children[parent, default: []].append(reply) }
        }
        for key in children.keys { children[key]?.sort(by: order) }

        // Every reply that reaches the post, and which one each answers.
        var reached: [String: NetworkPost] = [root.hash: root]
        var queue = [root.hash]
        while let next = queue.popLast() {
            for child in children[next] ?? [] where reached[child.hash] == nil {
                reached[child.hash] = child
                queue.append(child.hash)
            }
        }
        func kids(_ hash: String) -> [NetworkPost] { (children[hash] ?? []).filter { reached[$0.hash] != nil } }
        func descendants(_ hash: String) -> [NetworkPost] {
            var found: [NetworkPost] = []
            var stack = kids(hash)
            while let next = stack.popLast() {
                found.append(next)
                stack.append(contentsOf: kids(next.hash))
            }
            return found
        }

        let open = reached[focus] ?? root
        self.focus = open

        // The chain from the post down to what the open reply answers.
        var chain: [NetworkPost] = []
        var cursor = open.parent.flatMap { reached[$0] }
        while let post = cursor, open.hash != root.hash {
            chain.insert(post, at: 0)
            cursor = post.hash == root.hash ? nil : post.parent.flatMap { reached[$0] }
        }
        if chain.count > 2 && !wholeChain {
            ancestors = [.post(chain[0], above: false, below: true), .earlier, .post(chain[chain.count - 1], above: true, below: true)]
        } else {
            ancestors = chain.enumerated().map { index, post in .post(post, above: index > 0, below: true) }
        }

        stacks = kids(open.hash).map { reply in
            let under = descendants(reply.hash)
            guard let newest = under.max(by: order) else { return [.post(reply, above: false, below: false)] }
            let last = under.first { $0.hash == lit } ?? newest
            let between = last.parent == reply.hash ? nil : last.parent.flatMap { reached[$0] }
            let shown = Set([last.hash, between?.hash].compactMap { $0 })
            var rows: [Row] = [.post(reply, above: false, below: true)]
            if under.contains(where: { !shown.contains($0.hash) }) { rows.append(.more(reply)) }
            if let between { rows.append(.post(between, above: true, below: true)) }
            rows.append(.post(last, above: true, below: false))
            return rows
        }
    }

    /// Every post shown, for finding one to scroll to or light.
    var shown: [NetworkPost] {
        ([.post(focus, above: false, below: false)] + ancestors + stacks.flatMap { $0 }).compactMap {
            if case .post(let post, _, _) = $0 { post } else { nil }
        }
    }
}
