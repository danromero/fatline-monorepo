import Foundation

/// The newest TestFlight build Friends can install, as `FatlineBuildFeed` in Info.plist serves it.
/// Only TestFlight.xcconfig sets that address, so open source and development builds never ask.
struct BuildFeed: Decodable, Equatable {
    let build: Int
    let link: URL

    /// The feed's build when it's newer than `build`, for What's New's Open TestFlight. The link has to be
    /// TestFlight's, because the alert and that row send people there.
    static func newer(_ data: Data, than build: Int) -> BuildFeed? {
        guard let feed = try? JSONDecoder().decode(BuildFeed.self, from: data),
              feed.build > build,
              feed.link.scheme == "https", feed.link.host() == "testflight.apple.com"
        else { return nil }
        return feed
    }

    /// The feed's build when it's newer than this one and hasn't been offered before, for the alert.
    static func offer(_ data: Data, current: Int, announced: Int) -> BuildFeed? {
        newer(data, than: max(current, announced))
    }
}
