import Foundation

/// Each network as last read, one file a network in Caches: Home's feed, Activity, and the members whose
/// names and pictures their rows show. A launch, or coming back to a network, shows it at once while the
/// first read goes; it never counts as read. The system may clear it; the next read writes it again.
/// Leaving or forgetting a network takes its file, and Start Over takes them all.
struct KeptNetwork: Sendable {
    struct Kept: Codable, Equatable, Sendable {
        var items: [NetworkActivity.Item] = []
        var members: [NetworkMember] = []
        var threads: [NetworkThread] = []
        /// Who joined, as Activity last read them.
        var joins: [NetworkJoin] = []
        /// The posts that didn't check out, which a post's own coding leaves out, so they come back
        /// hidden (`NetworkCheck.hiding`).
        var hidden: [String] = []
        /// When the feed was read, for "Showing posts from 5 minutes ago."
        var read: Date?

        init(items: [NetworkActivity.Item] = [], members: [NetworkMember] = [], threads: [NetworkThread] = [],
             joins: [NetworkJoin] = [], read: Date? = nil) {
            self.items = items.map(Self.stripped)
            self.members = members
            self.threads = threads.map {
                NetworkThread(post: Self.stripped($0.post), replies: $0.replies.map(Self.stripped), more: $0.more)
            }
            self.joins = joins
            self.read = read
            hidden = threads.flatMap { [$0.post] + $0.replies }.filter(\.hidden).map(\.hash)
        }

        /// Signed protobuf bytes aren't re-checked when loading a kept copy; `hidden` carries the verdicts.
        private static func stripped(_ post: NetworkPost) -> NetworkPost {
            var copy = post
            copy.message = nil
            for index in copy.embeds.indices where copy.embeds[index].post != nil {
                copy.embeds[index].post?.message = nil
                if let nested = copy.embeds[index].post?.embeds {
                    copy.embeds[index].post?.embeds = nested.map { embed in
                        var item = embed
                        item.post?.message = nil
                        return item
                    }
                }
            }
            return copy
        }

        private static func stripped(_ item: NetworkActivity.Item) -> NetworkActivity.Item {
            var copy = item
            copy.post = stripped(copy.post)
            copy.parent = copy.parent.map(stripped)
            return copy
        }

        /// The feed as it showed, each post that didn't check out hidden in its place again.
        var shownThreads: [NetworkThread] {
            guard !hidden.isEmpty else { return threads }
            let hidden = Set(hidden)
            let shown = { (post: NetworkPost) in hidden.contains(post.hash) ? NetworkCheck.hiding(post) : post }
            return threads.map { NetworkThread(post: shown($0.post), replies: $0.replies.map(shown), more: $0.more) }
        }
    }

    private final class Writer: @unchecked Sendable {
        let queue = DispatchQueue(label: "tech.fatline.kept-network", qos: .utility)
        let lock = NSLock()
        var pending: [String: Kept] = [:]
        var writing: [String: Kept] = [:]
        /// Moves for one network when it's saved now or forgotten, so its background write in flight is
        /// dropped, and another network's isn't.
        var versions: [String: UInt64] = [:]
        /// Moves when every network is forgotten.
        var generation: UInt64 = 0

        /// What a write in flight for `key` checks it still matches before it lands. Call under `lock`.
        func stamp(_ key: String) -> (UInt64, UInt64) { (versions[key, default: 0], generation) }
    }

    static let shared = KeptNetwork(folder: Platform.keptNetworksFolder)

    let folder: URL
    private let writer = Writer()

    init(folder: URL) {
        self.folder = folder
    }

    func load(_ host: String) -> Kept {
        let key = fileName(host)
        if let inMemory = writer.lock.withLock({ writer.pending[key] ?? writer.writing[key] }) {
            return inMemory
        }
        guard let data = try? Data(contentsOf: file(host)), let kept = try? JSONDecoder().decode(Kept.self, from: data) else { return Kept() }
        return kept
    }

    func save(_ kept: Kept, for host: String) {
        let key = fileName(host)
        writer.lock.withLock {
            writer.pending[key] = nil
            writer.writing[key] = nil
            writer.versions[key, default: 0] &+= 1
        }
        let folder = self.folder
        let target = file(host)
        writer.queue.sync {
            guard let data = try? JSONEncoder().encode(kept) else { return }
            try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try? data.write(to: target, options: .atomic)
        }
    }

    func saveAsync(_ kept: Kept, for host: String) {
        let key = fileName(host)
        let shouldDispatch = writer.lock.withLock {
            let idle = writer.pending[key] == nil && writer.writing[key] == nil
            writer.pending[key] = kept
            return idle
        }
        guard shouldDispatch else { return }
        let folder = self.folder
        let target = file(host)
        let writer = self.writer
        writer.queue.async {
            while true {
                let step: (kept: Kept, stamp: (UInt64, UInt64))? = writer.lock.withLock {
                    guard let next = writer.pending.removeValue(forKey: key) else {
                        writer.writing[key] = nil
                        return nil
                    }
                    writer.writing[key] = next
                    return (next, writer.stamp(key))
                }
                guard let step else { return }
                let encoded = try? JSONEncoder().encode(step.kept)
                let stillValid = writer.lock.withLock { writer.stamp(key) == step.stamp }
                if stillValid, let data = encoded {
                    try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                    try? data.write(to: target, options: .atomic)
                }
            }
        }
    }

    func forget(_ host: String) {
        let key = fileName(host)
        writer.lock.withLock {
            writer.pending[key] = nil
            writer.writing[key] = nil
            writer.versions[key, default: 0] &+= 1
        }
        let target = file(host)
        writer.queue.sync {
            try? FileManager.default.removeItem(at: target)
        }
    }

    func forgetAll() {
        writer.lock.withLock {
            writer.pending.removeAll()
            writer.writing.removeAll()
            writer.generation &+= 1
        }
        let folder = self.folder
        writer.queue.sync {
            try? FileManager.default.removeItem(at: folder)
        }
    }

    /// A host is letters, digits, dots, hyphens, and for a local demo a port, so anything else becomes `_`.
    private func fileName(_ host: String) -> String {
        String(host.lowercased().map { $0.isLetter || $0.isNumber || $0 == "." || $0 == "-" ? $0 : "_" }) + ".json"
    }

    private func file(_ host: String) -> URL {
        folder.appending(path: fileName(host))
    }
}
