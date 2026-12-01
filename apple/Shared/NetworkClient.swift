import CryptoKit
import Foundation

/// This device's key for Fatline networks, approved once by the account's custody address.
struct NetworkDevice: Codable, Sendable {
    let fid: UInt64
    let custody: String
    let key: Data
    let issuedAt: Int64
    let signature: String

    var signingKey: Curve25519.Signing.PrivateKey {
        get throws { try Curve25519.Signing.PrivateKey(rawRepresentation: key) }
    }
}

/// One network this device has joined or asked to join.
struct NetworkMembership: Codable, Hashable, Identifiable, Sendable {
    enum Status: String, Codable, Sendable { case approved, pending, refused }

    let host: String
    let fid: UInt64
    let key: Data
    let issued: Int64
    let approval: String
    var status: Status
    var token: String?
    var expires: Int64?
    var name: String?
    var isAdmin = false
    /// A link to the network's picture, or nil for its first letter.
    var icon: String?
    /// True once the network has let this account in, so a refusal after that reads as being removed.
    var wasApproved: Bool?
    /// What this device hears from the network. Nil is the default: all posts, and for an admin, join
    /// requests and reports.
    var pushChoices: PushChoices?
    /// What the network lets a screenshot show, as it last said, so a launch hides what it should
    /// before the network answers. Nil until it says.
    var screenshots: ScreenshotRule?
    /// This device's key for this network alone, for an account the network keeps itself or a device a
    /// passkey let in: it approves this device's network keys here, with no custody address behind it
    /// (docs/NETWORK.md, Accounts). Nil for a Farcaster account's membership, whose device key is the
    /// one `NetworkDevice` holds for every network.
    var ownDeviceKey: Data?
    /// The username the network gave this account as it let this device in, for the first run's
    /// screens before the network's first read. Nil for a Farcaster account's.
    var username: String?
    /// Whether the network keeps accounts of its own and takes passkeys (`GET /` says
    /// `"accounts": true`), as it last said. Nil until it says.
    var accounts: Bool?
    /// Whether members can make passkeys there (`GET /` says `"passkeys": true`, or `"accounts": true`, which
    /// implies it), as it last said. Nil until it says.
    var passkeys: Bool?
    /// When the network left Farcaster (`GET /` or `GET /network` says `leftFarcaster`), as first heard, or
    /// nil until it says. Kept for good: a network that stops saying it is still taken as left, and only
    /// joining again starts over (docs/NETWORK.md, Leaving Farcaster). From then the app takes the network's
    /// word for every member's keys there (NetworkSignatures), and its members are all accounts it keeps.
    var leftFarcaster: Int64?

    var id: String { host }
    /// An account whose device key is this network's alone: no recovery phrase or other network shares it.
    var hasOwnDevice: Bool { ownDeviceKey != nil }
    /// A Farcaster account's membership on a network that hasn't left Farcaster: the recovery phrase is the
    /// way in, and a passkey waits for the move. Once the network has left, the account is the network's.
    var onFarcaster: Bool { !hasOwnDevice && leftFarcaster == nil }

    /// This membership saved over `old`, keeping when the network left Farcaster, which a copy made before
    /// the app heard doesn't have: one way, whatever saves last.
    func keepingLeft(of old: NetworkMembership?) -> NetworkMembership {
        guard leftFarcaster == nil, let left = old?.leftFarcaster else { return self }
        var kept = self
        kept.leftFarcaster = left
        return kept
    }
    /// Whether members can make passkeys on this network, as it last said.
    var takesPasskeys: Bool { accounts == true || passkeys == true }
    /// What a screenshot of the network may show on this device. A network that hasn't let you in shows
    /// nothing of its own, and its admins see everything, so they can screenshot a bug ([owner],
    /// November 27, 2026).
    var screenshotRule: ScreenshotRule {
        status == .approved && !isAdmin ? screenshots ?? .allowed : .allowed
    }
    /// Refused after being let in: the admin removed this account. Only a member has a name for the
    /// network, which covers memberships saved before `wasApproved`.
    var removed: Bool { status == .refused && (wasApproved == true || name != nil) }
    /// Where a network that hasn't let you in stands, for menus and lists.
    var standing: String? {
        switch status {
        case .approved: nil
        case .pending: "Waiting"
        case .refused: removed ? "Removed" : "Not approved"
        }
    }
    var title: String { name ?? host }
    /// The name with the host beside it, for menus and Settings, so a network can't pass for another.
    var label: String { name.map { "\($0) · \(host)" } ?? host }

    /// The name a network gives itself, if the app shows it: at most 64 characters, nothing hidden or
    /// reversed, and not "Farcaster", an address, or another network's name or address, so one
    /// network can't pass for another. Otherwise the app shows the host.
    static func acceptedName(_ given: String?, host: String, others: [NetworkMembership]) -> String? {
        guard let name = given?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty, name.count <= 64,
              !name.unicodeScalars.contains(where: hides) else { return nil }
        // Something like "net.example.com" reads as an address.
        if !name.contains(" "), name.contains("."), name.lowercased() != host { return nil }
        let fold = { (text: String) in text.folding(options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive], locale: nil) }
        let taken = ["Farcaster", "Fatline"] + others.filter { $0.host != host }.flatMap { [$0.title, $0.host] }
        return taken.contains { fold($0) == fold(name) } ? nil : name
    }

    /// Characters that show as nothing or reorder text: controls, format characters, and Hangul
    /// fillers. The zero-width joiner and non-joiner, and emoji tags, stay.
    private static func hides(_ scalar: Unicode.Scalar) -> Bool {
        if scalar.value == 0x200C || scalar.value == 0x200D || (0xE0020...0xE007F).contains(scalar.value) { return false }
        switch scalar.properties.generalCategory {
        case .control, .format: return true
        default: return [0x115F, 0x1160, 0x3164, 0xFFA0].contains(scalar.value)
        }
    }

    var signingKey: Curve25519.Signing.PrivateKey {
        get throws { try Curve25519.Signing.PrivateKey(rawRepresentation: key) }
    }
}

enum NetworkKeychain {
    static let device = KeychainValue<NetworkDevice>(account: "network-device-v1")
    static let memberships = KeychainValue<[NetworkMembership]>(account: "network-memberships-v1")
}

/// What a network server answers. See docs/NETWORK.md.
struct NetworkPost: Codable, Hashable, Identifiable, Sendable {
    struct Mention: Codable, Hashable, Sendable {
        let fid: UInt64
        let username: String
    }

    struct Quoted: Codable, Hashable, Sendable {
        let hash: String
        let fid: UInt64
        let text: String
        /// When it was sent. A network from before quotes showed it leaves it out.
        var time: Int64?
        /// Whom its text mentions, for checking it against `message`.
        var mentions: [Mention]?
        /// Its pictures, and nothing else. A network from before quotes showed them sends none.
        var embeds: [Embed]?
        /// The signed message, base64, which the app checks (NetworkSignatures).
        var message: String?
    }

    struct Embed: Codable, Hashable, Sendable {
        struct Preview: Codable, Hashable, Sendable {
            var title: String?
            var description: String?
            var image: String?
        }

        let type: String
        var url: String?
        var hash: String?
        /// A quote's post, or for a link to a post on this network, that post. Nil when it's gone.
        var post: Quoted?
        // An image: its size, and signed links to its display size and the file itself.
        var width: Int?
        var height: Int?
        var src: String?
        var full: String?
        /// A link: what the network read from the page, once it has.
        var preview: Preview?
    }

