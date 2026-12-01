import CryptoKit
import XCTest
@testable import Fatline

/// Who joined, in Activity since November 27, 2026 (the feed had them before): what the app asks a
/// network and takes from its answer, and where each line sits among the rest.
final class NetworkActivityJoinsTests: XCTestCase {
    private func client(_ server: FakeNetwork) -> NetworkClient {
        let membership = NetworkMembership(host: "pine.example", fid: 3, key: Curve25519.Signing.PrivateKey().rawRepresentation, issued: 0,
                                           approval: "", status: .approved, token: "token-1", expires: .max)
        return NetworkClient(membership: membership, transport: server.transport, retryDelay: .zero, answers: NetworkAnswers())
    }

    private func reply(_ hash: String, time: Int) -> String {
        #"{"kind":"reply","post":{"hash":"\#(hash)","fid":4,"time":\#(time),"text":"hi","mentions":[],"parent":null,"embeds":[],"replies":0,"likes":0,"liked":false,"deleted":false},"parent":null}"#
    }

    private func page(items: [String] = [], joins: String?) -> FakeNetwork.Answer {
        .init(body: #"{"items":[\#(items.joined(separator: ","))],"next":null\#(joins.map { #","joins":\#($0)"# } ?? "")}"#)
    }

    private func join(_ fid: UInt64, _ time: Int64) -> NetworkJoin {
        NetworkJoin(fid: fid, username: "m\(fid)", avatar: nil, time: time)
    }

    private func item(_ hash: String, time: Int) throws -> NetworkActivity.Item {
        try JSONDecoder().decode(NetworkActivity.Item.self, from: Data(reply(hash, time: time).utf8))
    }

    // MARK: Reading the answer

    func testTheAppAsksAndReadsWhoJoined() async throws {
        let server = FakeNetwork([page(items: [reply("0x01", time: 100)], joins: #"[{"fid":7,"username":"sam","avatar":null,"time":200}]"#)])
        let read = try await client(server).activityPage(likes: true, joins: true)
        XCTAssertEqual(server.sent[0].url?.query(), "likes=1&joins=1")
        XCTAssertEqual(read.joins, [NetworkJoin(fid: 7, username: "sam", avatar: nil, time: 200)])
        XCTAssertEqual(read.items.map(\.post.hash), ["0x01"])
    }

    func testANetworkFromBeforeSendsNoneAndAnAppThatDoesntAskTakesNone() async throws {
        let old = FakeNetwork([page(items: [reply("0x01", time: 100)], joins: nil)])
        let read = try await client(old).activityPage(joins: true)
        XCTAssertEqual(read.joins, [])
        XCTAssertEqual(read.items.map(\.post.hash), ["0x01"])

        let mac = FakeNetwork([page(joins: #"[{"fid":7,"username":"sam","avatar":null,"time":200}]"#)])
        let unasked = try await client(mac).activityPage(likes: true)
        XCTAssertEqual(unasked.joins, [], "the Mac asks as it did")
    }

    func testJoinsThatCantBeReadLeaveActivityAsItIs() async throws {
        let server = FakeNetwork([page(items: [reply("0x01", time: 100)], joins: #"{"not":"a list"}"#)])
        let read = try await client(server).activityPage(joins: true)
        XCTAssertEqual(read.joins, [])
        XCTAssertEqual(read.items.map(\.post.hash), ["0x01"])
    }

    // MARK: Where a line sits

    func testEachJoinSitsByWhenAndJoinsWithNothingBetweenShareARow() throws {
        let items = try [item("0x03", time: 300), item("0x01", time: 100)]
        let merged = NetworkActivityEntry.merged(items, [], [], [join(1, 400), join(2, 250), join(3, 200), join(4, 50)])
        XCTAssertEqual(merged.map(\.id), ["joined 1@400", "reply 0x03", "joined 2@250 3@200", "reply 0x01", "joined 4@50"])
        XCTAssertEqual(merged.map(\.when), [400, 300, 250, 100, 50], "a shared row is where its newest join is")
    }

    func testAtTheSameTimeAPostGoesFirstThenAJoin() throws {
        let merged = NetworkActivityEntry.merged([try item("0x01", time: 100)], [], [], [join(1, 100)])
        XCTAssertEqual(merged.map(\.id), ["reply 0x01", "joined 1@100"])
    }

    func testANewJoinDoesntShareARowWithOneSeenBefore() {
        let merged = NetworkActivityEntry.merged([], [], [], [join(3, 9), join(2, 8), join(1, 5)], joinsSeen: 8)
        XCTAssertEqual(merged.map(\.id), ["joined 3@9", "joined 2@8 1@5"])
    }

    func testJoinsAloneAreOneRow() {
        XCTAssertEqual(NetworkActivityEntry.merged([], [], [], [join(2, 5), join(1, 3)]).map(\.id), ["joined 2@5 1@3"])
    }
}
