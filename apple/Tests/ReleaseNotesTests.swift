import SwiftUI
import XCTest
@testable import Fatline

/// Each test reads and writes its own settings suite, so nothing touches the app's own.
@MainActor
final class ReleaseNotesTests: XCTestCase {
    private var suite = ""
    private var defaults = UserDefaults()
    private let day: Int64 = 86_400
    private let start: Int64 = 1_800_000_000
    /// Builds 26 to 28, a day apart, then a web update, newest first.
    private var notes: [ReleaseNote] {
        [
            ReleaseNote(id: 4, place: .web, build: nil, posted: start + 3 * day, title: "Settings on the web", line: "Edit your profile."),
            ReleaseNote(id: 3, place: .iphone, build: 28, posted: start + 2 * day, title: "Catch up", line: "Updates show in Activity."),
            ReleaseNote(id: 2, place: .iphone, build: 27, posted: start + day, title: "Who’s here", line: "Members at the top right."),
            ReleaseNote(id: 1, place: .both, build: 26, posted: start, title: "Invites", line: "Invite links."),
        ]
    }

    override func setUp() async throws {
        suite = "fatline.tests.release-notes.\(UUID())"
        defaults = UserDefaults(suiteName: suite)!
    }

    override func tearDown() async throws {
        defaults.removePersistentDomain(forName: suite)
    }

    private func store(_ seed: [ReleaseNote]? = nil, running: Int = 28) -> ReleaseNoteStore {
        ReleaseNoteStore(defaults: defaults, seed: seed ?? notes, running: running)
    }

    private func at(_ seconds: Int64) -> Date { Date(timeIntervalSince1970: TimeInterval(seconds)) }

    private func feed(_ updates: [[String: Any]]) -> Data {
        try! JSONSerialization.data(withJSONObject: ["updates": updates])
    }

    func testFindsTheUsernamesToShowInBoldAsTheConsoleAndWebDo() {
        let names = { (text: String) in ReleaseNote.names(in: text).map { String(text[$0]) } }
        XCTAssertEqual(names("ty @zinger @nonlinear for reporting"), ["@zinger", "@nonlinear"])
        XCTAssertEqual(names("Thanks, @phil."), ["@phil"])
        XCTAssertEqual(names("Mail contact@fatline.tech, or @@x"), [])
        XCTAssertEqual(names("Reply fix, tks @libovness.eth"), ["@libovness.eth"])
    }

    func testAFreshInstallStartsWithEveryUpdateReadAndTheRowUnderEarlier() {
        let store = store()
        store.start(freshInstall: true, now: at(start + 4 * day))
        XCTAssertEqual(store.update(readBefore: store.read),
                       ReleaseUpdate(note: notes[0], unread: 0, when: start + 3 * day))
    }

    func testAnIPhoneFromBeforeTheListKeepsWhatItReadByBuild() {
        // Build 26's note was read; this build is 28.
        defaults.set(26, forKey: "releaseNotesRead")
        let store = store()
        store.start(freshInstall: false, now: at(start + 4 * day))
        let update = store.update(readBefore: store.read)
        XCTAssertEqual(update?.note.build, 28)
        XCTAssertEqual(update?.unread, 2)
    }

    func testAnIPhoneFromBeforeNotesIsLeftOnlyTheNewestBuilds() {
        let store = store()
        store.start(freshInstall: false, now: at(start + 4 * day))
        XCTAssertEqual(store.notes.filter { store.isNew($0, readBefore: store.read) }.map(\.id), [3])
    }

    func testAnUpdateForALaterBuildWaitsForThatBuildAndThenIsNew() {
        // On build 27, everything read, the web's update included, which was posted after build 28's.
        let before = store(running: 27)
        before.start(freshInstall: true, now: at(start + 4 * day))
        XCTAssertEqual(before.notes.map(\.id), [4, 2, 1])
        before.markRead()
        // Build 28 arrives days later: its update shows, unread, though it was posted before the line.
        let after = store(running: 28)
        after.start(freshInstall: false, now: at(start + 9 * day))
        XCTAssertEqual(after.notes.map(\.id), [4, 3, 2, 1])
        XCTAssertEqual(after.update(readBefore: after.read),
                       ReleaseUpdate(note: notes[1], unread: 1, when: start + 2 * day))
    }