    let hash: String
    let fid: UInt64
    let time: Int64
    let text: String
    let mentions: [Mention]
    let parent: String?
    /// Who wrote the post a reply answers. A network from before replies showed in the feed sends none.
    var parentFid: UInt64?
    /// The post a reply's conversation started from. A network from before replies to replies sends
    /// none, and then it's the parent.
    var root: String? = nil
    var embeds: [Embed]
    let replies: Int
    let likes: Int
    let liked: Bool
    let deleted: Bool
    /// The signed message, base64, which the app checks (NetworkSignatures). None on a placeholder.
    var message: String? = nil
    /// A story (NetworkStories): from `GET /stories`, or a like on one in Activity. Never in the feed.
    var story: Bool? = nil
    /// A story's: whether you've watched it, and on your own, how many others have.
    var seen: Bool? = nil
    var views: Int? = nil
    /// The story a post replies to, which its signed message quotes (docs/NETWORK.md, Stories). The
    /// story isn't among `embeds`.
    var storyReply: StoryReply? = nil
    /// When a reply to a story, and each reply under it, goes with the story (Unix seconds). The network
    /// deletes it within the hour after. Nil on everything else, and from networks before November 30, 2026.
    var ends: Int64? = nil
    /// Set here, never by the network: the post didn't check out, so it shows as "Post hidden" in its
    /// place, with nothing the network sent in it but where it sits (`NetworkCheck.hiding`).
    var hidden = false

    private enum CodingKeys: String, CodingKey {
        case hash, fid, time, text, mentions, parent, parentFid, root, embeds, replies, likes, liked, deleted, message, story, seen, views,
             storyReply, ends
    }

    /// Whose story, and which: what its line in the feed opens while the story is live.
    struct StoryReply: Codable, Hashable, Sendable {
        let fid: UInt64
        let hash: String
    }

    var id: String { hash }
    /// The post at the top of this one's conversation, which opens with it.
    var conversation: String { root ?? parent ?? hash }
}

struct NetworkMember: Codable, Hashable, Identifiable, Sendable {
    let fid: UInt64
    let username: String
    let displayName: String
    let bio: String
    let role: String
    let joined: Int64
    /// Set here too, the moment a mute goes through, since the list is only read every few minutes.
    var muted: Bool
    /// A signed link to their picture's thumb size.
    var avatar: String?
    /// Whether the picture was uploaded to this network, rather than copied from Farcaster.
    var ownAvatar: Bool?

    var id: UInt64 { fid }
    /// How a member shows: their username, bare, as Farcaster names show. One without a username is "!" and their ID.
    var handle: String { username }
}

struct NetworkInfo: Codable, Sendable {
    let name: String
    /// A link to the network's picture, which changes with it, or nil.
    var icon: String?
    /// How long the network keeps posts: "30 days" or "forever". For its welcome.
    var retention: String?
    /// How many pictures a post can have, besides 2 links or quoted posts. Nil from a network from
    /// before November 25, 2026, which takes 2 attachments in all.
    var maxPictures: Int?
    /// Whether the admin turned on feedback: a post that says @feedback is copied for them, and liked
    /// by FID 0, named feedback, as the receipt. Nil from servers before November 25, 2026, which have none.
    var feedback: Bool?
    /// Whether the network takes stories (NetworkStories). Left out by every other network.
    var stories: Bool?
    /// Whether the network has the Lobby (NetworkLobby). Left out by every other network.
    var lobby: Bool?
    /// Whether its Lobby has the live room, `GET /lobby/live`. Left out by networks without it.
    var lobbyLive: Bool?
    /// What a screenshot of the network may show: "allowed", "names" or "posts" (`ScreenshotRule`). Nil
    /// from servers before November 25, 2026, which allow everything.
    var screenshots: String?
    /// When the admin turned the passkey prompt on, in Unix seconds, for a member with no passkey there.
    /// Left out when it's off, when this member has one, and by older networks.
    var passkeyNudge: Int64?
    /// When the network left Farcaster, in Unix seconds (docs/NETWORK.md, Leaving Farcaster). Left out
    /// until it has, and by older networks. `NetworkMembership.leftFarcaster` keeps it for good.
    var leftFarcaster: Int64?
    /// The day the admin plans to leave Farcaster, "YYYY-MM-DD", until the network has: the passkey prompt
    /// names it (`LeavingDay`). Left out when none is set, and by older networks.
    var leavesFarcaster: String?
    let you: NetworkMember
}

struct NetworkActivity: Codable, Sendable {
    /// Someone who liked your post, as the network names them.
    struct Liker: Codable, Hashable, Sendable {
        let fid: UInt64
        let username: String
    }

    struct Item: Codable, Hashable, Identifiable, Sendable {
        let kind: String
        var post: NetworkPost
        /// For a reply, the post it answers. For a like on your reply, the post your reply answers. For a
        /// quote, your post it quotes.
        var parent: NetworkPost?
        /// For a like: up to 3 of the newest likers, newest first, how many liked the post, and when
        /// the newest like was.
        var likers: [Liker]?
        var count: Int?
        var time: Int64?

        var isLike: Bool { kind == "like" }
        /// A reply to one of your stories, whose `parent` is the story while it's live.
        var isStoryReply: Bool { kind == "storyReply" }
        /// When it happened: the newest like for a like, or the post's own time.
        var when: Int64 { isLike ? time ?? post.time : post.time }
        /// A post can be in the list once as a reply or mention and once for its likes. A like's row
        /// changes with each new like, so it's a new row then: kept, it showed the likers from before.
        var id: String { isLike ? "like \(post.hash) \(when) \(count ?? 0)" : "\(kind) \(post.hash)" }
    }

    let items: [Item]
    /// For an admin who asks: the newest errors from members' apps and feedback copies, newest first.
    var inbox: [NetworkInboxItem]?
    /// For an app that asks: the browsers signed in to your account lately, newest first. Nil from
    /// servers before November 25, 2026, which have none to tell of.
    var browsers: [NetworkBrowserNote]?
    /// For an app that asks: who joined in the stretch the page covers, newest first. Nil from servers
    /// before November 27, 2026, whose feed had them instead.
    var joins: [NetworkJoin]?

    private enum CodingKeys: String, CodingKey { case items, inbox, browsers, joins }

    init(items: [Item], inbox: [NetworkInboxItem]? = nil, browsers: [NetworkBrowserNote]? = nil, joins: [NetworkJoin]? = nil) {
        self.items = items
        self.inbox = inbox
        self.browsers = browsers
        self.joins = joins
    }

    /// An inbox, a list of browsers, or who joined that can't be read is left out, rather than the whole
    /// of Activity.
    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        items = try container.decode([Item].self, forKey: .items)
        inbox = try? container.decodeIfPresent([NetworkInboxItem].self, forKey: .inbox)
        browsers = try? container.decodeIfPresent([NetworkBrowserNote].self, forKey: .browsers)
        joins = try? container.decodeIfPresent([NetworkJoin].self, forKey: .joins)
    }
}

/// A browser one of your devices signed in to your account on a network (`GET /activity?browsers=1`;
/// docs/NETWORK.md, Browsers), for its line in Activity on every device: "Chrome on Mac signed in".
/// One that was signed out since stays in the list, with when.
struct NetworkBrowserNote: Codable, Hashable, Identifiable, Sendable {
    /// The browser's network key, `0x` and 64 hex digits: what `DELETE /me/keys/{key}` signs out.
    let key: String
    /// The name it was approved with, which is the browser's own word for itself, or the word of
    /// whoever sent its link.
    var label: String?
    /// When a device approved it, in Unix seconds. Its line sits here among Activity's rows.
    let added: Int64
    /// When it was signed out for good, or nil while it can still sign in.
    var ended: Int64?

    var id: String { key }
    var isSignedIn: Bool { ended == nil }

    /// The name to show: the label when it's one the web app makes, by the rule the approving screen
    /// applies to a link's name (`BrowserLink.cleanName`), or "A browser". Never nothing, so a browser
    /// can't hide its line by what it calls itself, and never words of its own choosing.
    var name: String { label.flatMap(BrowserLink.cleanName) ?? BrowserLink.unnamed }

    /// A key is a key. One that isn't couldn't be signed out, and would go into an address as it came.
    var fitsLimits: Bool { BrowserLink.key(key) != nil }
}

