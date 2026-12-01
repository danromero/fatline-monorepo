import CryptoKit
import Foundation

// Phase 7 of design/private-networks-plan.md: the app checks what a network's server sends, so a post
// can't be changed on its way, and each post is signed by a key the network let in (docs/NETWORK.md,
// "What the admin can and can't do"). Each post's hash and signature are checked every time it arrives.
// Each key that signs posts is checked once and the answer kept: the device key approved the network key
// for this network. Past that, the network's word that it let the device key in is all there is: the
// check shows a post came from a key the network let in, not that the network is honest. Since Fatline
// left Farcaster nothing outside the network is asked (design/left-farcaster-plan.md, After A6).
// Signatures can't stop a server hiding or deleting posts, and they don't cover what isn't signed: link
// previews, pictures' bytes, counts, likes, usernames, and a reply's root. One post isn't signed at all:
// feedback's reply, from FID 0 (`NetworkPost.isFeedback`), which the network writes and shows as
// feedback, never as a member (design/feedback-replies-plan.md).

/// How a network key that signed a post was approved (`GET /keys/{key}`), as the network answers.
struct NetworkKeyApproval: Decodable, Sendable {
    struct DeviceApproval: Decodable, Sendable {
        let issuedAt: Int64
        let signature: String
    }

    let fid: UInt64
    let key: String
    let issued: Int64
    /// The device key's Ed25519 signature of `NetworkMessages.networkKeyText`.
    let signature: String
    let deviceKey: String
    /// How the device key was let in, as the network kept it. Not checked: the network's word.
    let deviceApproval: DeviceApproval
    /// How the network came to trust the device key (docs/NETWORK.md, Accounts): `invite`, `passkey`,
    /// `device`, `admin`, or `custody` for a member whose recovery phrase approved it before the network
    /// left Farcaster. The app takes the network's word for each.
    var how: String?
}

/// A post or reply as its author signed it: a Farcaster CAST_ADD with no network field (docs/NETWORK.md,
/// Messages), read only once its hash and signature check out.
struct SignedNetworkPost: Equatable, Sendable {
    struct CastID: Equatable, Sendable {
        let fid: UInt64
        let hash: Data
    }

    enum Embed: Equatable, Sendable {
        case url(String)
        case post(CastID)
    }

    static let farcasterEpoch: Int64 = 1_609_459_200

    let hash: Data
    /// The network key that signed it.
    let signer: Data
    let fid: UInt64
    /// Unix seconds.
    let time: Int64
    /// The text with each mention taken out, as Farcaster signs it.
    let text: Data
    let mentions: [UInt64]
    /// Where each mention goes, in bytes into `text`.
    let positions: [UInt64]
    let parent: CastID?
    let embeds: [Embed]
    /// Marked a story in `parent_url` (7), which nothing else may set: one line or one picture, no
    /// mentions, and no parent (docs/NETWORK.md, Stories).
    let story: Bool

    init?(base64: String?) {
        guard let base64, base64.utf8.count <= 8192, let message = Data(base64Encoded: base64) else { return nil }
        self.init(message: message)
    }

