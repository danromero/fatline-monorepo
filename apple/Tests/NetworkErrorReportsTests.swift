import CryptoKit
import XCTest
@testable import Fatline

/// Errors from a network go to its admin once, offline and ended sessions go to no one, and an admin's
/// errors and feedback sit among Activity's items by time.
final class NetworkErrorReportsTests: XCTestCase {
    private final class Heard: @unchecked Sendable {
        private let lock = NSLock()
        private var failures: [NetworkFailure] = []
        func add(_ failure: NetworkFailure) { lock.withLock { failures.append(failure) } }
        var all: [NetworkFailure] { lock.withLock { failures } }
    }

    private func client(_ server: FakeNetwork, heard: Heard) -> NetworkClient {
        let membership = NetworkMembership(host: "pine.example", fid: 3, key: Curve25519.Signing.PrivateKey().rawRepresentation, issued: 0,
                                           approval: "", status: .approved, token: "token-1", expires: .max)
        var client = NetworkClient(membership: membership, transport: server.transport, retryDelay: .zero, answers: NetworkAnswers())
        client.onError = { heard.add($0) }
        return client
    }

    func testTheNetworksErrorsAndAnswersItCantReadAreHeardWithTheirRequest() async {
        let heard = Heard()
        let server = FakeNetwork([
            .init(status: 500, body: #"{"message":"Something went wrong on the server."}"#),
            .init(body: "not json"),
            .init(status: 400, body: #"{"message":"A note is at most 280 characters."}"#),
        ])
        let client = client(server, heard: heard)
        _ = try? await client.feed()
        _ = try? await client.members()
        try? await client.report("0x01", note: "x")
        XCTAssertEqual(heard.all, [
            NetworkFailure(message: "Something went wrong on the server.", request: "GET /feed", status: 500),
            NetworkFailure(message: "The network sent something Fatline couldn’t read.", request: "GET /members"),
            NetworkFailure(message: "A note is at most 280 characters.", request: "POST /reports", status: 400),
        ])
    }

    func testOfflineAnEndedSessionAnOldBuildAndReportingItselfAreHeardByNoOne() async {
        let heard = Heard()
        let server = FakeNetwork([
            .init(error: URLError(.notConnectedToInternet)),
            .init(error: URLError(.notConnectedToInternet)),
            .init(status: 401, body: #"{"message":"Sign in again."}"#),
            .init(status: 426, body: #"{"message":"Update Fatline."}"#),
            .init(status: 500, body: #"{"message":"Down."}"#),
        ])
        let client = client(server, heard: heard)
        _ = try? await client.feed()
        _ = try? await client.feed()
        _ = try? await client.feed()
        try? await client.reportError(NetworkFailure(message: "Down."))
        XCTAssertEqual(heard.all, [])
    }

    func testTheSameWordsGoOnceInAFewMinutesAndAtMost30AnHour() {
        let reports = NetworkErrorReports()
        let start = Date(timeIntervalSince1970: 1_000_000)
        let failure = NetworkFailure(message: "Down.", request: "GET /feed", status: 500)
        XCTAssertTrue(reports.shouldSend(failure, to: "pine.example", now: start))
        XCTAssertFalse(reports.shouldSend(NetworkFailure(message: "Down."), to: "pine.example", now: start + 60), "the same words, from a screen")
        XCTAssertTrue(reports.shouldSend(failure, to: "oak.example", now: start + 60), "another network")
        XCTAssertTrue(reports.shouldSend(failure, to: "pine.example", now: start + NetworkErrorReports.quiet))
        for index in 2..<NetworkErrorReports.hourly {
            XCTAssertTrue(reports.shouldSend(NetworkFailure(message: "Error \(index)"), to: "pine.example", now: start + 400))
        }
        XCTAssertFalse(reports.shouldSend(NetworkFailure(message: "One too many"), to: "pine.example", now: start + 400))
        XCTAssertTrue(reports.shouldSend(NetworkFailure(message: "One too many"), to: "pine.example", now: start + 400 + 3600))
    }

    func testAnAdminsInboxIsReadAndOneThatDoesntFitIsLeftOut() async throws {
        let heard = Heard()
        let item = #"{"kind":"reply","post":{"hash":"0x01","fid":4,"time":100,"text":"hi","mentions":[],"parent":null,"embeds":[],"replies":0,"likes":0,"liked":false,"deleted":false},"parent":null}"#
        let inbox = #"[{"kind":"error","id":"12","time":150,"fid":4,"username":"sam","text":"Down.","detail":"GET /feed · 500 · iphone/0.5"},"#
            + #"{"kind":"feedback","id":"0xab","time":90,"fid":5,"username":"ava","text":"The feed jumps @feedback"},"#
            + #"{"kind":"alarm","id":"1","time":80,"fid":5,"username":"ava","text":"?"}]"#
        let server = FakeNetwork([.init(body: #"{"items":[\#(item)],"next":null,"inbox":\#(inbox)}"#)])
        let page = try await client(server, heard: heard).activityPage(likes: true, inbox: true)
        XCTAssertEqual(server.sent[0].url?.query(), "likes=1&inbox=1")
        XCTAssertEqual(page.inbox.map(\.ref), ["12", "0xab"])
        XCTAssertEqual(page.inbox[0].landing.page, "errors")
        XCTAssertEqual(page.inbox[0].landing.item, "e12")
        XCTAssertEqual(page.inbox[1].landing.item, "f0xab")
        XCTAssertEqual(NetworkActivityEntry.merged(page.items, page.inbox).map(\.when), [150, 100, 90])
    }

    func testAnInboxThatCantBeReadLeavesActivityAsItIs() async throws {
        let server = FakeNetwork([.init(body: #"{"items":[],"next":null,"inbox":"nonsense"}"#)])
        let page = try await client(server, heard: Heard()).activityPage(inbox: true)
        XCTAssertEqual(page.inbox, [])
    }
}