extension NetworkBrowserNote {
    /// A label or an end that can't be read is left out, rather than the browser's line: it shows as
    /// "A browser", still signed in.
    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        key = try container.decode(String.self, forKey: .key)
        added = try container.decode(Int64.self, forKey: .added)
        label = try? container.decodeIfPresent(String.self, forKey: .label)
        ended = try? container.decodeIfPresent(Int64.self, forKey: .ended)
    }
}

/// An error a member's app showed, or a post that said @feedback, in the admin's Activity
/// (`GET /activity?inbox=1`). Each opens its item on the admin pages.
struct NetworkInboxItem: Codable, Hashable, Identifiable, Sendable {
    let kind: String
    /// The error's number, or the feedback post's hash.
    let ref: String
    let time: Int64
    let fid: UInt64
    let username: String
    let text: String
    /// An error's request, status, and build, such as "POST /messages · 500 · iphone/0.5".
    var detail: String?

    private enum CodingKeys: String, CodingKey {
        case kind, ref = "id", time, fid, username, text, detail
    }

    var id: String { "\(kind) \(ref)" }
    var isError: Bool { kind == "error" }

    /// The admin page it opens, as the sign-in link's `next`, and the item there, as its fragment.
    var landing: (page: String, item: String) { isError ? ("errors", "e\(ref)") : ("feedback", "f\(ref)") }

    var fitsLimits: Bool {
        ["error", "feedback"].contains(kind) && NetworkLimits.fits(ref, NetworkLimits.hashBytes)
            && ref.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber) }
            && NetworkLimits.fits(username, NetworkLimits.usernameBytes) && NetworkLimits.fits(text, NetworkLimits.previewBytes)
            && NetworkLimits.fits(detail, NetworkLimits.previewBytes)
    }
}

extension NetworkActivity.Item {
    /// A like's own fields that can't be read are left out, so that like is dropped (`fitsLimits`)
    /// rather than the whole of Activity.
    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        kind = try container.decode(String.self, forKey: .kind)
        post = try container.decode(NetworkPost.self, forKey: .post)
        parent = try container.decodeIfPresent(NetworkPost.self, forKey: .parent)
        likers = try? container.decodeIfPresent([NetworkActivity.Liker].self, forKey: .likers)
        count = try? container.decodeIfPresent(Int.self, forKey: .count)
        time = try? container.decodeIfPresent(Int64.self, forKey: .time)
    }

    /// Within what an honest network sends. A like names 1 to 3 likers, newest first, out of a count
    /// no smaller than that and no larger than a network's members.
    var fitsLimits: Bool {
        guard NetworkLimits.fits(kind, 16), post.fitsLimits, parent?.fitsLimits != false else { return false }
        guard isLike else { return true }
        guard let likers, let count, time != nil, (1...NetworkLimits.likers).contains(likers.count),
              (likers.count...NetworkLimits.members).contains(count) else { return false }
        return likers.allSatisfy { NetworkLimits.fits($0.username, NetworkLimits.usernameBytes) }
    }
}

/// The most an honest network sends, from docs/NETWORK.md, checked as each answer arrives. A post
/// or member past them is dropped and lists are cut short, so a server can't have the app lay out
/// megabytes of text or start thousands of downloads.
enum NetworkLimits {
    static let textBytes = 1024
    static let mentions = 10
    static let linkBytes = 256
    /// Signed picture links and the network's icon, which run longer than links in posts.
    static let addressBytes = 2048
    /// Previews are 300 characters at most, which is at most this many bytes.
    static let previewBytes = 1200
    static let hashBytes = 128
    static let usernameBytes = 64
    static let displayNameBytes = 512
    static let bioBytes = 2048
    /// A page of the feed or of activity.
    static let page = 100
    static let replies = 1000
    static let members = 10_000
    /// The newest likers a like in Activity names.
    static let likers = 3
    /// The browsers a network tells of in Activity.
    static let browsers = 10

    static func fits(_ text: String?, _ bytes: Int) -> Bool { (text?.utf8.count ?? 0) <= bytes }
}

extension NetworkPost {
    var fitsLimits: Bool {
        // Pictures and links are counted apart, as the network counts them.
        let pictures = embeds.filter { $0.type == "image" }.count
        return NetworkLimits.fits(text, NetworkLimits.textBytes) && NetworkLimits.fits(hash, NetworkLimits.hashBytes)
            && NetworkLimits.fits(parent, NetworkLimits.hashBytes) && NetworkLimits.fits(storyReply?.hash, NetworkLimits.hashBytes)
            && mentions.count <= NetworkLimits.mentions
            && mentions.allSatisfy { NetworkLimits.fits($0.username, NetworkLimits.usernameBytes) }
            && pictures <= NetworkMessages.maxPictures && embeds.count - pictures <= NetworkMessages.maxLinks
            && embeds.allSatisfy(\.fitsLimits)
    }

    /// The posts that fit, from the first `limit`.
    static func kept(_ posts: [NetworkPost], limit: Int) -> [NetworkPost] {
        posts.prefix(limit).filter(\.fitsLimits)
    }
}

extension NetworkPost.Embed {
    var fitsLimits: Bool {
        NetworkLimits.fits(type, 16) && NetworkLimits.fits(url, NetworkLimits.linkBytes) && NetworkLimits.fits(hash, NetworkLimits.hashBytes)
            && NetworkLimits.fits(post?.text, NetworkLimits.textBytes) && NetworkLimits.fits(post?.hash, NetworkLimits.hashBytes)
            && (post?.embeds ?? []).count <= NetworkMessages.maxPictures
            && (post?.embeds ?? []).allSatisfy { $0.post == nil && $0.fitsLimits }
            && NetworkLimits.fits(src, NetworkLimits.addressBytes) && NetworkLimits.fits(full, NetworkLimits.addressBytes)
            && NetworkLimits.fits(preview?.title, NetworkLimits.previewBytes)
            && NetworkLimits.fits(preview?.description, NetworkLimits.previewBytes)
            && NetworkLimits.fits(preview?.image, NetworkLimits.addressBytes)
    }
}

extension NetworkMember {
    var fitsLimits: Bool {
        NetworkLimits.fits(username, NetworkLimits.usernameBytes) && NetworkLimits.fits(displayName, NetworkLimits.displayNameBytes)
            && NetworkLimits.fits(bio, NetworkLimits.bioBytes) && NetworkLimits.fits(role, 16)
            && NetworkLimits.fits(avatar, NetworkLimits.addressBytes)
    }
}

/// An error the app is about to show from a network, as it goes to the admin: the words, and when it came
/// from a request, which one and the status the network answered.
struct NetworkFailure: Equatable, Sendable {
    let message: String
    var request: String? = nil
    var status: Int? = nil
}

enum NetworkError: LocalizedError, Equatable {
    case server(status: Int, message: String)
    /// Past one of the network's limits for the day (UTC), in the network's words. Asking again can't
    /// help until midnight UTC.
    case dailyLimit(message: String)
    case unreachable
    case refused
    case notSignedIn

    var errorDescription: String? {
        switch self {
        case .server(_, let message), .dailyLimit(let message): message
        case .unreachable: "Couldn’t reach the network."
        case .refused: "You’re not a member of this network."
        case .notSignedIn: "Sign in to this network again."
        }
    }

    /// What the network answered, for the errors that are its own words: the status and the message.
    var answered: (status: Int, message: String)? {
        switch self {
        case .server(let status, let message): (status, message)
        case .dailyLimit(let message): (429, message)
        case .unreachable, .refused, .notSignedIn: nil
        }
    }

    /// Midnight UTC after `now`, when a network's daily limits start over.
    static func dailyLimitEnds(after now: Date = .now) -> Date {
        Date(timeIntervalSince1970: (now.timeIntervalSince1970 / 86_400).rounded(.down) * 86_400 + 86_400)
    }
}

