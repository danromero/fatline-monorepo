import Foundation

/// A post as a feed shows it, from a network's own.
struct FeedCast: Codable, Hashable, Identifiable, Sendable {
    struct Quote: Codable, Hashable, Sendable {
        let fid: UInt64
        let handle: String
        let text: String
        /// A network's quote has these, and shows as X shows one (`QuoteCard`): the quoted post's hash,
        /// which opens it, when it was sent, its author's picture, and its first picture, as links from
        /// the network's own host. All optional, as a network from before quotes showed them sends none.
        var hash: String? = nil
        var time: Int64? = nil
        var avatar: String? = nil
        var picture: String? = nil
        /// The quoted post is gone: deleted, or past the network's days.
        var deleted: Bool? = nil

        /// A quote of a post that's gone, which shows as "This post was deleted".
        static func gone(hash: String) -> Quote {
            Quote(fid: 0, handle: "", text: "", hash: hash, deleted: true)
        }

        /// A network's quote of feedback's reply, which shows its speech bubble, as `FeedCast.isFeedback`.
        var isFeedback: Bool {
            hash != nil && deleted != true && fid == MentionSuggestions.feedbackFID
        }
    }

    let hash: String
    let fid: UInt64
    /// Unix seconds.
    let time: Int64
    let text: String
    var links: [String]? = nil
    var quote: Quote? = nil
    /// The author's profile picture at the time this cast was read.
    var avatar: String? = nil
    /// Pictures attached to the cast. Video and other attachments are left out when it's read.
    var images: [String]? = nil
    /// For a post in a Fatline network: the network's host, which serves its pictures itself.
    var mediaHost: String? = nil
    /// Each picture's width over its height, in the order of `images`, when the post said: a network
    /// does. Zero for one it didn't. It lets a row take its shape before the picture loads.
    var imageRatios: [Double]? = nil
    /// For a post in a Fatline network: the members its text mentions, by username, so each @username
    /// can open that member's card on iPhone.
    var mentions: [String: UInt64]? = nil

    /// A picture to show, and its shape when known.
    struct Picture: Hashable {
        let url: URL
        let ratio: CGFloat?
    }

    var id: String { hash }
    var date: Date { Date(timeIntervalSince1970: TimeInterval(time)) }

    /// A network's post from feedback (`NetworkPost.isFeedback`), which shows its speech bubble where a
    /// member's picture goes. iPhone only: the Mac's development is on hold, and it keeps its rows as they are.
    var isFeedback: Bool {
        mediaHost != nil && fid == MentionSuggestions.feedbackFID
    }

    var avatarURL: URL? { avatar.flatMap(picture) }
    var imageURLs: [URL] { pictures.map(\.url) }

    var pictures: [Picture] {
        let ratios = imageRatios ?? []
        return (images ?? []).enumerated().compactMap { index, link in
            guard let url = picture(link) else { return nil }
            let ratio = index < ratios.count && ratios[index].isFinite && ratios[index] > 0 ? CGFloat(ratios[index]) : nil
            return Picture(url: url, ratio: ratio)
        }
    }

    private func picture(_ link: String) -> URL? {
        Self.picture(link, mediaHost: mediaHost)
    }

    /// A picture's address, from the network's own host for a network's post, or else any HTTPS host
    /// that `imageURL` allows. A quoted post's pictures use it too.
    static func picture(_ link: String, mediaHost: String?) -> URL? {
        if let mediaHost, let url = networkMediaURL(link, host: mediaHost) { return url }
        return imageURL(link)
    }

    /// A picture a network serves from its own `/media/` path. A network on this computer, as when
    /// testing, uses plain HTTP, as its API does.
    static func networkMediaURL(_ link: String, host: String) -> URL? {
        guard let url = URL(string: link), url.host(percentEncoded: false).map({ "\($0)\(url.port.map { ":\($0)" } ?? "")" }) == host,
              url.path().hasPrefix("/media/") else { return nil }
        let local = host.hasPrefix("localhost") || host.hasPrefix("127.0.0.1")
        return url.scheme == (local ? "http" : "https") ? url : nil
    }

    /// A picture's author chooses its address, so only HTTPS to a named public host is fetched. That
    /// keeps a cast from making this device call something on its own network.
    static func imageURL(_ link: String) -> URL? {
        guard let url = URL(string: link), url.scheme?.lowercased() == "https", let host = url.host()?.lowercased(),
              host.contains("."), host.contains(where: \.isLetter), !host.contains(":"),
              !host.hasSuffix(".local"), !host.hasSuffix(".localhost"), !host.hasSuffix(".internal") else { return nil }
        return url
    }

    /// Web links that can be opened safely. The server only sends these, and this checks again.
    var webLinks: [URL] {
        (links ?? []).compactMap { link in
            guard let url = URL(string: link), let scheme = url.scheme?.lowercased(),
                  scheme == "https" || scheme == "http", url.host() != nil else { return nil }
            return url
        }
    }

    var isReadable: Bool {
        date <= .now.addingTimeInterval(300) &&
            (!text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !webLinks.isEmpty || !imageURLs.isEmpty || quote != nil)
    }
}

extension FeedCast {
    /// What a link shows. Only a leading www. comes off, so a label can't be made to read as another site.
    static func label(for url: URL) -> String {
        let host = url.host() ?? ""
        let shown = host.lowercased().hasPrefix("www.") ? String(host.dropFirst(4)) : host
        return shown + (url.path() == "/" ? "" : url.path())
    }

    /// The feed's short timestamp, such as Now, 5m, 3h, or 2d.
    func shortAge(at now: Date) -> String {
        Self.shortAge(of: date, at: now)
    }

    /// The same for any date, such as when a post was last liked.
    static func shortAge(of date: Date, at now: Date) -> String {
        let seconds = max(0, Int(now.timeIntervalSince(date)))
        if seconds < 60 { return "Now" }
        if seconds < 3600 { return "\(seconds / 60)m" }
        if seconds < 86400 { return "\(seconds / 3600)h" }
        if seconds < 604800 { return "\(seconds / 86400)d" }
        return date.formatted(.dateTime.month(.abbreviated).day())
    }
}
