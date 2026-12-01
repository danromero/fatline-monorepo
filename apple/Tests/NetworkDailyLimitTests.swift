import CryptoKit
import XCTest
@testable import Fatline

/// A network's daily limit lasts until midnight UTC, so the app says when, and how often it checks
/// while nobody is using it.
final class NetworkDailyLimitTests: XCTestCase {
    private func read(_ status: Int, _ body: String) async -> NetworkError? {
        let membership = NetworkMembership(host: "pine.example", fid: 3, key: Curve25519.Signing.PrivateKey().rawRepresentation, issued: 0,
                                           approval: "", status: .approved, token: "token-1", expires: .max)
        let client = NetworkClient(membership: membership, transport: { request in
            (Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
        }, retryDelay: .zero)
        do {
            _ = try await client.waitingRequests()
            return nil
        } catch {
            return error as? NetworkError
        }
    }

    func testTheDailyLimitIsItsOwnErrorInTheNetworksWords() async {
        let words = "That's a lot of reading for one day. Try again tomorrow."
        let limit = await read(429, #"{"message":"\#(words)","code":"daily-limit"}"#)
        XCTAssertEqual(limit, .dailyLimit(message: words))
        XCTAssertEqual(limit?.localizedDescription, words)
        // Still one the network's admin hears about, as a 429.
        XCTAssertEqual(limit?.answered?.status, 429)
        XCTAssertEqual(limit?.answered?.message, words)
    }

    func testALimitAMinuteIsNot() async {
        let minute = await read(429, #"{"message":"Slow down a little.","code":"rate-limited"}"#)
        XCTAssertEqual(minute, .server(status: 429, message: "Slow down a little."))
        let bare = await read(429, "Too many")
        XCTAssertEqual(bare, .server(status: 429, message: "The network answered 429."))
    }

    func testTheLimitEndsAtTheNextMidnightUTC() {
        // November 28, 2026, 16:53:20 UTC.
        let now = Date(timeIntervalSince1970: 1_795_884_800)
        XCTAssertEqual(NetworkError.dailyLimitEnds(after: now), Date(timeIntervalSince1970: 1_795_910_400))
        // At midnight itself, the day that just began ends at the next one.
        XCTAssertEqual(NetworkError.dailyLimitEnds(after: Date(timeIntervalSince1970: 1_795_910_400)),
                       Date(timeIntervalSince1970: 1_795_996_800))
    }

    // MARK: How often an idle app checks

    func testAnAppInUseChecksEachMinute() {
        let touched = Date(timeIntervalSince1970: 1_000_000)
        XCTAssertTrue(PollPace.isDue(now: touched.addingTimeInterval(60), touched: touched, checked: touched))
        XCTAssertTrue(PollPace.isDue(now: touched.addingTimeInterval(299), touched: touched, checked: touched.addingTimeInterval(240)))
    }

    func testAnAppLeftAloneChecksEveryFiveMinutes() {
        let touched = Date(timeIntervalSince1970: 1_000_000)
        let checked = touched.addingTimeInterval(300)
        XCTAssertFalse(PollPace.isDue(now: touched.addingTimeInterval(360), touched: touched, checked: checked))
        XCTAssertFalse(PollPace.isDue(now: touched.addingTimeInterval(540), touched: touched, checked: checked))
        // The fifth tick comes a hair early or late; it goes either way.
        XCTAssertTrue(PollPace.isDue(now: touched.addingTimeInterval(598), touched: touched, checked: checked))
    }

    func testTheFirstTouchAfterFiveMinutesChecksAtOnce() {
        let touched = Date(timeIntervalSince1970: 1_000_000)
        XCTAssertFalse(PollPace.returns(now: touched.addingTimeInterval(120), touched: touched))
        XCTAssertTrue(PollPace.returns(now: touched.addingTimeInterval(300), touched: touched))
    }
}