/// What `GET /invites/{code}` says: the network's name and picture link, as it gives them, who made
/// the code, and the only account it lets in, when there is one.
struct NetworkInvite: Decodable, Hashable, Sendable {
    let name: String?
    let icon: String?
    let invitedBy: String?
    let forFid: UInt64?
    let forUsername: String?
    /// The invite can open an account the network keeps itself, with a username and no Farcaster
    /// account (docs/NETWORK.md, Accounts). Nil from a network without them.
    var accounts: Bool?
    /// With `accounts`, what asks the network whether a username is free, for half an hour
    /// (`GET /usernames/{name}?ticket=`). Never shown or kept.
    var ticket: String?

    init(name: String?, icon: String?, invitedBy: String? = nil, forFid: UInt64? = nil, forUsername: String? = nil,
         accounts: Bool? = nil, ticket: String? = nil) {
        self.name = name
        self.icon = icon
        self.invitedBy = invitedBy
        self.forFid = forFid
        self.forUsername = forUsername
        self.accounts = accounts
        self.ticket = ticket
    }

    /// Whether this invite opens an account the network keeps, with a ticket to ask about names.
    var opensAccount: Bool { accounts == true && forFid == nil && ticket.map { !$0.isEmpty && $0.utf8.count <= 256 } == true }

    init(data: Data) throws {
        do {
            self = try JSONDecoder().decode(Self.self, from: data)
        } catch {
            throw NetworkError.server(status: 0, message: "The network sent something Fatline couldn’t read.")
        }
    }
}

/// What a network says about an invite code before anything about this device is sent.
enum InviteLookup: Equatable, Sendable {
    case live(NetworkInvite)
    case used
    case expired
    /// Revoked, never made, or not shaped like a code.
    case unknown
}

/// An invite as the admin's list has it.
struct NetworkAdminInvite: Decodable, Hashable, Sendable, Identifiable {
    let code: String
    let usesLeft: Int?
    let expires: Int64?
    let revoked: Int64?
    /// Who it's for, as the admin wrote it.
    let note: String?
    /// The only account it lets in.
    let forUsername: String?

    var id: String { code }

    /// Whether it can still let someone in.
    func isOpen(at now: Int64) -> Bool {
        revoked == nil && (expires.map { $0 > now } ?? true) && (usesLeft.map { $0 > 0 } ?? true)
    }

    /// Its link, made here from the network's address rather than taken from the network's answer.
    func link(host: String) -> URL {
        NetworkMessages.origin(host).appending(path: "i/\(code)")
    }
}

/// Talks to one network's server as this device.
/// Network reads kept in memory with their ETags, by address, for `If-None-Match`. An unchanged feed
/// then costs the network one database row and sends nothing back. A network's answers name the
/// viewer and change at least each hour, as its picture links do.
final class NetworkAnswers: @unchecked Sendable {
    struct Kept: @unchecked Sendable {
        let etag: String
        let data: Data
        let decoded: Any?

        init(etag: String, data: Data, decoded: Any? = nil) {
            self.etag = etag
            self.data = data
            self.decoded = decoded
        }
    }

    static let shared = NetworkAnswers()
    /// Each network's feed and activity, plus the threads opened lately.
    static let limit = 64

    private let lock = NSLock()
    private var kept: [String: Kept] = [:]
    /// Least recently used first.
    private var order: [String] = []

    func answer(_ address: String) -> Kept? {
        lock.withLock {
            guard let found = kept[address] else { return nil }
            order.removeAll { $0 == address }
            order.append(address)
            return found
        }
    }

    func keep(_ address: String, etag: String, data: Data, decoded: Any? = nil) {
        lock.withLock {
            kept[address] = Kept(etag: etag, data: data, decoded: decoded)
            order.removeAll { $0 == address }
            order.append(address)
            while order.count > Self.limit { kept[order.removeFirst()] = nil }
        }
    }

    func forget(_ address: String) {
        lock.withLock {
            kept[address] = nil
            order.removeAll { $0 == address }
        }
    }
}

struct NetworkClient: Sendable {
    typealias Transport = @Sendable (URLRequest) async throws -> (Data, HTTPURLResponse)

    let membership: NetworkMembership
    /// Hears each error this client is about to throw for an answer from the network, so the app can tell
    /// the network's admin (NetworkErrorReports). Not for not reaching it, a session that ended, being
    /// removed, or an old build. Nil, as in tests, tells no one.
    var onError: (@Sendable (NetworkFailure) -> Void)? = nil
    /// How requests go out: the shared HTTP session, or a stand-in in tests.
    var transport: Transport = { try await HTTP.loadResponse($0) }
    /// How long a read that dropped waits before going again.
    var retryDelay: Duration = .seconds(2)
    /// Reads kept with their ETag, so asking again sends `If-None-Match` and an unchanged page comes
    /// back as a `304` with nothing in it.
    var answers: NetworkAnswers = .shared

    private var base: URL { NetworkMessages.origin(membership.host).appending(path: "api/v1") }

    // MARK: Joining and signing in

    /// Asks to join.
    /// `push` is where this device hears from the network, so a waiting request hears it's in. A
    /// network that won't use that relay turns the join down having changed nothing, so it goes again
    /// without `push`.
    /// Returns the membership, and whether the network took `push`.
    static func joinTellingPush(host: String, device: NetworkDevice, invite: String?, push: PushTarget?,
                                transport: @escaping Transport = { try await HTTP.loadResponse($0) }) async throws -> (membership: NetworkMembership, pushTaken: Bool) {
        try await joinTellingPush(host: host, signer: device.signer, invite: invite, push: push, transport: transport)
    }

    /// The same, with whichever key approves this device's network keys there: the Farcaster device
    /// key, or a key the network took itself (`NetworkDeviceSigner`), which then goes with the
    /// membership, since it's this network's alone.
    static func joinTellingPush(host: String, signer: NetworkDeviceSigner, invite: String?, push: PushTarget?,
                                transport: @escaping Transport = { try await HTTP.loadResponse($0) }) async throws -> (membership: NetworkMembership, pushTaken: Bool) {
        let key = Curve25519.Signing.PrivateKey()
        let issued = Int64(Date.now.timeIntervalSince1970)
        let text = NetworkMessages.networkKeyText(host: host, fid: signer.fid, networkKey: key.publicKey.rawRepresentation, issued: issued)
        let approval = try signer.signingKey.signature(for: Data(text.utf8)).hex
        var membership = NetworkMembership(host: host, fid: signer.fid, key: key.rawRepresentation, issued: issued,
                                           approval: approval, status: .pending)
        if signer.custody == nil { membership.ownDeviceKey = signer.key }
        var body = try joinBody(signer: signer, networkKey: key.publicKey.rawRepresentation, issued: issued, approval: approval)
        if let invite { body["invite"] = invite }
        let client = NetworkClient(membership: membership, transport: transport)
        let (status, taken) = try await client.sendJoin(body, push: push)
        membership.status = status
        return (membership, taken)
    }

    /// For a request that's waiting: the join again, with the same network key and `push`, so the
    /// network can say "You're in." once it lets you in (docs/NETWORK.md, "A join's push"). The key's
    /// approval is signed afresh, since the network takes one made in the last few minutes. True when the
    /// network took `push`.
    static func addPush(_ push: PushTarget, to membership: NetworkMembership, device: NetworkDevice,
                        transport: @escaping Transport = { try await HTTP.loadResponse($0) }) async throws -> Bool {
        try await addPush(push, to: membership, signer: device.signer, transport: transport)
    }

