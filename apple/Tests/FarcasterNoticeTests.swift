import XCTest
@testable import Fatline

/// The notice for Farcaster accounts (design/relaunch-plan.md, T): what fatline.tech's file turns on,
/// who it's for, and that it shows once. Each test has its own settings suite.
@MainActor
final class FarcasterNoticeTests: XCTestCase {
    private var suite = ""
    private var defaults = UserDefaults()

    override func setUp() async throws {
        suite = "fatline.tests.farcaster-notice.\(UUID())"
        defaults = UserDefaults(suiteName: suite)!
    }

    override func tearDown() async throws {
        defaults.removePersistentDomain(forName: suite)
    }

    private func file(_ notice: [String: Any]?) -> Data {
        try! JSONSerialization.data(withJSONObject: notice.map { ["farcaster": $0] } ?? [:])
    }

    private var given: [String: Any] {
        ["id": 1, "date": "2027-01-15", "source": "https://github.com/example/tethys",
         "guide": "https://github.com/example/tethys/blob/main/BUILD.md"]
    }

    private func member(_ host: String, own: Bool = false, status: NetworkMembership.Status = .approved) -> NetworkMembership {
        var membership = NetworkMembership(host: host, fid: 3, key: Data(repeating: 1, count: 32), issued: 0, approval: "", status: status)
        if own { membership.ownDeviceKey = Data(repeating: 2, count: 32) }
        return membership
    }

    func testTheFileGivesTheDayAndBothLinks() throws {
        let notice = try XCTUnwrap(FarcasterNotice.read(file(given)))
        XCTAssertEqual(notice.id, 1)
        XCTAssertEqual(notice.date, "2027-01-15")
        XCTAssertEqual(notice.source.absoluteString, "https://github.com/example/tethys")
        XCTAssertEqual(notice.guide.absoluteString, "https://github.com/example/tethys/blob/main/BUILD.md")
    }

    func testNoNoticeInTheFileIsNoNotice() {
        XCTAssertNil(FarcasterNotice.read(file(nil)))
        XCTAssertNil(FarcasterNotice.read(Data("<!doctype html>".utf8)))
        XCTAssertNil(FarcasterNotice.read(Data("{\"farcaster\": null}".utf8)))
    }

    func testANoticeMissingAPartIsNoNotice() {
        for missing in ["id", "source", "guide"] {
            var notice = given
            notice[missing] = nil
            XCTAssertNil(FarcasterNotice.read(file(notice)), missing)
        }
        var notice = given
        notice["id"] = true
        XCTAssertNil(FarcasterNotice.read(file(notice)))
        notice["id"] = 0
        XCTAssertNil(FarcasterNotice.read(file(notice)))
    }

    func testALinkLeadsOnlyToGitHubOrFatline() {
        let fine = ["https://github.com/example/tethys", "https://fatline.tech/tethys.md", "https://docs.fatline.tech/build"]
        for link in fine {
            var notice = given
            notice["guide"] = link
            XCTAssertNotNil(FarcasterNotice.read(file(notice)), link)
        }
        let refused = ["http://github.com/example/tethys", "https://github.com.example.net/tethys", "https://example.net/github.com",
                       "https://notfatline.tech/x", "https://someone@github.com/x", "https://github.com:8443/x", "fatline://join", "", 7] as [Any]
        for link in refused {
            var notice = given
            notice["source"] = link
            XCTAssertNil(FarcasterNotice.read(file(notice)), "\(link)")
        }
    }

    func testADayThatIsNotOneReadsAsNoDay() throws {
        for bad in ["soon", "2027-02-30", "2027-1-5", "01/15/2027", "2027-01-15T00:00:00Z", "", 20270115] as [Any] {
            var notice = given
            notice["date"] = bad
            XCTAssertNil(try XCTUnwrap(FarcasterNotice.read(file(notice))).date, "\(bad)")
        }
        var notice = given
        notice["date"] = nil
        XCTAssertNil(try XCTUnwrap(FarcasterNotice.read(file(notice))).date)
    }

