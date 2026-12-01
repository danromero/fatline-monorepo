import XCTest
@testable import Fatline

/// A network that left Farcaster (docs/NETWORK.md, Leaving Farcaster): the app hears it from `GET /` or
/// `GET /network`, keeps it for good on the membership, and says it knows in `Fatline-Features`, so the
/// network doesn't ask it to update. NetworkSignaturesTests covers what the check does with it.
final class NetworkLeftFarcasterTests: XCTestCase {
    private func membership(left: Int64? = nil, own: Bool = false) -> NetworkMembership {
        var membership = NetworkMembership(host: "37.example", fid: 3, key: Data(repeating: 1, count: 32), issued: 0, approval: "",
                                           status: .approved)
        membership.leftFarcaster = left
        if own { membership.ownDeviceKey = Data(repeating: 2, count: 32) }
        return membership
    }

    func testTheNetworkSaysWhenItLeft() throws {
        func flags(_ json: String) throws -> NetworkRootFlags { try JSONDecoder().decode(NetworkRootFlags.self, from: Data(json.utf8)) }
        XCTAssertEqual(try flags(#"{"fatline":"network","version":1,"accounts":true,"leftFarcaster":1796000000}"#).leftFarcaster, 1_796_000_000)
        XCTAssertNil(try flags(#"{"fatline":"network","version":1,"accounts":true}"#).leftFarcaster)
        XCTAssertNil(try flags(#"{"leftFarcaster":"soon"}"#).leftFarcaster, "a value that isn't a time isn't")
        XCTAssertNil(try flags(#"{"leftFarcaster":0}"#).leftFarcaster)
        let info = try JSONDecoder().decode(NetworkInfo.self, from: Data(#"{"name":"37 Club","leftFarcaster":1796000000,"you":{"fid":3,"username":"dwr","displayName":"Dan","bio":"","role":"admin","joined":1,"muted":false}}"#.utf8))
        XCTAssertEqual(info.leftFarcaster, 1_796_000_000)
    }

    func testAMembershipKeepsItWhateverSavesLast() throws {
        let heard = membership(left: 1_796_000_000)
        let stale = membership()
        XCTAssertEqual(stale.keepingLeft(of: heard).leftFarcaster, 1_796_000_000, "a copy made before the app heard doesn't undo it")
        XCTAssertEqual(heard.keepingLeft(of: stale).leftFarcaster, 1_796_000_000)
        XCTAssertNil(stale.keepingLeft(of: nil).leftFarcaster, "joining again starts over")
        // Saved in the Keychain before this build, a membership has no such key, and decodes as not left.
        let old = try JSONEncoder().encode(stale)
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: old) as? [String: Any])
        object["leftFarcaster"] = nil
        let decoded = try JSONDecoder().decode(NetworkMembership.self, from: JSONSerialization.data(withJSONObject: object))
        XCTAssertNil(decoded.leftFarcaster)
        let kept = try JSONDecoder().decode(NetworkMembership.self, from: JSONEncoder().encode(heard))
        XCTAssertEqual(kept.leftFarcaster, 1_796_000_000)
    }

    func testAFarcasterMemberStopsBeingOneWhenTheNetworkLeaves() {
        XCTAssertTrue(membership().onFarcaster)
        XCTAssertFalse(membership(left: 1_796_000_000).onFarcaster)
        XCTAssertFalse(membership(own: true).onFarcaster)
        // So the Farcaster notice is for a network still on Farcaster, not one that left.
        XCTAssertTrue(FarcasterNotice.applies(memberships: [membership()]))
        XCTAssertFalse(FarcasterNotice.applies(memberships: [membership(left: 1_796_000_000)]))
    }

    func testThePromptNamesTheDayTheNetworkPlansToLeave() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try XCTUnwrap(TimeZone(identifier: "America/New_York"))
        let locale = Locale(identifier: "en_US")
        func at(_ year: Int, _ month: Int, _ day: Int, _ hour: Int = 20) -> Date {
            calendar.date(from: DateComponents(year: year, month: month, day: day, hour: hour))!
        }
        func words(_ text: String?, now: Date) -> String? { LeavingDay.words(text, now: now, calendar: calendar, locale: locale) }
        let tonight = at(2026, 11, 29)
        XCTAssertEqual(words("2026-12-06", now: tonight), "December 6")
        XCTAssertEqual(words("2026-12-06", now: at(2026, 12, 6, 23)), "December 6", "the day itself still says it")
        XCTAssertNil(words("2026-12-06", now: at(2026, 12, 7, 0)), "a day that's passed says nothing")
        XCTAssertEqual(words("2027-01-05", now: tonight), "January 5, 2027")
        for bad in [nil, "", "2026-02-30", "2026-12-6", "December 6", "20261206", "2026-12-06T00:00"] {
            XCTAssertNil(words(bad, now: tonight), String(describing: bad))
        }
        // As GET /network sends it.
        let info = try JSONDecoder().decode(NetworkInfo.self, from: Data(#"{"name":"37 Club","leavesFarcaster":"2026-12-06","you":{"fid":3,"username":"dwr","displayName":"Dan","bio":"","role":"admin","joined":1,"muted":false}}"#.utf8))
        XCTAssertEqual(info.leavesFarcaster, "2026-12-06")
    }

    func testTheAppSaysItKnows() throws {
        let header = try XCTUnwrap(NetworkClient.featuresHeader)
        let features = Set(header.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) })
        XCTAssertTrue(features.contains("left-farcaster"))
        XCTAssertTrue(features.contains("feedback-replies"))
    }
}