    static func addPush(_ push: PushTarget, to membership: NetworkMembership, signer: NetworkDeviceSigner,
                        transport: @escaping Transport = { try await HTTP.loadResponse($0) }) async throws -> Bool {
        let key = try membership.signingKey.publicKey.rawRepresentation
        let issued = Int64(Date.now.timeIntervalSince1970)
        let text = NetworkMessages.networkKeyText(host: membership.host, fid: signer.fid, networkKey: key, issued: issued)
        let approval = try signer.signingKey.signature(for: Data(text.utf8)).hex
        let body = try joinBody(signer: signer, networkKey: key, issued: issued, approval: approval)
        return try await NetworkClient(membership: membership, transport: transport).sendJoin(body, push: push).pushTaken
    }

    /// Approves a key a browser holds (docs/NETWORK.md, Browsers): the join this device sends for
    /// itself, with the browser's key as the network key, which this device's key signs for, and the
    /// browser's name as `label`. Nothing about this device changes, and no `push` goes, since the
    /// browser isn't where this device hears from the network. Returns where the account stands there.
    /// What the network turns down is thrown in its own words, a `401` too: for a join it means a
    /// clock that's off or a device signed out, not a session that ended.
    static func approveBrowser(_ link: BrowserLink, device: NetworkDevice, now: Date = .now,
                               transport: @escaping Transport = { try await HTTP.loadResponse($0) }) async throws -> NetworkMembership.Status {
        try await approveBrowser(link, signer: device.signer, now: now, transport: transport)
    }

    static func approveBrowser(_ link: BrowserLink, signer: NetworkDeviceSigner, now: Date = .now,
                               transport: @escaping Transport = { try await HTTP.loadResponse($0) }) async throws -> NetworkMembership.Status {
        let issued = Int64(now.timeIntervalSince1970)
        let text = NetworkMessages.networkKeyText(host: link.host, fid: signer.fid, networkKey: link.key, issued: issued)
        let approval = try signer.signingKey.signature(for: Data(text.utf8)).hex
        var body = try joinBody(signer: signer, networkKey: link.key, issued: issued, approval: approval)
        body["label"] = link.shownName
        if let invite = link.invite { body["invite"] = invite }
        let nobody = NetworkMembership(host: link.host, fid: signer.fid, key: Data(), issued: 0, approval: "", status: .pending)
        let (data, response) = try await NetworkClient(membership: nobody, transport: transport).send("POST", "join", json: body, token: nil)
        struct Answer: Decodable { let status: NetworkMembership.Status?; let message: String? }
        let answer = try? JSONDecoder().decode(Answer.self, from: data)
        guard (200..<300).contains(response.statusCode) else {
            throw NetworkError.server(status: response.statusCode, message: answer?.message ?? "The network answered \(response.statusCode).")
        }
        guard let status = answer?.status else { throw unreadable }
        return status
    }

    /// A join's body. A key the network took itself sends no `deviceApproval`, which only a custody
    /// address signs (docs/NETWORK.md, Accounts).
    private static func joinBody(signer: NetworkDeviceSigner, networkKey: Data, issued: Int64, approval: String) throws -> [String: Any] {
        var body: [String: Any] = [
            "fid": signer.fid,
            "deviceKey": try signer.signingKey.publicKey.rawRepresentation.hex,
            "networkKey": networkKey.hex,
            "networkApproval": ["issued": issued, "signature": approval],
        ]
        if let custody = signer.custody { body["deviceApproval"] = ["issuedAt": custody.issuedAt, "signature": custody.signature] }
        return body
    }

    /// What the network turns down is thrown as a `NetworkRefusal`, with its code and words, so a caller
    /// can tell the network's own answers (a device signed out, an unknown network key, refused) from
    /// anything else that answers with a status, such as a page in front of the network.
    func sendJoin(_ body: [String: Any], push: PushTarget?) async throws -> (status: NetworkMembership.Status, pushTaken: Bool) {
        if let push {
            do {
                return (try await postJoin(body.merging(["push": push.joinFields]) { $1 }), true)
            } catch let refusal as NetworkRefusal where refusal.status == 400 {}
        }
        return (try await postJoin(body), false)
    }

    private func postJoin(_ body: [String: Any]) async throws -> NetworkMembership.Status {
        struct Answer: Decodable { let status: NetworkMembership.Status }
        let (data, response) = try await send("POST", "join", json: body, token: nil)
        guard (200..<300).contains(response.statusCode) else { throw NetworkRefusal(status: response.statusCode, data: data) }
        guard let answer = try? JSONDecoder().decode(Answer.self, from: data) else { throw Self.unreadable }
        return answer.status
    }

    /// What a network's invite page shows for `code`, or why it can't let anyone in. It sends nothing
    /// about this device or account, so the app can show it before anything is sent.
    static func invite(host: String, code: String) async throws -> InviteLookup {
        // Only the characters invite codes are made of, so a code can't reach another path.
        guard InviteLink.isCode(code) else { return .unknown }
        let nobody = NetworkMembership(host: host, fid: 0, key: Data(), issued: 0, approval: "", status: .pending)
        let (data, response) = try await NetworkClient(membership: nobody).send("GET", "invites/\(code)", token: nil)
        let status = response.statusCode
        switch status {
        case 200: return .live(try NetworkInvite(data: data))
        case 404:
            struct Problem: Decodable { let code: String? }
            switch (try? JSONDecoder().decode(Problem.self, from: data))?.code {
            case "invite-used": return .used
            case "invite-expired": return .expired
            default: return .unknown
            }
        default: throw Self.error(status: status, data: data)
        }
    }

    /// Signs in once approved. Returns the membership with its new token, or its new status.
    func signIn() async throws -> NetworkMembership {
        var updated = membership
        let issued = Int64(Date.now.timeIntervalSince1970)
        let nonce = Data((0..<16).map { _ in UInt8.random(in: 0...255) }).hex
        let text = NetworkMessages.sessionText(host: membership.host, fid: membership.fid, issued: issued, nonce: nonce)
        let signature = try membership.signingKey.signature(for: Data(text.utf8)).hex
        let body: [String: Any] = [
            "fid": membership.fid, "networkKey": try membership.signingKey.publicKey.rawRepresentation.hex,
            "issued": issued, "nonce": nonce, "signature": signature,
        ]
        let (data, response) = try await send("POST", "session", json: body, token: nil)
        let status = response.statusCode
        switch status {
        case 200:
            struct Session: Decodable { let token: String; let expires: Int64 }
            let session = try JSONDecoder().decode(Session.self, from: data)
            updated.status = .approved
            updated.wasApproved = true
            updated.token = session.token
            updated.expires = session.expires
        case 202: updated.status = .pending
        default:
            let refusal = NetworkRefusal(status: status, data: data)
            // Only the network's own refusal ends a membership: a page in front of it can answer 403 too.
            if refusal.isRefused {
                updated.status = .refused
            } else {
                // A 401 keeps the network's code and words: a clock that's off, an unknown network key
                // (`NetworkKeyRepair`), or a device signed out are different things to do.
                throw refusal
            }
        }
        return updated
    }

    // MARK: Reading

    /// The network's name is held to 64 characters by `NetworkMembership.acceptedName`.
    func info() async throws -> NetworkInfo {
        var info: NetworkInfo = try await call("GET", "network")
        guard info.you.fitsLimits else { throw Self.unreadable }
        if !NetworkLimits.fits(info.icon, NetworkLimits.addressBytes) { info.icon = nil }
        return info
    }

    struct Tagged<Value: Sendable>: Sendable {
        let value: Value
        let etag: String?
        let unchanged: Bool
    }

    typealias ActivityPageValue = (items: [NetworkActivity.Item], inbox: [NetworkInboxItem], browsers: [NetworkBrowserNote], joins: [NetworkJoin])

    /// Posts and replies, newest first. A network from before replies showed in the feed ignores the
    /// question and sends posts alone.
    func feed() async throws -> [NetworkPost] {
        try await feedTagged().value
    }