    /// Nil unless the message's BLAKE3 hash and Ed25519 signature check out and it's a post this
    /// network's rules allow, field for field, as the server checks what it takes.
    init?(message: Data) {
        guard let fields = ProtobufFields(message), fields.only([1, 2, 3, 4, 5, 6, 7]),
              fields.varint(3) == 1, fields.varint(5) == 1,
              let hash = fields.bytes(2), hash.count == 20,
              let signature = fields.bytes(4), signature.count == 64,
              let signer = fields.bytes(6), signer.count == 32 else { return nil }
        // The same MessageData in both places, when both are there.
        let data: Data
        switch (fields.bytes(1), fields.bytes(7)) {
        case let (one?, seven?) where one == seven: data = one
        case let (one?, nil): data = one
        case let (nil, seven?): data = seven
        default: return nil
        }
        guard Self.blake3(data) == hash,
              let key = try? Curve25519.Signing.PublicKey(rawRepresentation: signer),
              key.isValidSignature(signature, for: hash) else { return nil }

        guard let messageData = ProtobufFields(data), messageData.only([1, 2, 3, 4, 5]),
              messageData.varint(1) == 1, let fid = messageData.varint(2), fid > 0,
              let timestamp = messageData.varint(3), timestamp <= UInt64(UInt32.max),
              messageData.count(4) == 0 || messageData.varint(4) == 0,
              let body = messageData.bytes(5).flatMap(ProtobufFields.init), body.only([2, 3, 4, 5, 6, 7]),
              let mentions = body.packed(2), let positions = body.packed(5), mentions.count == positions.count else { return nil }
        guard body.count(4) == 0 || body.bytes(4) != nil else { return nil }
        let text = body.bytes(4) ?? Data()
        guard positions.enumerated().allSatisfy({ $1 <= UInt64(text.count) && ($0 == 0 || $1 >= positions[$0 - 1]) }) else { return nil }

        var parent: CastID?
        if body.count(3) > 0 {
            guard body.count(3) == 1, let id = body.bytes(3).flatMap(Self.castID) else { return nil }
            parent = id
        }
        var embeds: [Embed] = []
        for value in body.all(6) {
            guard case .bytes(let bytes) = value, let embed = ProtobufFields(bytes), embed.only([1, 2]),
                  embed.count(1) + embed.count(2) == 1 else { return nil }
            if let url = embed.bytes(1) {
                guard let link = String(data: url, encoding: .utf8) else { return nil }
                embeds.append(.url(link))
            } else if let id = embed.bytes(2).flatMap(Self.castID) {
                embeds.append(.post(id))
            } else {
                return nil
            }
        }
        guard embeds.count <= NetworkMessages.maxEmbeds else { return nil }
        // A `parent_url` only as the story mark, which takes no parent, mentions, or more than one picture.
        let story = body.count(7) > 0
        if story {
            guard body.bytes(7) == Data(NetworkStories.mark.utf8), parent == nil, mentions.isEmpty, embeds.count <= 1,
                  embeds.allSatisfy({ if case .url = $0 { true } else { false } }) else { return nil }
        }

        self.hash = hash
        self.signer = signer
        self.fid = fid
        self.time = Int64(timestamp) + Self.farcasterEpoch
        self.text = text
        self.mentions = mentions
        self.positions = positions
        self.parent = parent
        self.embeds = embeds
        self.story = story
    }

    private static func castID(_ bytes: Data) -> CastID? {
        guard let fields = ProtobufFields(bytes), fields.only([1, 2]), let fid = fields.varint(1),
              let hash = fields.bytes(2), hash.count == 20 else { return nil }
        return CastID(fid: fid, hash: hash)
    }

    private static func blake3(_ data: Data) -> Data {
        var hasher = blake3_hasher()
        blake3_hasher_init(&hasher)
        data.withUnsafeBytes { blake3_hasher_update(&hasher, $0.baseAddress, $0.count) }
        var hash = [UInt8](repeating: 0, count: 20)
        blake3_hasher_finalize(&hasher, &hash, hash.count)
        return Data(hash)
    }

    /// The text as the network shows it, each mention put back as @username, as the server's
    /// `joinMentions` does. The usernames come from the network; only the FIDs are signed.
    func shownText(usernames: [UInt64: String]) -> String {
        var shown = ""
        var at = 0
        for (index, position) in positions.enumerated() {
            shown += String(decoding: text.subdata(in: at..<Int(position)), as: UTF8.self)
            shown += "@" + (usernames[mentions[index]] ?? "!\(mentions[index])")
            at = Int(position)
        }
        return shown + String(decoding: text.subdata(in: at..<text.count), as: UTF8.self)
    }

    /// Each FID mentioned, once, in the order first mentioned, as the network lists them.
    var mentioned: [UInt64] {
        var seen: Set<UInt64> = []
        return mentions.filter { seen.insert($0).inserted }
    }
}

/// Reads the protobuf fields of a message, keeping each value as it came.
struct ProtobufFields {
    enum Value: Equatable {
        case varint(UInt64)
        case bytes(Data)
    }

    private(set) var fields: [(number: UInt64, value: Value)] = []

    init?(_ data: Data) {
        let bytes = [UInt8](data)
        var index = 0
        func varint() -> UInt64? {
            var value: UInt64 = 0
            var shift: UInt64 = 0
            while index < bytes.count, shift < 64 {
                let byte = bytes[index]
                index += 1
                value |= UInt64(byte & 0x7F) << shift
                if byte & 0x80 == 0 { return value }
                shift += 7
            }
            return nil
        }
        while index < bytes.count {
            guard let key = varint(), key >> 3 > 0 else { return nil }
            switch key & 7 {
            case 0:
                guard let value = varint() else { return nil }
                fields.append((key >> 3, .varint(value)))
            case 2:
                guard let length = varint(), length <= UInt64(bytes.count - index) else { return nil }
                fields.append((key >> 3, .bytes(Data(bytes[index..<index + Int(length)]))))
                index += Int(length)
            default:
                return nil
            }
        }
    }

