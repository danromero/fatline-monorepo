import XCTest
@testable import Fatline

/// The Lobby (NetworkLobby): what the app keeps of what a network sends, and how reads merge.
@MainActor
final class NetworkLobbyTests: XCTestCase {
    private func line(_ id: Int64, fid: UInt64 = 7, time: Int64 = 1000, text: String = "hello", ends: Int64? = nil) -> NetworkLobbyLine {
        NetworkLobbyLine(id: id, fid: fid, username: "quinn", avatar: nil, time: time, text: text, ends: ends ?? time + NetworkLobby.lineSeconds)
    }

    func testKeepsOnlyWhatAnHonestNetworkSends() {
        let page = NetworkLobbyPage(lines: [
            line(1),
            line(2, text: ""),
            line(3, text: String(repeating: "x", count: 281)),
            line(4, text: "two\nlines"),
            line(5, ends: 1000 + 2 * NetworkLobby.lineSeconds),
            line(6, ends: 1000 + 60 * 60),
            line(7, ends: 1000),
        ], here: [])
        XCTAssertEqual(NetworkLobby.kept(page).lines.map(\.id), [1, 6], "a network still keeping lines an hour is honest too")
        XCTAssertEqual(NetworkLobby.lineSeconds, 6 * 60 * 60)
    }

    func testReadsMergeByIDOldestFirstAndEndedLinesGo() {
        let room = NetworkLobbyRoom()
        room.take(NetworkLobbyPage(lines: [line(2, time: 1000), line(1, time: 900)], here: []), now: 1000)
        XCTAssertEqual(room.lines.map(\.id), [1, 2])
        XCTAssertEqual(room.lastID, 2)
        room.say("hello", fid: 7, now: 1100)
        room.markSending(room.outgoing[0].id)
        room.sent(room.outgoing[0].id, as: line(3, time: 1100), now: 1100)
        room.take(NetworkLobbyPage(lines: [line(3, time: 1100)], here: []), now: 1100)
        XCTAssertEqual(room.lines.map(\.id), [1, 2, 3], "a line sent here and read again is kept once")
        room.take(NetworkLobbyPage(lines: [], here: []), now: 900 + NetworkLobby.lineSeconds)
        XCTAssertEqual(room.lines.map(\.id), [2, 3], "the first line's time is up")
        XCTAssertTrue(room.loaded)
    }

    func testLinesSaidHereGoOneAtATimeInOrder() {
        let room = NetworkLobbyRoom()
        room.say("one", fid: 9, now: 1000)
        room.say("two", fid: 9, now: 1001)
        let first = room.nextToSend!
        XCTAssertEqual(first.text, "one")
        room.markSending(first.id)
        XCTAssertNil(room.nextToSend, "the second waits for the first")
        room.failed(first.id, "The network couldn’t be reached.")
        XCTAssertEqual(room.nextToSend?.text, "two", "a failed line doesn't hold up the rest")
        room.retry(first.id)
        XCTAssertEqual(room.outgoing.map(\.text), ["two", "one"], "a retry goes after what's waiting")
        room.discard(room.outgoing[1].id)
        XCTAssertEqual(room.outgoing.map(\.text), ["two"])
    }

    func testAReadThatBringsALineStillSendingShowsItOnce() {
        let room = NetworkLobbyRoom()
        room.take(NetworkLobbyPage(lines: [line(1)], here: []), now: 1000)
        room.say("hi all", fid: 9, now: 1010)
        let said = room.outgoing[0]
        room.markSending(said.id)
        room.take(NetworkLobbyPage(lines: [line(2, fid: 9, time: 1010, text: "hi all")], here: []), now: 1011)
        XCTAssertTrue(room.outgoing.isEmpty, "the read brought it, so it shows as the network's")
        room.sent(said.id, as: line(2, fid: 9, time: 1010, text: "hi all"), now: 1011)
        XCTAssertEqual(room.lines.map(\.id), [1, 2])
        room.failed(said.id, "late")
        XCTAssertTrue(room.outgoing.isEmpty, "an answer for a line already shown changes nothing")
    }