    func feedTagged() async throws -> Tagged<[NetworkPost]> {
        struct Page: Decodable, Sendable { let posts: [NetworkPost] }
        let result: Tagged<Page> = try await callTagged("GET", "feed", query: [URLQueryItem(name: "replies", value: "1")])
        return Tagged(value: NetworkPost.kept(result.value.posts, limit: NetworkLimits.page),
                      etag: result.etag, unchanged: result.unchanged)
    }

    /// The feed one conversation an item, as iPhone shows it (docs/FEED-THREADING.md). A network from
    /// before then ignores the question and answers as `feed()` does, each post and reply its own item.
    /// Who joined is in Activity (`activityPage(joins:)`), not here.
    func threads() async throws -> NetworkFeedPage {
        try await threadsTagged().value
    }

    func threadsTagged() async throws -> Tagged<NetworkFeedPage> {
        struct Page: Decodable, Sendable { let items: [NetworkThread]?; let posts: [NetworkPost]? }
        let result: Tagged<Page> = try await callTagged("GET", "feed", query: [
            URLQueryItem(name: "threads", value: "1"),
            URLQueryItem(name: "replies", value: "1")
        ])
        return Tagged(value: NetworkFeedPage(threads: NetworkThread.page(items: result.value.items, posts: result.value.posts)),
                      etag: result.etag, unchanged: result.unchanged)
    }

    /// A post and its replies, oldest first. Replies come a page at a time, newest page first (200 to
    /// a page since round seven), so this follows `next` back for the older ones, up to the limit.
    func thread(_ hash: String) async throws -> (post: NetworkPost, replies: [NetworkPost]) {
        struct Thread: Decodable, Sendable { let post: NetworkPost; let replies: [NetworkPost]; let next: String? }
        let thread: Thread = try await call("GET", "posts/\(hash)")
        guard thread.post.fitsLimits else { throw Self.unreadable }
        var replies = thread.replies
        var next = thread.next
        var seen: Set<String> = []
        while let cursor = next, replies.count < NetworkLimits.replies, seen.insert(cursor).inserted {
            let older: Thread = try await call("GET", "posts/\(hash)", query: [URLQueryItem(name: "cursor", value: cursor)])
            guard !older.replies.isEmpty else { break }
            replies = older.replies + replies
            next = older.next
        }
        return (thread.post, NetworkPost.kept(Array(replies.suffix(NetworkLimits.replies)), limit: NetworkLimits.replies))
    }

    /// Replies to you and mentions of you, newest first. With `likes`, likes on your posts and replies
    /// too, one item a post, placed by its newest like. Only iPhone shows likes so far, so only it asks.
    /// With `likes` and `quotes`, likes on your posts and posts quoting yours too. A network from before
    /// quotes leaves those out. With `likes` and `stories`, likes on your live stories too, whose post
    /// says `"story": true`; without it, none come.
    func activity(likes: Bool = false, quotes: Bool = false, stories: Bool = false) async throws -> [NetworkActivity.Item] {
        try await activityPage(likes: likes, quotes: quotes, stories: stories).items
    }

    /// Activity as `activity` reads it, and with `inbox`, for an admin, the newest errors from members'
    /// apps and feedback copies too. A network from before them, or a member, sends none. With
    /// `browsers`, the browsers signed in to this account in the last 30 days, signed-out ones too,
    /// newest first. A network from before them sends none. With `joins`, who joined, newest first; a
    /// network from before November 27, 2026 sends none.
    func activityPage(likes: Bool = false, quotes: Bool = false, stories: Bool = false, inbox: Bool = false,
                      browsers: Bool = false, joins: Bool = false) async throws -> ActivityPageValue {
        try await activityPageTagged(likes: likes, quotes: quotes, stories: stories, inbox: inbox,
                                     browsers: browsers, joins: joins).value
    }

    func activityPageTagged(likes: Bool = false, quotes: Bool = false, stories: Bool = false, inbox: Bool = false,
                            browsers: Bool = false, joins: Bool = false) async throws -> Tagged<ActivityPageValue> {
        // Replies to your stories come with `stories`, whatever `likes` says.
        let asked: [(name: String, on: Bool)] = [("likes", likes), ("quotes", quotes), ("stories", likes && stories),
                                                 ("storyreplies", stories),
                                                 ("inbox", inbox), ("browsers", browsers), ("joins", joins)]
        let query = asked.filter(\.on).map { URLQueryItem(name: $0.name, value: "1") }
        let result: Tagged<NetworkActivity> = try await callTagged("GET", "activity", query: query)
        let page = result.value
        let items = page.items.prefix(NetworkLimits.page).filter {
            $0.fitsLimits && (likes || !$0.isLike) && (quotes || $0.kind != "quote") && (stories && $0.isLike || !$0.post.isStory)
                && (stories || !$0.isStoryReply)
        }
        let value: ActivityPageValue = (
            items,
            inbox ? (page.inbox ?? []).prefix(NetworkLimits.page).filter(\.fitsLimits) : [],
            browsers ? (page.browsers ?? []).prefix(NetworkLimits.browsers).filter(\.fitsLimits) : [],
            joins ? NetworkJoin.kept(page.joins ?? []) : []
        )
        return Tagged(value: value, etag: result.etag, unchanged: result.unchanged)
    }

    // MARK: Stories

    /// Live stories by person, you first (`GET /stories`). Kept with its ETag, so a poll that finds
    /// nothing new costs the network one row. Only where the network says `"stories": true`.
    func stories() async throws -> [NetworkStoryPerson] {
        try await storiesTagged().value
    }

    func storiesTagged() async throws -> Tagged<[NetworkStoryPerson]> {
        struct Page: Decodable, Sendable { let people: [NetworkStoryPerson] }
        let result: Tagged<Page> = try await callTagged("GET", "stories")
        return Tagged(value: NetworkStories.kept(result.value.people), etag: result.etag, unchanged: result.unchanged)
    }

    // MARK: Lobby

    /// `GET /lobby`: the last six hours' lines after `after`, and who's here. `here` counts you among them,
    /// for the open room; Home's bar asks without it. Only where the network says `"lobby": true`.
    func lobby(after: Int64, here: Bool) async throws -> NetworkLobbyPage {
        var query = [URLQueryItem(name: "after", value: String(after))]
        if here { query.append(URLQueryItem(name: "here", value: "1")) }
        return try await call("GET", "lobby", query: query)
    }

    /// `POST /lobby`: one line, gone in six hours.
    func sayInLobby(_ text: String) async throws -> NetworkLobbyLine {
        try await call("POST", "lobby", json: ["text": text])
    }

