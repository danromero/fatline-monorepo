import CryptoKit
import os
import XCTest
@testable import Fatline

/// Quote posts (design/quote-posts-plan.md): a post's link in the text quotes it, and leaves the text.
final class QuoteLinksTests: XCTestCase {
    private let postHash = "0x" + String(repeating: "ab", count: 20)
    private var link: String { "https://pine.example/p/\(postHash)" }

    func testTheFirstLinkToAPostOnThisNetworkIsFound() throws {
        let text = "See https://example.com and \(link) and https://other.example/p/\(postHash)"
        let found = try XCTUnwrap(QuoteLinks.first(in: text, host: "pine.example"))
        XCTAssertEqual(found.link.hash, postHash)
        XCTAssertEqual(String(text[found.range]), link)
        XCTAssertEqual(QuoteLinks.first(in: text, host: "other.example")?.link.host, "other.example")
        XCTAssertNil(QuoteLinks.first(in: "No links here", host: "pine.example"))
        XCTAssertNil(QuoteLinks.first(in: "https://pine.example/p/0x1234", host: "pine.example"), "not a post's hash")
        XCTAssertNil(QuoteLinks.first(in: "https://pine.example/i/CODE", host: "pine.example"), "an invite isn't a post")
    }

    func testTheLinkLeavesTheTextAndTheSentenceStillReads() throws {
        func removed(_ text: String) throws -> String {
            QuoteLinks.removing(try XCTUnwrap(QuoteLinks.first(in: text, host: "pine.example")).range, from: text)
        }
        XCTAssertEqual(try removed("Doing this tomorrow. \(link)"), "Doing this tomorrow.")
        XCTAssertEqual(try removed("Doing this tomorrow.\n\n\(link)\n"), "Doing this tomorrow.")
        XCTAssertEqual(try removed("See \(link) for the plan"), "See for the plan")
        XCTAssertEqual(try removed("\(link) is the plan"), "is the plan")
        XCTAssertEqual(try removed(link), "")
    }

    func testTheCaretGoesWhereTheLinkWasOrToTheEnd() throws {
        func caret(_ text: String) throws -> Int {
            let range = try XCTUnwrap(QuoteLinks.first(in: text, host: "pine.example")).range
            let result = QuoteLinks.removing(range, from: text)
            return result.distance(from: result.startIndex, to: QuoteLinks.caret(removing: range, from: text, leaving: result))
        }
        XCTAssertEqual(try caret("Look at these \(link)"), "Look at these".count, "a saved draft's quote: the end, not after the L")
        XCTAssertEqual(try caret("See \(link) for the plan"), "See ".count)
        XCTAssertEqual(try caret(link), 0)
    }

    func testOnlyATrailingLinkToTheQuotedPostLeavesARow() {
        XCTAssertEqual(QuoteLinks.trimmingTrailing(hash: postHash, host: "pine.example", from: "Doing this.\n\n\(link)"), "Doing this.")
        XCTAssertEqual(QuoteLinks.trimmingTrailing(hash: postHash.uppercased().replacingOccurrences(of: "0X", with: "0x"), host: "pine.example",
                                                   from: "Doing this. \(link) "), "Doing this.")
        let other = "0x" + String(repeating: "cd", count: 20)
        XCTAssertEqual(QuoteLinks.trimmingTrailing(hash: other, host: "pine.example", from: "Doing this. \(link)"), "Doing this. \(link)",
                       "a link to another post stays")
        XCTAssertEqual(QuoteLinks.trimmingTrailing(hash: postHash, host: "pine.example", from: "\(link) is the plan"), "\(link) is the plan",
                       "in the middle, it's part of what they wrote")
        XCTAssertEqual(QuoteLinks.trimmingTrailing(hash: postHash, host: "other.example", from: "Doing this. \(link)"), "Doing this. \(link)")
    }

    // MARK: What a network sends