    func testALineThatTimedOutButLandedStopsShowingAsFailed() {
        let room = NetworkLobbyRoom()
        room.say("did it go", fid: 9, now: 1000)
        room.say("did it go", fid: 9, now: 1001)
        let first = room.outgoing[0]
        room.markSending(first.id)
        room.failed(first.id, "The network couldn’t be reached.")
        room.take(NetworkLobbyPage(lines: [line(5, fid: 9, time: 1000, text: "did it go")], here: []), now: 1040)
        XCTAssertEqual(room.outgoing.count, 1, "the network had it after all; the same words still waiting to go stay")
        XCTAssertEqual(room.outgoing[0].state, .waiting)
    }

    func testTheRoomReadsFasterWhilePeopleTalk() {
        let room = NetworkLobbyRoom()
        XCTAssertEqual(room.readEvery(now: 5000), NetworkLobby.openPoll, "quiet")
        room.take(NetworkLobbyPage(lines: [line(1, time: 100)], here: []), now: 5000)
        XCTAssertEqual(room.readEvery(now: 5000), NetworkLobby.openPoll, "an old line isn't talk")
        room.take(NetworkLobbyPage(lines: [line(2, time: 4995)], here: []), now: 5000)
        XCTAssertEqual(room.readEvery(now: 5010), NetworkLobby.busyPoll, "a fresh line is")
        XCTAssertEqual(room.readEvery(now: 5000 + NetworkLobby.busySeconds), NetworkLobby.openPoll, "and it quiets down")
        room.say("me too", fid: 9, now: 6000)
        XCTAssertEqual(room.readEvery(now: 6001), NetworkLobby.busyPoll, "saying something is talk too")
    }

    func testOnePersonsLinesCloseTogetherShareARun() {
        let lines = [
            line(1, fid: 7, time: 1000), line(2, fid: 7, time: 1100),
            line(3, fid: 8, time: 1200),
            line(4, fid: 7, time: 1300),
            line(5, fid: 7, time: 1300 + NetworkLobby.runGap + 1),
        ]
        XCTAssertEqual(NetworkLobby.runs(lines).map { $0.lines.map(\.id) }, [[1, 2], [3], [4], [5]],
                       "a run ends when someone else speaks, or after five quiet minutes")
        XCTAssertTrue(NetworkLobby.runs([]).isEmpty)
    }

    func testWhosHereSaysJustYouAloneAndPutsYouLast() {
        let you = NetworkLobbyPerson(fid: 9, username: "frank", avatar: nil)
        let quinn = NetworkLobbyPerson(fid: 7, username: "quinn", avatar: nil)
        XCTAssertNil(NetworkLobby.hereLine([], you: 9))
        XCTAssertEqual(NetworkLobby.hereLine([you], you: 9), "Just you")
        XCTAssertEqual(NetworkLobby.hereLine([you, quinn], you: 9), "2 here")
        XCTAssertEqual(NetworkLobby.othersFirst([you, quinn], you: 9).map(\.fid), [7, 9])
    }

    func testAgeSaysHowLongIsLeftNearTheEnd() {
        let said = line(1, time: 1000)
        XCTAssertEqual(NetworkLobby.age(said, now: 1010), "now")
        XCTAssertEqual(NetworkLobby.age(said, now: 1000 + 12 * 60), "12m")
        XCTAssertEqual(NetworkLobby.age(said, now: 1000 + 2 * 60 * 60 + 59 * 60), "2h")
        XCTAssertEqual(NetworkLobby.age(said, now: said.ends - 8 * 60), "8m left")
        XCTAssertEqual(NetworkLobby.opacity(said, now: said.ends - 8 * 60), 0.7)
        XCTAssertEqual(NetworkLobby.opacity(said, now: said.ends - 60), 0.4)
    }
}
