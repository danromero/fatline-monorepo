import Foundation

/// Links to posts in the same network, which quote them (design/quote-posts-plan.md). There's no Quote
/// button: a post's link pasted into the composer leaves the text and the post goes in as the network's
/// own quote. A row never shows such a link at the end of a post's text, since the card says it.
enum QuoteLinks {
    private static let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue)

    /// The first link in `text` to a post on `host`, and where it is in the text.
    static func first(in text: String, host: String) -> (link: PostLink, range: Range<String.Index>)? {
        let matches = detector?.matches(in: text, range: NSRange(text.startIndex..., in: text)) ?? []
        for match in matches.prefix(20) {
            guard let url = match.url, let link = PostLink(url), link.host == host,
                  let range = Range(match.range, in: text) else { continue }
            return (link, range)
        }
        return nil
    }

    /// `text` without the link at `range`. At the end, the space before it goes too; in the middle, one
    /// of the spaces around it, so the sentence still reads.
    static func removing(_ range: Range<String.Index>, from text: String) -> String {
        let before = text[..<range.lowerBound]
        let after = text[range.upperBound...]
        if after.allSatisfy(\.isWhitespace) {
            return String(before.reversed().drop(while: \.isWhitespace).reversed())
        }
        if before.isEmpty || before.last?.isWhitespace == true {
            return String(before) + String(after.drop { $0 == " " })
        }
        return String(before) + String(after)
    }

    /// Where the caret goes in `result`, `text` once `removing` took out the link at `range`: where the
    /// link was, or the end when it was last. Left alone, the text field put it after the first letter
    /// when a saved draft's quote came back, so typing went in there.
    static func caret(removing range: Range<String.Index>, from text: String, leaving result: String) -> String.Index {
        let offset = text.distance(from: text.startIndex, to: range.lowerBound)
        return result.index(result.startIndex, offsetBy: min(offset, result.count))
    }

    /// `text` without a link to post `hash` on `host` at its end, as a post sent with its quote's link
    /// still in it, from a build before quotes, has it. Any other text stays as it is.
    static func trimmingTrailing(hash: String, host: String, from text: String) -> String {
        guard let found = last(in: text, host: host), found.link.hash == hash.lowercased(),
              text[found.range.upperBound...].allSatisfy(\.isWhitespace) else { return text }
        return removing(found.range, from: text)
    }

    /// The last link in `text` to a post on `host`.
    private static func last(in text: String, host: String) -> (link: PostLink, range: Range<String.Index>)? {
        let matches = detector?.matches(in: text, range: NSRange(text.startIndex..., in: text)) ?? []
        for match in matches.suffix(20).reversed() {
            guard let url = match.url, let link = PostLink(url), link.host == host,
                  let range = Range(match.range, in: text) else { continue }
            return (link, range)
        }
        return nil
    }
}
