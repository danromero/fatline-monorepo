import Foundation

/// What a network's welcome says, once on this device after its first read: where posts live and who
/// let the members in, from the network's own facts, so it stays true for any network (owner, November 24, 2026).
struct NetworkWelcome: Identifiable, Hashable {
    let host: String
    let name: String
    let icon: String?
    /// Where posts live, and how long they last.
    private(set) var server: String
    /// Who let the members in.
    let invited: String
    /// An account the network keeps itself, with no Farcaster behind it, whose welcome doesn't speak of
    /// Farcaster (the relaunch canvas, 5 In).
    var ownAccount = false

    var id: String { host }

    init(membership: NetworkMembership, retention: String, members: [NetworkMember], you: UInt64?) {
        host = membership.host
        name = membership.title
        icon = membership.icon
        server = Self.serverLine(retention)
        invited = Self.invitedLine(members.filter { $0.role == "admin" }, you: you)
        ownAccount = membership.hasOwnDevice
        if ownAccount { server = Self.ownServerLine(retention) }
    }

    /// The same for an account the network keeps: "Its own server. Posts vanish after 14 days."
    static func ownServerLine(_ retention: String) -> String {
        guard let days = retentionDays(retention) else { return "Its own server." }
        return "Its own server. Posts vanish after \(days) days."
    }

    /// A network deletes each post a number of days after it's sent ("30 days"), or keeps it ("forever").
    static func serverLine(_ retention: String) -> String {
        guard let days = retentionDays(retention) else { return "Its own private server." }
        return "Private server. Posts vanish after \(days) days."
    }

    /// The days in "30 days", or nil for "forever" or anything else.
    static func retentionDays(_ retention: String) -> Int? {
        let parts = retention.split(separator: " ")
        guard parts.count == 2, parts[1] == "days", let days = Int(parts[0]), days > 0 else { return nil }
        return days
    }

    /// The admin by name, or you when you're the admin. A network with several admins names none.
    static func invitedLine(_ admins: [NetworkMember], you: UInt64?) -> String {
        guard admins.count == 1, let admin = admins.first else { return "A small group, invited by its admins." }
        if admin.fid == you { return "A small group, invited by you." }
        let name = admin.displayName.isEmpty ? admin.handle : admin.displayName
        return "A small group, invited by \(name)."
    }
}

/// The composer's tip, above its bar until your first post in a network from this device or its ×
/// (option A on the [canvas](https://claude.ai/artifact/9K4oEC8qbYpqrHLP6iG3kU), owner, November 25,
/// 2026): who sees the post, and the welcome's facts, from the network's own settings.
struct NetworkFirstPostTip: Hashable {
    let title: String
    let detail: String

    init(name: String, retention: String) {
        title = "Only \(name) sees this"
        detail = Self.detailLine(retention)
    }

    static func detailLine(_ retention: String) -> String {
        guard let days = NetworkWelcome.retentionDays(retention) else { return "Kept until you delete it." }
        return "Deletes after \(days) days."
    }
}