    func testTheLabelNamesTheDayWhereverThePhoneIs() throws {
        let link = try XCTUnwrap(URL(string: "https://github.com"))
        let dated = FarcasterNotice(id: 1, date: "2027-01-15", source: link, guide: link)
        let english = Locale(identifier: "en_US")
        for zone in ["Pacific/Kiritimati", "Pacific/Pago_Pago", "UTC"] {
            XCTAssertEqual(dated.leaving(timeZone: try XCTUnwrap(TimeZone(identifier: zone)), locale: english), "Leaving on January 15", zone)
        }
        XCTAssertEqual(FarcasterNotice(id: 1, date: nil, source: link, guide: link).leaving(locale: english), "Leaving soon")
    }

    func testItIsForAFarcasterAccountInANetwork() {
        XCTAssertFalse(FarcasterNotice.applies(memberships: []))
        // 37 Club's members are Farcaster accounts until it leaves.
        XCTAssertTrue(FarcasterNotice.applies(memberships: [member("37.example")]))
        XCTAssertTrue(FarcasterNotice.applies(memberships: [member("37.example", status: .pending)]))
        // An account the network keeps itself has nothing to do with Farcaster.
        XCTAssertFalse(FarcasterNotice.applies(memberships: [member("pine.example", own: true)]))
        XCTAssertFalse(FarcasterNotice.applies(memberships: [member("37.example", status: .refused)]))
    }

    func testEveryNetworkYouAreInOrWaitingOnStays() {
        let all = [member("37.example"), member("pine.example", own: true), member("oak.example", status: .pending),
                   member("gone.example", status: .refused)]
        XCTAssertEqual(FarcasterNotice.staying(all).map(\.host), ["37.example", "pine.example", "oak.example"])
    }

    func testItIsDueUntilContinueAndNotAgain() throws {
        let store = FarcasterNoticeStore(defaults: defaults)
        XCTAssertNil(store.due)
        store.take(file(given))
        let notice = try XCTUnwrap(store.due)
        // A kill before Continue leaves it due at the next launch, from the kept copy.
        XCTAssertEqual(FarcasterNoticeStore(defaults: defaults).due, notice)
        store.markSeen(notice)
        XCTAssertNil(store.due)
        XCTAssertNil(FarcasterNoticeStore(defaults: defaults).due)
        // The same file again changes nothing.
        store.take(file(given))
        XCTAssertNil(store.due)
    }

    func testALargerNumberAsksAgain() throws {
        let store = FarcasterNoticeStore(defaults: defaults)
        store.take(file(given))
        store.markSeen(try XCTUnwrap(store.due))
        var next = given
        next["id"] = 2
        next["date"] = "2027-02-01"
        store.take(file(next))
        XCTAssertEqual(store.due?.date, "2027-02-01")
        // Going on from an older one doesn't spend the newer.
        store.markSeen(try XCTUnwrap(FarcasterNotice.read(file(given))))
        XCTAssertEqual(store.due?.id, 2)
    }

    func testTakingTheFileAwayTurnsItOff() {
        let store = FarcasterNoticeStore(defaults: defaults)
        store.take(file(given))
        XCTAssertNotNil(store.due)
        store.take(nil)
        XCTAssertNil(store.due)
        XCTAssertNil(FarcasterNoticeStore(defaults: defaults).due)
        // A file with no notice in it does the same.
        store.take(file(given))
        store.take(file(nil))
        XCTAssertNil(FarcasterNoticeStore(defaults: defaults).notice)
    }

    func testSettingsKeepsItForItsReaderAfterContinueWhileItIsOn() throws {
        let store = FarcasterNoticeStore(defaults: defaults)
        store.take(file(given))
        XCTAssertNil(store.standing)
        store.hasFarcaster = true
        store.markSeen(try XCTUnwrap(store.due))
        XCTAssertNil(store.due)
        XCTAssertEqual(store.standing?.id, 1)
        store.take(nil)
        XCTAssertNil(store.standing)
    }

    func testAProfileKeepsItsOwnCopy() {
        let store = FarcasterNoticeStore(defaults: defaults)
        store.take(file(given))
        XCTAssertNil(FarcasterNoticeStore(defaults: defaults, suffix: "-demo").due)
    }
}
