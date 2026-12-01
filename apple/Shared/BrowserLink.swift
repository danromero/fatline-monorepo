import Foundation

/// A browser asking to be signed in to a network (docs/NETWORK.md, Browsers): the address it shows as
/// a code to scan, `https://<host>/w/<key>?name=<name>&t=<seconds>`, which opens the app straight away
/// where the network's domain is associated with it (universal links), or that page's button,
/// `fatline://open?network=<host>&web=<key>&name=<name>&t=<seconds>`. Either may carry `invite`.
/// Anything else isn't one. Everything in it is the browser's word, or the word of whoever sent the
/// link, so the app asks, and shows a name only when it's one the web app makes (`cleanName`).
struct BrowserLink: Equatable, Hashable, Sendable {
    /// How old a link may be, in seconds: as long as the browser keeps the key in it. It makes a new
    /// key and a new code every two minutes, so approving an older code would make a live key that
    /// nobody holds.
    static let maxAge: Int64 = 2 * 60
    /// How far ahead of this device's clock a link may be, in seconds.
    static let maxAhead: Int64 = 60
    /// What a browser shows as when it gave no name, or one that isn't the web app's.
    static let unnamed = "A browser"

    let host: String
    /// The Ed25519 network key the browser holds: 32 bytes.
    let key: Data
    /// What the browser calls itself, such as "Chrome on Mac", when that's a name the web app makes.
    let name: String?
    /// When the browser made the link, in seconds, when it says.
    let made: Int64?
    /// An invite code, for someone joining.
    let invite: String?

    init?(_ url: URL) {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false), parts.user == nil, parts.password == nil else { return nil }
        let fields = Self.fields(parts.percentEncodedQuery)
        let typedHost: String?
        let typedKey: String?
        switch parts.scheme?.lowercased() {
        case "fatline":
            guard parts.host?.lowercased() == "open", parts.path.isEmpty || parts.path == "/" else { return nil }
            typedHost = fields["network"]
            typedKey = fields["web"]
        case "https", "http":
            // `/w/<key>`, nothing more, on the network's own address.
            let segments = parts.percentEncodedPath.split(separator: "/", omittingEmptySubsequences: false)
            guard segments.count == 3, segments[0].isEmpty, segments[1] == "w", parts.fragment == nil,
                  let name = parts.host else { return nil }
            typedHost = "\(parts.scheme!)://\(name)" + (parts.port.map { ":\($0)" } ?? "")
            typedKey = String(segments[2])
        default:
            return nil
        }
        // The same checks as an address typed into Add Network, so a link can't name anything a person couldn't.
        guard let typedHost, let host = NetworkMessages.host(from: typedHost), let key = typedKey.flatMap(Self.key) else { return nil }
        self.host = host
        self.key = key
        name = fields["name"].flatMap(Self.cleanName)
        made = fields["t"].flatMap(Self.seconds)
        invite = fields["invite"].flatMap { InviteLink.isCode($0) ? $0 : nil }
    }

    /// What the app calls the browser, on the screen and to the network.
    var shownName: String { name ?? Self.unnamed }

    /// Whether the browser made the link lately enough to act on. One that doesn't say when is too old.
    func isLive(at now: Date = .now) -> Bool {
        guard let made else { return false }
        let age = Int64(now.timeIntervalSince1970) - made
        return age <= Self.maxAge && age >= -Self.maxAhead
    }

    /// Why this device can't approve the browser, found before anything is sent.
    enum Problem: LocalizedError, Equatable {
        case expired
        /// No membership on this device for the link's network, in or waiting, or no device key.
        case notMember

        var errorDescription: String? {
            switch self {
            case .expired: "This code has expired. Reload the page on your computer and scan again."
            case .notMember: "You’re not in this network on this iPhone."
            }
        }
    }

    /// The membership a join for this browser goes out under: this device's, in the link's network or
    /// waiting to be. Or why there's nothing to send.
    func membership(in memberships: [NetworkMembership], device: NetworkDevice?, now: Date = .now) -> Result<NetworkMembership, Problem> {
        guard isLive(at: now) else { return .failure(.expired) }
        // A membership with a device key of its own approves with that; a Farcaster one with this device's.
        guard let membership = memberships.first(where: { $0.host == host }), membership.hasOwnDevice || membership.fid == device?.fid,
              membership.status != .refused else { return .failure(.notMember) }
        return .success(membership)
    }

    /// The link's invite as the invite page's own button, which Add Network takes.
    var inviteLink: URL? {
        guard let invite else { return nil }
        var parts = URLComponents()
        parts.scheme = "fatline"
        parts.host = "join"
        parts.queryItems = [URLQueryItem(name: "network", value: host), URLQueryItem(name: "invite", value: invite)]
        return parts.url
    }

    // MARK: Reading the link

    /// `0x` and 64 hex digits, in either case, as 32 bytes.
    static func key(_ text: String) -> Data? {
        let digits = Set("0123456789abcdef")
        let lowered = text.lowercased()
        guard text.hasPrefix("0x"), lowered.count == 66, lowered.dropFirst(2).allSatisfy(digits.contains) else { return nil }
        return Data(hex: lowered)
    }

    /// The browser's name, if it's fit to show and to send: once trimmed, exactly one the web app makes
    /// (`browserName` in network/web/src/lib/signin.ts), such as "Chrome on Mac", "Edge" or "A browser
    /// on Linux", capitals and all. A link's name is whatever its sender typed, and it shows in bold
    /// beside Approve, so nothing else is shown: "Fatline · re-verify to keep posting" reads as
    /// "A browser". The approving screen, the `label` sent with the join, and the label a network
    /// sends back for Activity's line all go through here.
    static func cleanName(_ text: String) -> String? {
        let name = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return names.contains(name) ? name : nil
    }

    /// Every name the web app makes: a browser, or a browser on a system.
    private static let names: Set<String> = {
        let browsers = ["Chrome", "Safari", "Firefox", "Edge", unnamed]
        let systems = ["Mac", "Windows", "Chromebook", "Linux"]
        return Set(browsers + browsers.flatMap { browser in systems.map { "\(browser) on \($0)" } })
    }()

    /// A time in whole seconds: digits alone.
    private static func seconds(_ text: String) -> Int64? {
        let digits = Set("0123456789")
        guard (1...12).contains(text.count), text.allSatisfy(digits.contains) else { return nil }
        return Int64(text)
    }

    /// A query's fields as a web page reads them: `+` is a space, and the first of a name counts. One
    /// that isn't valid text is left out.
    private static func fields(_ query: String?) -> [String: String] {
        var fields: [String: String] = [:]
        for pair in (query ?? "").split(separator: "&") {
            let halves = pair.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
            guard let name = decoded(halves[0]), fields[name] == nil, let value = decoded(halves.count > 1 ? halves[1] : "") else { continue }
            fields[name] = value
        }
        return fields
    }

    private static func decoded(_ text: Substring) -> String? {
        text.replacingOccurrences(of: "+", with: " ").removingPercentEncoding
    }
}
