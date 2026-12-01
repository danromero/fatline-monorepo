import Foundation

/// Who liked a post, newest first (`GET /posts/{hash}/likes`), a page at a time: Liked by. Any member
/// sees any post's, as they see its count ([owner], November 29, 2026). A story's stay in its Seen by.
struct NetworkLikers: Codable, Hashable, Sendable {
    struct Liker: Codable, Hashable, Identifiable, Sendable {
        let fid: UInt64
        let username: String
        var avatar: String?
        let time: Int64

        var id: UInt64 { fid }
    }

    let likers: [Liker]
    /// The cursor for the page after this one, or nil at the end.
    let next: String?

    /// How many a page names at most, as the network sends them.
    static let page = 100

    /// What an honest network sends: a page at most, with short names and links, each person once.
    var kept: NetworkLikers {
        var seen = Set<UInt64>()
        let fitting = likers.prefix(Self.page).filter {
            NetworkLimits.fits($0.username, NetworkLimits.usernameBytes) && NetworkLimits.fits($0.avatar, NetworkLimits.addressBytes)
                && seen.insert($0.fid).inserted
        }
        return NetworkLikers(likers: Array(fitting), next: next.flatMap { NetworkLimits.fits($0, NetworkLimits.addressBytes) ? $0 : nil })
    }
}
