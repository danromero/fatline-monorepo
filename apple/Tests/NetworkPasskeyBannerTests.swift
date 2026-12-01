import XCTest
@testable import Fatline

/// The passkey banner on Home (`PasskeyBanner`): who sees it, what it asks from the member's passkeys, what
/// it says at each step, and what a tap does.
final class NetworkPasskeyBannerTests: XCTestCase {
    private func passkey(used: Int64?) -> NetworkPasskey {
        NetworkPasskey(id: UUID().uuidString, label: "iPhone", added: 1_796_000_000, used: used, synced: true)
    }

    func testItShowsOnlyForAFarcasterMemberOnANetworkLeavingOnADayItsOwnSheetServes() {
        XCTAssertTrue(PasskeyBanner.applies(onFarcaster: true, leavingDay: "December 6", host: "37.fatline.tech"))
        XCTAssertFalse(PasskeyBanner.applies(onFarcaster: false, leavingDay: "December 6", host: "37.fatline.tech"),
                       "an account the network keeps, or a network that already left")
        XCTAssertFalse(PasskeyBanner.applies(onFarcaster: true, leavingDay: nil, host: "37.fatline.tech"),
                       "no day set, or the day has passed")
        XCTAssertFalse(PasskeyBanner.applies(onFarcaster: true, leavingDay: "December 6", host: "club.example.com"),
                       "the app's own sheet serves only fatline.tech's networks")
    }

    func testItAsksToSaveThenToCheckThenNothing() {
        XCTAssertEqual(PasskeyBanner.step(for: []), .save)
        XCTAssertEqual(PasskeyBanner.step(for: [passkey(used: nil)]), .check, "saved but never checked")
        XCTAssertEqual(PasskeyBanner.step(for: [passkey(used: nil), passkey(used: nil)]), .check)
        XCTAssertNil(PasskeyBanner.step(for: [passkey(used: nil), passkey(used: 1_796_000_100)]), "one has answered the network")
    }

    func testItsWordsAtEachStep() {
        let words = { (step: PasskeyBanner.Step) in PasskeyBanner.words(step, day: "December 6", shortDay: "Dec 6") }
        XCTAssertEqual(words(.save), PasskeyBanner.Words(title: "Save a passkey", line: "Required for log ins starting Dec 6", button: "Save"))
        XCTAssertEqual(words(.saving).button, "Save")
        XCTAssertTrue(words(.saving).working)
        XCTAssertNil(words(.checking).button)
        XCTAssertEqual(words(.done), PasskeyBanner.Words(title: "Passkey saved and checked",
                                                         line: "You’ll sign in with Face ID from December 6", done: true))
        XCTAssertEqual(words(.check), PasskeyBanner.Words(title: "Check your passkey", line: "So it works on December 6", button: "Check"))
        XCTAssertEqual(words(.notSaved("Face ID was cancelled")),
                       PasskeyBanner.Words(title: "Not saved yet", line: "Face ID was cancelled", button: "Try Again"))
        XCTAssertEqual(words(.notChecked("No.")).button, "Check")
        XCTAssertEqual(PasskeyBanner.words(.save, day: nil, shortDay: nil).line, "Required for log ins after the move")
    }

    func testATapSavesOrChecksAndDoesNothingMidSheet() {
        XCTAssertEqual(PasskeyBanner.tap(.save), .save)
        XCTAssertEqual(PasskeyBanner.tap(.notSaved("x")), .save)
        XCTAssertEqual(PasskeyBanner.tap(.check), .check)
        XCTAssertEqual(PasskeyBanner.tap(.notChecked("x")), .check)
        for step: PasskeyBanner.Step in [.saving, .checking, .done] {
            XCTAssertEqual(PasskeyBanner.tap(step), .nothing)
            XCTAssertTrue(PasskeyBanner.isBusy(step), "a fresh read of the list leaves it alone")
        }
        XCTAssertFalse(PasskeyBanner.isBusy(.save))
        XCTAssertFalse(PasskeyBanner.isBusy(nil))
    }

    func testTheShortDay() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try XCTUnwrap(TimeZone(identifier: "America/New_York"))
        let now = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 11, day: 29)))
        let locale = Locale(identifier: "en_US")
        XCTAssertEqual(LeavingDay.words("2026-12-06", abbreviated: true, now: now, calendar: calendar, locale: locale), "Dec 6")
        XCTAssertEqual(LeavingDay.words("2026-12-06", now: now, calendar: calendar, locale: locale), "December 6")
    }
}