    /// `GET /lobby/live`: the Lobby's live room, a WebSocket that says "new" whenever the room changes, so
    /// the app reads `lobby` then, and "pong" to a "ping". Only where the network says `"lobbyLive": true`.
    /// Not started: the caller resumes it, and cancels it when the room closes.
    func lobbyLive() throws -> URLSessionWebSocketTask {
        guard let token = membership.token else { throw NetworkError.notSignedIn }
        var address = URLComponents(url: base.appending(path: "lobby/live"), resolvingAgainstBaseURL: false)!
        address.scheme = address.scheme == "http" ? "ws" : "wss"
        var request = URLRequest(url: address.url!)
        Self.identify(&request)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "authorization")
        return URLSession.shared.webSocketTask(with: request)
    }

    /// You watched a story, for its author's Seen by. Your own records nothing.
    func markSeen(_ hash: String) async throws {
        try await expectNoContent("POST", "stories/\(hash)/seen")
    }

    /// Who liked a post, newest first: a page of Liked by, or with `limit` just the newest few.
    func likers(of hash: String, cursor: String? = nil, limit: Int? = nil) async throws -> NetworkLikers {
        var query: [URLQueryItem] = []
        if let cursor { query.append(URLQueryItem(name: "cursor", value: cursor)) }
        if let limit { query.append(URLQueryItem(name: "limit", value: String(limit))) }
        let page: NetworkLikers = try await call("GET", "posts/\(hash)/likes", query: query)
        return page.kept
    }

    /// Who watched one of your stories, newest first, and whether each liked it.
    func views(of hash: String) async throws -> NetworkStoryViews {
        let views: NetworkStoryViews = try await call("GET", "stories/\(hash)/views")
        return views.kept
    }

    /// How a network key that signed a post was approved (`GET /keys/{key}`), so the app can check the
    /// post back to its author's custody address.
    func keyApproval(_ key: String) async throws -> NetworkKeyApproval {
        try await call("GET", "keys/\(key)")
    }

    func members() async throws -> [NetworkMember] {
        struct Members: Decodable, Sendable { let members: [NetworkMember] }
        let members: Members = try await call("GET", "members")
        return members.members.prefix(NetworkLimits.members).filter(\.fitsLimits)
    }

    // MARK: Changing

    /// With `readsLinks`, this app reads the post's links itself and sends what it found
    /// (`sendPreviews`), so the network reads none of them.
    func submit(_ message: SnapchainMessage, readsLinks: Bool = false) async throws {
        struct Answer: Decodable { let hash: String }
        let _: Answer = try await call("POST", "messages", bytes: message.bytes,
                                       headers: readsLinks ? [Self.previewsHeader: "app"] : [:])
    }

    static let previewsHeader = "fatline-previews"

    /// What this app read from one of a post's links, with the picture uploaded first.
    struct LinkPreviewUpload: Equatable, Sendable {
        let url: String
        var title: String?
        var description: String?
        /// An uploaded picture's ID.
        var image: String?

        var isEmpty: Bool { title == nil && description == nil && image == nil }
    }

    /// The previews of a post's own links, which only its author can send.
    func sendPreviews(_ hash: String, _ previews: [LinkPreviewUpload]) async throws {
        let list: [[String: String]] = previews.map { preview in
            var item = ["url": preview.url]
            if let title = preview.title { item["title"] = title }
            if let description = preview.description { item["description"] = description }
            if let image = preview.image { item["image"] = image }
            return item
        }
        try await expectNoContent("PUT", "posts/\(hash)/previews", json: ["previews": list])
    }

    func adminLink() async throws -> URL {
        struct Answer: Decodable { let url: String }
        let answer: Answer = try await call("POST", "admin-link")
        guard let url = URL(string: answer.url), url.host() == NetworkMessages.origin(membership.host).host() else {
            throw NetworkError.server(status: 0, message: "The network sent a link somewhere else.")
        }
        return url
    }

    func leave() async throws {
        try await expectNoContent("POST", "leave")
    }

    /// `POST /errors`: one line the app showed, for the network's admin. Its own failure tells no one.
    func reportError(_ failure: NetworkFailure) async throws {
        var body: [String: Any] = ["message": failure.message]
        if let request = failure.request { body["request"] = request }
        if let status = failure.status { body["status"] = status }
        try await expectNoContent("POST", "errors", json: body)
    }

    /// Ends the session this token belongs to, and no other. The device keeps its keys.
    func endSession() async throws {
        try await expectNoContent("DELETE", "session")
    }

    /// `DELETE /me/keys/{key}`: ends one of this account's own keys here for good, which signs out the
    /// browser that holds it. A key the network says isn't a live one of yours (`no-own-key`) was ended
    /// already, as from another device, which is what was asked.
    func endKey(_ key: String) async throws {
        if membership.token == nil { throw NetworkError.notSignedIn }
        guard BrowserLink.key(key) != nil else { throw Self.unreadable }
        let path = "me/keys/\(key.lowercased())"
        let (data, response) = try await send("DELETE", path, token: membership.token)
        struct Code: Decodable { let code: String? }
        if response.statusCode == 404, (try? JSONDecoder().decode(Code.self, from: data))?.code == "no-own-key" { return }
        guard (200..<300).contains(response.statusCode) else {
            throw told(Self.error(status: response.statusCode, data: data), "DELETE", path)
        }
    }

    func mute(_ fid: UInt64, _ muted: Bool) async throws {
        try await expectNoContent(muted ? "PUT" : "DELETE", "mutes/\(fid)")
    }

    func report(_ hash: String, note: String) async throws {
        try await expectNoContent("POST", "reports", json: ["post": hash, "note": note])
    }

    // MARK: Notifications

    /// `PUT /me/push`: where and what this device hears, for the network key this session signed in with.
    func setPush(_ target: PushTarget) async throws {
        try await expectNoContent("PUT", "me/push", json: target.pushFields)
    }

    /// `DELETE /me/push`: this device hears nothing more from this network.
    func removePush() async throws {
        try await expectNoContent("DELETE", "me/push")
    }

    /// `POST /me/push/test`: a test notification to this device, sent at once, and what the relay said.
    /// A network whose server is older than test notifications answers 404 without the `no-push` code.
    func testPush() async throws -> PushTestAnswer {
        if membership.token == nil { throw NetworkError.notSignedIn }
        let (data, response) = try await send("POST", "me/push/test", token: membership.token)
        struct Code: Decodable { let code: String? }
        if response.statusCode == 404, (try? JSONDecoder().decode(Code.self, from: data))?.code != "no-push" {
            throw NetworkError.server(status: 404, message: "This network can’t send test notifications yet.")
        }
        guard response.statusCode == 200 else { throw Self.error(status: response.statusCode, data: data) }
        guard let answer = try? JSONDecoder().decode(PushTestAnswer.self, from: data) else { throw Self.unreadable }
        return answer
    }

    /// `PUT /me/seen`: the newest post this member has had on screen, by its time, so twice-a-day
    /// summaries leave out what was read, on whichever device.
    func setSeen(_ time: Int64) async throws {
        try await expectNoContent("PUT", "me/seen", json: ["time": time])
    }

    func updateProfile(displayName: String, bio: String) async throws -> NetworkMember {
        try Self.fitting(await call("PATCH", "me", json: ["displayName": displayName, "bio": bio]))
    }

    /// An uploaded picture's ID.
    func setAvatar(_ avatar: String) async throws -> NetworkMember {
        try Self.fitting(await call("PATCH", "me", json: ["avatar": avatar]))
    }

    private static func fitting(_ member: NetworkMember) throws -> NetworkMember {
        guard member.fitsLimits else { throw unreadable }
        return member
    }

    struct Uploaded: Decodable, Sendable {
        let id: String
        let url: String

        private static let idCharacters = Set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_")

        /// Whether `url` is the network's own `https://<host>/m/<id>` address for this picture. A post
        /// carries it signed with the user's key, so a server mustn't choose a link of its own.
        func isOwnLink(on host: String) -> Bool {
            (1...64).contains(id.count) && id.allSatisfy(Self.idCharacters.contains) && url == "https://\(host)/m/\(id)"
        }
    }

    func upload(_ data: Data, type: String) async throws -> Uploaded {
        let uploaded: Uploaded = try await call("POST", "media", bytes: data, contentType: type)
        guard uploaded.isOwnLink(on: membership.host) else {
            throw NetworkError.server(status: 0, message: "The network sent a picture link that isn’t its own.")
        }
        return uploaded
    }

    /// Admins only: how many people are waiting to join.
    func waitingRequests() async throws -> Int {
        struct Request: Decodable, Sendable { let status: String }
        struct Requests: Decodable, Sendable { let requests: [Request] }
        let answer: Requests = try await call("GET", "admin/requests")
        return answer.requests.filter { $0.status == "pending" }.count
    }

    func invites() async throws -> [NetworkAdminInvite] {
        struct Invites: Decodable, Sendable { let invites: [NetworkAdminInvite] }
        let answer: Invites = try await call("GET", "admin/invites")
        return answer.invites
    }

    /// One use, by anyone, until `expires`.
    func createInvite(expires: Int64) async throws -> NetworkAdminInvite {
        try await call("POST", "admin/invites", json: ["uses": 1, "expires": expires])
    }

    func revokeInvite(_ code: String) async throws {
        guard InviteLink.isCode(code) else { return }
        try await expectNoContent("DELETE", "admin/invites/\(code)")
    }

    // MARK: Requests

    func expectNoContent(_ method: String, _ path: String, json: [String: Any]? = nil) async throws {
        if membership.token == nil { throw NetworkError.notSignedIn }
        let (data, response) = try await send(method, path, json: json, token: membership.token)
        guard (200..<300).contains(response.statusCode) else {
            throw told(Self.error(status: response.statusCode, data: data), method, path)
        }
    }

    /// `error`, once `onError` has heard it, when it's one the network's admin should: the network said
    /// something went wrong, or sent what the app couldn't read. A session that ended is signed in again,
    /// a removed member and an old build can't report, and an error about reporting would go round.
    func told(_ error: NetworkError, _ method: String, _ path: String) -> NetworkError {
        guard let onError, path != "errors", let (status, message) = error.answered, status != 426 else { return error }
        onError(NetworkFailure(message: message, request: "\(method) /\(path)", status: status == 0 ? nil : status))
        return error
    }

    func call<Answer: Decodable>(_ method: String, _ path: String, query: [URLQueryItem] = [], json: [String: Any]? = nil,
                                         bytes: Data? = nil, contentType: String? = nil, headers: [String: String] = [:],
                                         signedIn: Bool = true) async throws -> Answer {
        try await performCall(method, path, query: query, json: json, bytes: bytes, contentType: contentType,
                              headers: headers, signedIn: signedIn).answer
    }

    func callTagged<Answer: Decodable & Sendable>(_ method: String, _ path: String, query: [URLQueryItem] = [],
                                                  json: [String: Any]? = nil, bytes: Data? = nil, contentType: String? = nil,
                                                  headers: [String: String] = [:], signedIn: Bool = true) async throws -> Tagged<Answer> {
        let result: (answer: Answer, etag: String?, unchanged: Bool) = try await performCall(
            method, path, query: query, json: json, bytes: bytes, contentType: contentType,
            headers: headers, signedIn: signedIn
        )
        return Tagged(value: result.answer, etag: result.etag, unchanged: result.unchanged)
    }

    private func performCall<Answer: Decodable>(_ method: String, _ path: String, query: [URLQueryItem], json: [String: Any]?,
                                                bytes: Data?, contentType: String?, headers: [String: String],
                                                signedIn: Bool) async throws -> (answer: Answer, etag: String?, unchanged: Bool) {
        if signedIn && membership.token == nil { throw NetworkError.notSignedIn }
        // A signed-in read is kept by its address, for this account on this network.
        let address = method == "GET" && signedIn ? "\(membership.fid)@\(membership.host)/\(path)?\(query.map { "\($0.name)=\($0.value ?? "")" }.joined(separator: "&"))" : nil
        let kept = address.flatMap(answers.answer)
        var headers = headers
        if let kept { headers["if-none-match"] = kept.etag }
        let (sent, response) = try await send(method, path, query: query, json: json, bytes: bytes, contentType: contentType,
                                              headers: headers, token: signedIn ? membership.token : nil)
        if response.statusCode == 304, let kept {
            // Unchanged since the kept copy: return the already-decoded value without running JSONDecoder again.
            if let cached = kept.decoded as? Answer {
                return (cached, kept.etag, true)
            }
            let answer: Answer = try decodeAnswer(from: kept.data, address: address, method: method, path: path)
            if let address {
                answers.keep(address, etag: kept.etag, data: kept.data, decoded: answer)
            }
            return (answer, kept.etag, true)
        }
        guard (200..<300).contains(response.statusCode) else {
            throw told(Self.error(status: response.statusCode, data: sent), method, path)
        }
        let answer: Answer = try decodeAnswer(from: sent, address: address, method: method, path: path)
        let etag = response.statusCode == 200 ? response.value(forHTTPHeaderField: "etag") : nil
        if let address, let etag {
            answers.keep(address, etag: etag, data: sent, decoded: answer)
        }
        return (answer, etag, false)
    }

    private func decodeAnswer<Answer: Decodable>(from data: Data, address: String?, method: String, path: String) throws -> Answer {
        do {
            return try JSONDecoder().decode(Answer.self, from: data)
        } catch {
            if let address { answers.forget(address) }
            throw told(Self.unreadable, method, path)
        }
    }

    static let unreadable = NetworkError.server(status: 0, message: "The network sent something Fatline couldn’t read.")

    /// Which app and version this is, such as `mac/0.3.91`, so a network can ask old builds to update.
    static let appHeader: String = {
        let platform = "iphone"
        return "\(platform)/\(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0")"
    }()

    /// What this app can show that older builds can't, so a network sends it only to apps that can:
    /// feedback's replies, which aren't signed (design/feedback-replies-plan.md). iPhone only: the Mac's
    /// development is on hold, so it says nothing and never gets one.
    static let featuresHeader: String? = {
        // `left-farcaster`: this build takes a network's word once it has left Farcaster, so a network that
        // has doesn't ask it to update (docs/NETWORK.md, Leaving Farcaster). `lobby-6h`: this build takes a
        // Lobby line's end as the network sends it, so it gets lines that last six hours (`NetworkLobby.kept`).
        "feedback-replies,left-farcaster,lobby-6h"
    }()

    /// Names the app on a request to a network, and on iPhone what it can show (`featuresHeader`).
    static func identify(_ request: inout URLRequest) {
        request.setValue(appHeader, forHTTPHeaderField: "fatline-app")
        if let featuresHeader { request.setValue(featuresHeader, forHTTPHeaderField: "fatline-features") }
    }

    func send(_ method: String, _ path: String, query: [URLQueryItem] = [], json: [String: Any]? = nil, bytes: Data? = nil,
                      contentType: String? = nil, headers: [String: String] = [:], token: String?) async throws -> (Data, HTTPURLResponse) {
        let url = base.appending(path: path)
        var request = URLRequest(url: query.isEmpty ? url : url.appending(queryItems: query), cachePolicy: .reloadIgnoringLocalCacheData,
                                 timeoutInterval: bytes.map { $0.count > 1_000_000 ? 120 : 30 } ?? 30)
        request.httpMethod = method
        Self.identify(&request)
        for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "authorization") }
        if let json {
            request.setValue("application/json", forHTTPHeaderField: "content-type")
            request.httpBody = try JSONSerialization.data(withJSONObject: json)
        } else if let bytes {
            request.setValue(contentType ?? "application/octet-stream", forHTTPHeaderField: "content-type")
            request.httpBody = bytes
        }
        do {
            return try await deliver(request)
        } catch {
            // A request the app called off, such as when a screen closes, isn't the network being down.
            if Task.isCancelled || error is CancellationError || (error as? URLError)?.code == .cancelled { throw CancellationError() }
            throw NetworkError.unreachable
        }
    }

    /// Errors where a request never got to the network, as the first one after the app comes back often doesn't.
    private static let dropped: Set<URLError.Code> = [.networkConnectionLost, .notConnectedToInternet, .cannotConnectToHost,
                                                      .cannotFindHost, .dnsLookupFailed]

    /// Sends a read once more, shortly, if it dropped on the way. Writes go once, since the first may have arrived.
    private func deliver(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        do {
            return try await transport(request)
        } catch let error as URLError where request.httpMethod == "GET" && Self.dropped.contains(error.code) {
            try await Task.sleep(for: retryDelay)
            return try await transport(request)
        }
    }

    static func error(status: Int, data: Data) -> NetworkError {
        struct Problem: Decodable { let message: String?; let status: String?; let code: String? }
        let problem = try? JSONDecoder().decode(Problem.self, from: data)
        if status == 401 { return .notSignedIn }
        if status == 403, problem?.status == "refused" { return .refused }
        if status == 429, problem?.code == "daily-limit", let message = problem?.message { return .dailyLimit(message: message) }
        return .server(status: status, message: problem?.message ?? "The network answered \(status).")
    }
}