    func all(_ number: UInt64) -> [Value] { fields.filter { $0.number == number }.map(\.value) }
    func count(_ number: UInt64) -> Int { all(number).count }
    /// Whether every field is one of these.
    func only(_ numbers: Set<UInt64>) -> Bool { fields.allSatisfy { numbers.contains($0.number) } }

    /// A field that's there once, as a number. Nil if it's missing, repeated, or bytes.
    func varint(_ number: UInt64) -> UInt64? {
        guard case .varint(let value)? = single(number) else { return nil }
        return value
    }

    /// A field that's there once, as bytes. Nil if it's missing, repeated, or a number.
    func bytes(_ number: UInt64) -> Data? {
        guard case .bytes(let value)? = single(number) else { return nil }
        return value
    }

    /// A packed list of numbers, empty when the field is missing. Nil if it's malformed.
    func packed(_ number: UInt64) -> [UInt64]? {
        switch all(number).count {
        case 0: return []
        case 1:
            guard let data = bytes(number), let list = ProtobufFields.numbers(data) else { return nil }
            return list
        default: return nil
        }
    }

    private func single(_ number: UInt64) -> Value? {
        let values = all(number)
        return values.count == 1 ? values[0] : nil
    }

    private static func numbers(_ data: Data) -> [UInt64]? {
        // A packed list is varints back to back, which read like fields of field number zero would.
        var numbers: [UInt64] = []
        var value: UInt64 = 0
        var shift: UInt64 = 0
        for byte in data {
            guard shift < 64 else { return nil }
            value |= UInt64(byte & 0x7F) << shift
            if byte & 0x80 == 0 {
                numbers.append(value)
                value = 0
                shift = 0
            } else {
                shift += 7
            }
        }
        return shift == 0 ? numbers : nil
    }
}

extension NetworkPost {
    /// Whether what the network says of this post is what its author signed: its hash, author, time,
    /// text and mentions, whom it answers, and each attachment it shows. The network may leave an
    /// attachment out, such as a picture it no longer has, but can't add one.
    func says(_ signed: SignedNetworkPost, host: String) -> Bool {
        guard !deleted, hash.lowercased() == signed.hash.hex, fid == signed.fid, time == signed.time, isStory == signed.story,
              parent?.lowercased() == signed.parent?.hash.hex, parentFid.map({ $0 == signed.parent?.fid }) ?? true,
              mentions.map(\.fid) == signed.mentioned else { return false }
        let usernames = Dictionary(mentions.map { ($0.fid, $0.username) }, uniquingKeysWith: { first, _ in first })
        guard text == signed.shownText(usernames: usernames) else { return false }
        // The story it says it replies to is one it quotes, so a network can't put a post under a story.
        if let storyReply, !signed.embeds.contains(where: { embed in
            if case .post(let id) = embed { return id.fid == storyReply.fid && id.hash.hex == storyReply.hash.lowercased() }
            return false
        }) {
            return false
        }
        var rest = signed.embeds[...]
        for embed in embeds {
            guard let index = rest.firstIndex(where: { embed.matches($0, host: host) }) else { return false }
            rest = rest[(index + 1)...]
        }
        return true
    }

    /// A placeholder, as the network leaves where a post with replies was deleted: nothing in it to check.
    var isEmptyPlaceholder: Bool { deleted && text.isEmpty && mentions.isEmpty && embeds.isEmpty }

    /// Feedback's reply, saying a fix is live: FID 0, which no Farcaster account can have, and never a
    /// story. The network writes it and nobody signs it, so it skips the hash, signature, and key checks.
    /// It always shows as feedback: the server can make up posts as feedback, never as a member
    /// (docs/NETWORK.md, Feedback). Every other post is checked as before.
    var isFeedback: Bool { fid == MentionSuggestions.feedbackFID && !isStory }
}

