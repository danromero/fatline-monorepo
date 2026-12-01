import Foundation

/// A link to an invite: the invite page's `fatline://join?network=<host>&invite=<code>` button, or the
/// invite's own address, `https://<host>/i/<code>`, which opens the app straight away where the
/// network's domain is associated with it (universal links). Add Network takes either when typed or
/// pasted. Anything else isn't one. design/network-invites-plan.md.
struct InviteLink: Equatable, Hashable, Sendable {
    let host: String
    let code: String

    /// The code the way Add Network reads it, `CODE@host`.
    var typed: String { "\(code)@\(host)" }

    init?(_ url: URL) {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        let typedHost: String?
        let typedCode: String?
        switch parts.scheme?.lowercased() {
        case "fatline":
            guard parts.host?.lowercased() == "join", parts.path.isEmpty || parts.path == "/" else { return nil }
            typedHost = parts.queryItems?.first { $0.name == "network" }?.value
            typedCode = parts.queryItems?.first { $0.name == "invite" }?.value
        case "https", "http":
            // `/i/<code>`, nothing more, on the network's own address.
            let segments = parts.percentEncodedPath.split(separator: "/", omittingEmptySubsequences: false)
            guard segments.count == 3, segments[0].isEmpty, segments[1] == "i", parts.query == nil, parts.fragment == nil,
                  let name = parts.host else { return nil }
            typedHost = "\(parts.scheme!)://\(name)" + (parts.port.map { ":\($0)" } ?? "")
            typedCode = String(segments[2]).removingPercentEncoding
        default:
            return nil
        }
        // The same checks as an address typed into Add Network, so a link can't name anything a person couldn't.
        guard let typedHost, let host = NetworkMessages.host(from: typedHost), let typedCode, Self.isCode(typedCode) else { return nil }
        self.host = host
        self.code = typedCode
    }

    /// 1 to 128 characters from `A-Z a-z 0-9 - . _ ~`, as every invite code is.
    static func isCode(_ text: String) -> Bool {
        let allowed = Set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")
        return (1...128).contains(text.count) && text.allSatisfy(allowed.contains)
    }
}