    func testAnUpdatePostedLaterArrivesUnreadAndReadingItStays() {
        let store = store()
        store.start(freshInstall: true, now: at(start + 4 * day))
        let posted = start + 5 * day
        let whole: [String: Any] = ["id": 9, "platforms": ["iphone", "web"], "build": NSNull(), "headline": "Whole pictures",
                                    "line": "Uncropped.", "posted": posted]
        let settings: [String: Any] = ["id": 4, "platforms": ["web"], "build": NSNull(), "headline": "Settings on the web",
                                       "line": "Edit your profile.", "posted": start + 3 * day]
        XCTAssertTrue(store.take(feed([whole, settings])))
        let visit = store.read
        XCTAssertEqual(store.update(readBefore: visit)?.unread, 1)
        XCTAssertEqual(store.update(readBefore: visit)?.note.title, "Whole pictures")
        store.markRead()
        // The visit still shows it as New; the next one doesn't, on this launch or the next.
        XCTAssertEqual(store.notes.filter { store.isNew($0, readBefore: visit) }.map(\.id), [9])
        XCTAssertEqual(store.update(readBefore: store.read)?.unread, 0)
        let relaunched = self.store()
        XCTAssertEqual(relaunched.notes.map(\.id), [9, 4])
        XCTAssertEqual(relaunched.update(readBefore: relaunched.read)?.isNew, false)
    }

    func testTheRowStandsForEveryUnreadUpdateWithTheNewestsHeadline() {
        defaults.set(25, forKey: "releaseNotesRead")
        let store = store()
        store.start(freshInstall: false, now: at(start + 4 * day))
        let update = store.update(readBefore: store.read)
        XCTAssertEqual(update?.unread, 3)
        XCTAssertEqual(update.map { String($0.row.characters) }, "What’s new: Catch up")
    }

    func testActivitysRowIsWhatsNewAndTheHeadlineInSemiboldNeverTheLine() {
        let font = AttributeScopes.SwiftUIAttributes.FontAttribute.self
        let long = ReleaseNote(id: 9, place: .both, build: 43, posted: start, title: "Lobby and @zinger's ideas",
                               line: "Ephemeral group chat, gone in an hour. Turn it on in Settings, Labs. Thanks, @zinger.")
        for note in [notes[1], long] {
            let row = ReleaseUpdate(note: note, unread: 1, when: note.posted).row
            XCTAssertEqual(String(row.characters), "What’s new: " + note.title)
            let bold = row.runs.filter { $0[font] == FatlineStyle.bodyStrong }.map { String(row[$0.range].characters) }
            XCTAssertEqual(bold, [note.title])
        }
    }

    func testAListThatIsNotOneChangesNothing() {
        let store = store()
        XCTAssertFalse(store.take(Data("<html>".utf8)))
        XCTAssertFalse(store.take(Data(#"{"updates":"none"}"#.utf8)))
        XCTAssertEqual(store.notes, notes)
    }

    func testTheFeedKeepsOnlyWhatTheAppDraws() {
        let list = """
        {"updates":[
          {"id":2,"platforms":["web","mac"],"build":0,"headline":" Two\\nlines ","line":7,"posted":20},
          {"id":3,"platforms":["iphone"],"build":36,"headline":"Newest","line":"Line.","posted":30,"extra":true},
          {"id":true,"platforms":["web"],"headline":"A true id","posted":40},
          {"id":5,"platforms":[],"headline":"Nowhere","posted":50},
          {"id":6,"platforms":["web"],"headline":"","posted":60},
          {"id":7,"platforms":["web"],"headline":"No time"},
          "not an update"
        ]}
        """
        let newest = ReleaseNote(id: 3, place: .iphone, build: 36, posted: 30, title: "Newest", line: "Line.")
        let older = ReleaseNote(id: 2, place: .web, build: nil, posted: 20, title: "Two lines", line: "")
        XCTAssertEqual(ReleaseNote.feed(Data(list.utf8)), [newest, older])
    }

    func testWhatsNewsSmallLineIsTheBuildAndDayWithNoPlatform() {
        let day = { (note: ReleaseNote) in Date(timeIntervalSince1970: TimeInterval(note.posted)).formatted(.dateTime.month(.abbreviated).day()) }
        // Build 28's, for iPhone alone, and the web's, with no build.
        XCTAssertEqual(notes[1].meta, "Build 28 · \(day(notes[1]))")
        XCTAssertEqual(notes[0].meta, day(notes[0]))
    }

    func testTheShippedUpdatesAreNewestFirstAndFitTheConsolesLimit() {
        let seed = ReleaseNotes.seed
        XCTAssertEqual(seed.map(\.posted), seed.map(\.posted).sorted(by: >))
        XCTAssertEqual(Set(seed.map(\.id)).count, seed.count)
        for note in seed {
            XCTAssertLessThanOrEqual(note.title.count + note.line.count, 100, "Update \(note.id) is long")
        }
    }
}