extension NetworkPost.Embed {
    func matches(_ signed: SignedNetworkPost.Embed, host: String) -> Bool {
        switch (type, signed) {
        case ("image", .url(let link)):
            // A picture's address in a signed post is the network's own `https://<host>/m/<id>`.
            return url == link && link.hasPrefix("https://\(host)/m/")
        case ("link", .url(let link)):
            // A link to a post here may come with that post, which must be the one it names.
            return url == link && post.map { quoted in
                URL(string: link).flatMap(PostLink.init)?.hash == quoted.hash.lowercased()
            } ?? true
        case ("post", .post(let id)):
            return hash?.lowercased() == id.hash.hex && post.map { $0.hash.lowercased() == id.hash.hex && $0.fid == id.fid } ?? true
        default:
            return false
        }
    }
}

extension NetworkPost.Quoted {
    /// Whether the quoted post the network shows is what its author signed: its text and mentions, when
    /// the network says, and its pictures, which it may leave out but can't add.
    func says(_ signed: SignedNetworkPost, host: String) -> Bool {
        let named = mentions ?? []
        let usernames = Dictionary(named.map { ($0.fid, $0.username) }, uniquingKeysWith: { first, _ in first })
        guard hash.lowercased() == signed.hash.hex, !signed.story, fid == signed.fid, time.map({ $0 == signed.time }) ?? true,
              named.map(\.fid) == signed.mentioned, text == signed.shownText(usernames: usernames) else { return false }
        var rest = signed.embeds[...]
        for embed in embeds ?? [] {
            guard embed.type == "image", let index = rest.firstIndex(where: { embed.matches($0, host: host) }) else { return false }
            rest = rest[(index + 1)...]
        }
        return true
    }
}

/// What a check found: the posts and quoted posts that don't check out, and those whose key couldn't
/// be checked yet, which show. A post that doesn't check out keeps its place, as "Post hidden", so
/// replies under it keep theirs; in Activity it's left out.
struct NetworkCheck: Equatable, Sendable {
    var posts: Set<String> = []
    var quotes: Set<String> = []
    var unchecked: Set<String> = []

    static let none = NetworkCheck()

    func fails(_ post: NetworkPost) -> Bool { posts.contains(post.hash.lowercased()) }

    /// The post without a quoted post that doesn't check out, which then shows as no quote.
    func cleaned(_ post: NetworkPost) -> NetworkPost {
        guard !quotes.isEmpty, post.embeds.contains(where: { $0.post.map { quotes.contains($0.hash.lowercased()) } ?? false }) else { return post }
        var post = post
        post.embeds = post.embeds.map { embed in
            var embed = embed
            if let quoted = embed.post, quotes.contains(quoted.hash.lowercased()) { embed.post = nil }
            return embed
        }
        return post
    }

    /// A post that doesn't check out, as it shows: hidden, with only where it sits, so nothing the
    /// network made up or changed shows, not even whose it says it is.
    static func hiding(_ post: NetworkPost) -> NetworkPost {
        NetworkPost(hash: post.hash, fid: post.fid, time: post.time, text: "", mentions: [], parent: post.parent,
                    parentFid: post.parentFid, root: post.root, embeds: [], replies: post.replies, likes: 0, liked: false,
                    deleted: false, message: nil, hidden: true)
    }

    /// The posts as they show: each that doesn't check out hidden in its place.
    func shown(_ posts: [NetworkPost]) -> [NetworkPost] { posts.map(shown) }

    func shown(_ post: NetworkPost) -> NetworkPost { fails(post) ? Self.hiding(post) : cleaned(post) }

    /// The feed as it shows: a post or reply that doesn't check out hidden in its place in its stack.
    func shown(_ threads: [NetworkThread]) -> [NetworkThread] {
        threads.map { NetworkThread(post: shown($0.post), replies: shown($0.replies), more: $0.more) }
    }

    /// Activity without items whose post doesn't check out. A reply's parent that doesn't is left out.
    func kept(_ items: [NetworkActivity.Item]) -> [NetworkActivity.Item] {
        items.compactMap { item in
            guard !fails(item.post) else { return nil }
            var item = item
            item.post = cleaned(item.post)
            item.parent = item.parent.flatMap { fails($0) ? nil : cleaned($0) }
            return item
        }
    }
}