    private func post(_ hash: String, fid: Int = 3, text: String = "Doing this tomorrow.", embeds: [String] = []) -> String {
        #"{"hash":"\#(hash)","fid":\#(fid),"time":100,"text":"\#(text)","mentions":[],"parent":null,"embeds":[\#(embeds.joined(separator: ","))],"replies":0,"likes":0,"liked":false,"deleted":false}"#
    }

    func testAQuotedPostComesWithItsTimeAndPictures() throws {
        let quoted = #"{"hash":"0xq","fid":4,"time":90,"text":"Took the ferry","mentions":[],"embeds":[{"type":"image","url":"https://pine.example/m/a","width":4,"height":3,"src":"https://pine.example/media/a"}]}"#
        let json = post("0x1", embeds: [#"{"type":"post","hash":"0xq","post":\#(quoted)}"#])
        let read = try JSONDecoder().decode(NetworkPost.self, from: Data(json.utf8))
        let embed = try XCTUnwrap(read.embeds.first?.post)
        XCTAssertEqual(embed.time, 90)
        XCTAssertEqual(embed.embeds?.compactMap(\.src), ["https://pine.example/media/a"])
        XCTAssertTrue(read.fitsLimits)
    }

    func testALinkToAPostHereComesWithThatPost() throws {
        let quoted = #"{"hash":"\#(postHash)","fid":4,"time":90,"text":"Took the ferry","mentions":[],"embeds":[]}"#
        let json = post("0x1", text: "Doing this. \(link)", embeds: [#"{"type":"link","url":"\#(link)","post":\#(quoted)}"#])
        let read = try JSONDecoder().decode(NetworkPost.self, from: Data(json.utf8))
        XCTAssertEqual(read.embeds.first?.type, "link")
        XCTAssertEqual(read.embeds.first?.post?.hash, postHash)
    }

    func testAQuotedPostWithPostsInItIsntWhatANetworkSends() throws {
        let nested = #"{"type":"post","hash":"0xz","post":{"hash":"0xz","fid":5,"text":"Deeper"}}"#
        let quoted = #"{"hash":"0xq","fid":4,"time":90,"text":"Took the ferry","mentions":[],"embeds":[\#(nested)]}"#
        let json = post("0x1", embeds: [#"{"type":"post","hash":"0xq","post":\#(quoted)}"#])
        XCTAssertFalse(try JSONDecoder().decode(NetworkPost.self, from: Data(json.utf8)).fitsLimits)
    }

    @MainActor
    func testActivityAsksForQuotesAndReadsThem() async throws {
        let asked = OSAllocatedUnfairLock<URL?>(initialState: nil)
        let quoting = post("0x2", fid: 5, text: "Doing this.", embeds: [#"{"type":"post","hash":"0x1","post":null}"#])
        let item = #"{"kind":"quote","post":\#(quoting),"parent":\#(post("0x1"))}"#
        let membership = NetworkMembership(host: "pine.example", fid: 3, key: Curve25519.Signing.PrivateKey().rawRepresentation, issued: 0,
                                           approval: "", status: .approved, token: "token-1", expires: .max)
        let client = NetworkClient(membership: membership, transport: { request in
            asked.withLock { $0 = request.url }
            return (Data(#"{"items":[\#(item)],"next":null}"#.utf8),
                    HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }, answers: NetworkAnswers())
        let read = try await client.activity(likes: true, quotes: true)
        XCTAssertEqual(asked.withLock { $0 }?.absoluteString, "https://pine.example/api/v1/activity?likes=1&quotes=1")
        let first = try XCTUnwrap(read.first)
        XCTAssertEqual(first.kind, "quote")
        XCTAssertEqual(first.post.hash, "0x2", "a quote's row opens the post that quotes yours")
        XCTAssertEqual(NetworkActivityList.action(first), " quoted your post")
        let unasked = try await client.activity(likes: true)
        XCTAssertTrue(unasked.isEmpty, "a quote that wasn't asked for isn't shown")
    }
}
