import XCTest
@testable import Fatline

/// The feed one conversation a stack (docs/FEED-THREADING.md). The network decides what each stack
/// holds and network/test/threads.test.ts checks it; this is the app's side.
final class NetworkThreadsTests: XCTestCase {
    private func post(_ hash: String, _ time: Int64, parent: String? = nil, root: String? = nil) -> NetworkPost {
        NetworkPost(hash: hash, fid: 1, time: time, text: hash, mentions: [], parent: parent, parentFid: parent.map { _ in 1 }, root: root,
                    embeds: [], replies: 0, likes: 0, liked: false, deleted: false)
    }

    func testAPageReadsConversationsWithTheirRoots() throws {
        let json = """
        { "items": [{ "post": { "hash": "R", "fid": 1, "time": 1, "text": "", "mentions": [], "parent": null, "parentFid": null, "root": null,
                                "embeds": [], "replies": 1, "likes": 0, "liked": false, "deleted": true },
                      "replies": [{ "hash": "a", "fid": 2, "time": 2, "text": "Hi", "mentions": [], "parent": "x", "parentFid": 3, "root": "R",
                                    "embeds": [], "replies": 0, "likes": 0, "liked": false, "deleted": false }],
                      "more": true }],
          "next": null }
        """
        struct Page: Decodable { let items: [NetworkThread]?; let posts: [NetworkPost]? }
        let page = try JSONDecoder().decode(Page.self, from: Data(json.utf8))
        let threads = NetworkThread.page(items: page.items, posts: page.posts)
        XCTAssertEqual(threads.map(\.id), ["R"])
        XCTAssertEqual(threads[0].replies.map(\.conversation), ["R"])
        XCTAssertTrue(threads[0].more)
        XCTAssertTrue(threads[0].post.deleted)
    }

    func testAnOlderNetworkSendsEachPostAndReplyAsItsOwn() {
        let threads = NetworkThread.page(items: nil, posts: [post("a", 2, parent: "R"), post("R", 1)])
        XCTAssertEqual(threads.map(\.id), ["a", "R"])
        XCTAssertTrue(threads.allSatisfy { $0.replies.isEmpty && !$0.more })
        XCTAssertEqual(post("a", 2, parent: "R").conversation, "R", "without a root, the parent is the conversation")
    }

    func testPostsAreEveryPostInTheStacksNewestFirst() {
        let threads = [
            NetworkThread(post: post("R", 1), replies: [post("a", 5, parent: "R", root: "R")], more: true),
            NetworkThread(post: post("S", 4), replies: [], more: false),
        ]
        XCTAssertEqual(NetworkThread.posts(in: threads).map(\.hash), ["a", "S", "R"])
    }

    func testAReplyJustSentMovesItsStackToTheTopWithTheOneBeforeBehindShowMore() {
        let root = post("R", 1)
        let threads = [
            NetworkThread(post: post("S", 4), replies: [], more: false),
            NetworkThread(post: root, replies: [post("a", 3, parent: "R", root: "R")], more: false),
        ]
        let sent = post("b", 5, parent: "R", root: "R")
        let after = NetworkThread.adding(sent, to: root, in: threads)
        XCTAssertEqual(after.map(\.id), ["R", "S"])
        XCTAssertEqual(after[0].replies.map(\.hash), ["b"])
        XCTAssertTrue(after[0].more, "a is behind Show more now")
    }

    func testAReplyToAReplyBringsItsParent() {
        let a = post("a", 3, parent: "R", root: "R")
        let threads = [NetworkThread(post: post("R", 1), replies: [a], more: false)]
        let after = NetworkThread.adding(post("b", 5, parent: "a", root: "R"), to: a, in: threads)
        XCTAssertEqual(after[0].replies.map(\.hash), ["a", "b"])
        XCTAssertFalse(after[0].more, "nothing is hidden: a still shows")
    }

    func testAReplyToAConversationNotInTheFeedWaitsForTheRead() {
        let threads = [NetworkThread(post: post("S", 4), replies: [], more: false)]
        XCTAssertEqual(NetworkThread.adding(post("b", 5, parent: "R", root: "R"), to: post("R", 1), in: threads), threads)
    }

    // MARK: Who joined

    private func join(_ fid: UInt64, _ time: Int64) -> NetworkJoin {
        NetworkJoin(fid: fid, username: "m\(fid)", avatar: nil, time: time)
    }

    func testAPageReadsItsJoinsAndAnOlderNetworkSendsNone() throws {
        struct Page: Decodable { let joins: [NetworkJoin]? }
        let page = try JSONDecoder().decode(Page.self, from: Data("""
        { "items": [], "joins": [{ "fid": 7, "username": "sam", "avatar": null, "time": 1700000000 }], "next": null }
        """.utf8))
        XCTAssertEqual(page.joins, [NetworkJoin(fid: 7, username: "sam", avatar: nil, time: 1_700_000_000)])
        XCTAssertNil(try JSONDecoder().decode(Page.self, from: Data(#"{ "items": [], "next": null }"#.utf8)).joins)
    }

    func testAJoinPastWhatANetworkCanSendIsDropped() {
        let long = NetworkJoin(fid: 9, username: String(repeating: "x", count: NetworkLimits.usernameBytes + 1), avatar: nil, time: 1)
        XCTAssertEqual(NetworkJoin.kept([join(1, 2), long]).map(\.fid), [1])
        XCTAssertEqual(NetworkJoin.kept((0..<200).map { join(UInt64($0), 1) }).count, NetworkLimits.page)
    }
}