/// Checks what networks send against their authors' signatures and keys. One for the app; each key's
/// answer is kept, so a key is checked once.
actor NetworkSignatures {
    enum KeyVerdict: Equatable, Sendable {
        /// The device key approved this network key, for this FID, on this network.
        case good(fid: UInt64)
        /// The network's answer doesn't check out, or it says it doesn't know the key.
        case bad
        /// Couldn't ask the network just now, or its check is taking longer than `keyWait`.
        /// Posts it signed show. One that couldn't be asked is asked again a minute later.
        case unknown
    }

    static let shared = NetworkSignatures()

    private let kept: NetworkCheckedKeys
    private let keyWait: Duration
    private let now: @Sendable () -> Date
    private var verdicts: [String: KeyVerdict] = [:]
    /// Checks under way.
    private var checking: [String: Task<KeyVerdict, Never>] = [:]
    /// Keys that couldn't be checked, and when to ask again, so a network that isn't answering doesn't
    /// hold up every read.
    private var askAgain: [String: Date] = [:]
    private var verifiedMessages: [String: SignedNetworkPost] = [:]
    private var verifiedOrder: [String] = []
    private static let verifiedMessageLimit = 2000
    /// How long a key that couldn't be checked counts as unknown before it's asked again.
    static let unknownLifetime: TimeInterval = 60

    /// `keyWait` is how long a read waits for a new key's check, which asks the network. Past it the key
    /// counts as unknown for that read, its posts show, and the check carries on, so the next read has
    /// its answer. A slow check took Activity and the feed with it.
    init(kept: NetworkCheckedKeys = .shared, keyWait: Duration = .seconds(1), now: @escaping @Sendable () -> Date = { .now }) {
        self.kept = kept
        self.keyWait = keyWait
        self.now = now
    }

    /// Checks posts from the network `client` reads, quoted posts in them too, and says which don't check
    /// out. Every copy is checked, since the same post can come in the feed and in Activity, and one
    /// that doesn't check out hides every copy of its hash.
    func check(_ posts: [NetworkPost], client: NetworkClient) async -> NetworkCheck {
        let host = client.membership.host
        var result = NetworkCheck()
        /// Each key to check, and the posts it signed with the FID each names.
        var signed: [Data: [(hash: String, fid: UInt64, quote: Bool)]] = [:]
        var seen: Set<NetworkPost> = []
        for post in posts where seen.insert(post).inserted {
            if post.deleted {
                if !post.isEmptyPlaceholder { result.posts.insert(post.hash.lowercased()) }
                continue
            }
            // Feedback's posts have nothing signed to check, here or quoted (`isFeedback`). A member's post
            // that one quotes is checked as anywhere.
            if !post.isFeedback {
                guard let message = verifiedPost(base64: post.message), post.says(message, host: host) else {
                    result.posts.insert(post.hash.lowercased())
                    continue
                }
                signed[message.signer, default: []].append((post.hash.lowercased(), message.fid, false))
            }
            for quoted in post.embeds.compactMap(\.post) where quoted.fid != MentionSuggestions.feedbackFID {
                guard let message = verifiedPost(base64: quoted.message), quoted.says(message, host: host) else {
                    result.quotes.insert(quoted.hash.lowercased())
                    continue
                }
                signed[message.signer, default: []].append((quoted.hash.lowercased(), message.fid, true))
            }
        }
        var verdicts: [Data: KeyVerdict] = [:]
        await withTaskGroup(of: (Data, KeyVerdict).self) { group in
            for key in signed.keys {
                group.addTask { (key, await self.verdict(key, host: host, client: client)) }
            }
            for await (key, verdict) in group { verdicts[key] = verdict }
        }
        for (key, posts) in signed {
            for post in posts {
                let good: Bool
                switch verdicts[key] ?? .unknown {
                case .good(let fid): good = fid == post.fid
                case .bad: good = false
                case .unknown:
                    good = true
                    result.unchecked.insert(post.hash)
                }
                if !good {
                    if post.quote { result.quotes.insert(post.hash) } else { result.posts.insert(post.hash) }
                }
            }
        }
        return result
    }

    /// What's known of a network key, checking it if it's new, for up to `keyWait`.
    func verdict(_ key: Data, host: String, client: NetworkClient) async -> KeyVerdict {
        let id = "\(host) \(key.hex)"
        if let known = verdicts[id] { return known }
        if let fid = kept.fid(id) {
            verdicts[id] = .good(fid: fid)
            return .good(fid: fid)
        }
        if let later = askAgain[id], now() < later { return .unknown }
        let task = checking[id] ?? start(key, id: id, host: host, client: client)
        return await briefly(task)
    }

    /// Checks a key in a task of its own, which keeps the answer however long it takes.
    private func start(_ key: Data, id: String, host: String, client: NetworkClient) -> Task<KeyVerdict, Never> {
        let task = Task {
            let verdict = await self.check(key, host: host, client: client)
            self.settle(id, verdict)
            return verdict
        }
        checking[id] = task
        return task
    }

    private func settle(_ id: String, _ verdict: KeyVerdict) {
        checking[id] = nil
        askAgain[id] = nil
        switch verdict {
        case .good(let fid):
            verdicts[id] = verdict
            kept.keep(id, fid: fid)
        case .bad:
            verdicts[id] = verdict
        case .unknown:
            askAgain[id] = now().addingTimeInterval(Self.unknownLifetime)
        }
    }

    /// The check's answer, or unknown if it takes longer than `keyWait`. The check goes on either way.
    private func briefly(_ task: Task<KeyVerdict, Never>) async -> KeyVerdict {
        let (answers, answer) = AsyncStream.makeStream(of: KeyVerdict.self)
        Task { answer.yield(await task.value) }
        let timer = Task { [keyWait] in
            try? await Task.sleep(for: keyWait)
            answer.yield(.unknown)
        }
        defer {
            answer.finish()
            timer.cancel()
        }
        for await verdict in answers { return verdict }
        return .unknown
    }

    private func check(_ key: Data, host: String, client: NetworkClient) async -> KeyVerdict {
        let approval: NetworkKeyApproval
        do {
            approval = try await client.keyApproval(key.hex)
        } catch NetworkError.server(status: 404, _) {
            // The network says it doesn't know the key that signed a post it sent.
            return .bad
        } catch {
            return .unknown
        }
        guard approval.key.lowercased() == key.hex,
              let deviceKey = Data(hex: approval.deviceKey.lowercased()), deviceKey.count == 32,
              let signature = Data(hex: approval.signature.lowercased()), signature.count == 64,
              let publicKey = try? Curve25519.Signing.PublicKey(rawRepresentation: deviceKey) else { return .bad }
        let text = NetworkMessages.networkKeyText(host: host, fid: approval.fid, networkKey: key, issued: approval.issued)
        guard publicKey.isValidSignature(signature, for: Data(text.utf8)) else { return .bad }
        // The device key approved this network key for this network. Past that, the network's word that
        // it let the device key in is all there is, so the post shows: a check says it came from a key the
        // network let in, not that the network is honest.
        return .good(fid: approval.fid)
    }

    /// Verifies a signed message once and caches the parsed `SignedNetworkPost` by its base64 bytes.
    /// Callers must still check `post.says(...)` and the signer's key verdict on every `NetworkPost`.
    private func verifiedPost(base64: String?) -> SignedNetworkPost? {
        guard let base64, base64.utf8.count <= 8192 else { return nil }
        if let cached = verifiedMessages[base64] { return cached }
        guard let verified = SignedNetworkPost(base64: base64) else { return nil }
        if verifiedMessages.count >= Self.verifiedMessageLimit {
            let drop = Self.verifiedMessageLimit / 2
            for old in verifiedOrder.prefix(drop) { verifiedMessages.removeValue(forKey: old) }
            verifiedOrder.removeFirst(drop)
        }
        verifiedMessages[base64] = verified
        verifiedOrder.append(base64)
        return verified
    }
}

/// Network keys that checked out, kept between launches, so each is checked once.
final class NetworkCheckedKeys: @unchecked Sendable {
    static let shared = NetworkCheckedKeys(defaultsKey: "networkCheckedKeys" + DevProfile.suffix)
    /// Past this many, the list starts again, so it can't grow without end.
    static let limit = 2000

    private let lock = NSLock()
    private let defaultsKey: String?
    private var keys: [String: UInt64]

    /// Kept in UserDefaults under `defaultsKey`, or only in memory without one.
    init(defaultsKey: String?) {
        self.defaultsKey = defaultsKey
        let stored = defaultsKey.flatMap { UserDefaults.standard.dictionary(forKey: $0) as? [String: Int] } ?? [:]
        keys = stored.compactMapValues { $0 > 0 ? UInt64($0) : nil }
    }

    func fid(_ id: String) -> UInt64? { lock.withLock { keys[id] } }

    func keep(_ id: String, fid: UInt64) {
        lock.withLock {
            if keys.count >= Self.limit { keys = [:] }
            keys[id] = fid
            if let defaultsKey { UserDefaults.standard.set(keys.mapValues { Int($0) }, forKey: defaultsKey) }
        }
    }

    func forgetAll() {
        lock.withLock {
            keys = [:]
            if let defaultsKey { UserDefaults.standard.removeObject(forKey: defaultsKey) }
        }
    }
}
