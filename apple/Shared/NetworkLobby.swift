import Foundation
import Observation

/// The Lobby (docs/NETWORK.md, Lobby): one standing chat room per network, text only, each line gone six
/// hours after it's sent (the owner, December 1, 2026; an hour before). Experimental, behind Settings › Labs › Lobby (the owner, November 30, 2026:
/// "lobby is a labs feature for now"). Lines aren't signed, as posts are, so nothing here is checked
/// against a member's key; what's kept is only what an honest network could send.
enum NetworkLobby {
    /// How long a line lasts, as the network keeps it for an app that says `lobby-6h`
    /// (`NetworkClient.featuresHeader`). A network not yet updated sends lines that last an hour.
    static let lineSeconds: Int64 = 6 * 60 * 60
    /// The open room reads this often when it's quiet, and counts you there.
    static let openPoll: Duration = .seconds(4)
    /// And this often while people are talking: for `busySeconds` after a line arrives or is sent here.
    /// Two of a member's phones in a busy room stay within the network's 120 reads a minute.
    static let busyPoll: Duration = .seconds(1)
    static let busySeconds: Int64 = 30
    /// With the live room open (`GET /lobby/live`), a read this often besides, which keeps you counted here
    /// (the network counts a minute) and catches anything a dropped socket missed, and a ping that keeps
    /// the socket up.
    static let liveCheck: Duration = .seconds(20)
    /// A live room that couldn't open, or closed soon after, waits this long to try again, twice as long
    /// each time after, up to `liveRetryMost`. The room reads as it would without one meanwhile.
    static let liveRetry: Duration = .seconds(2)
    static let liveRetryMost: Duration = .seconds(60)
    /// A live room open this long worked, so when it closes, as the network closes each after 15 minutes,
    /// another opens at once.
    static let liveSteady: Duration = .seconds(30)
    /// Home's bar asks this often while Home shows.
    static let barPoll: Duration = .seconds(30)
    /// A line, up to this many characters as a person sees them.
    static let maxCharacters = 280
    /// The most lines kept at once: the network sends at most the newest 200 a read.
    static let mostLines = 200
    /// The most faces kept as here: the network sends at most 50.
    static let mostHere = 50

    /// What an honest network sends: one-line text within the limit, a line's end after it and no more
    /// than six hours on, names short enough to show, and no more than its limits. Anything else is left
    /// out. The end is the network's, so a network still keeping lines an hour shows them for an hour.
    static func kept(_ page: NetworkLobbyPage) -> NetworkLobbyPage {
        let lines = page.lines.suffix(mostLines).filter { line in
            !line.text.isEmpty && line.text.count <= maxCharacters && !line.text.contains(where: \.isNewline)
                && line.ends > line.time && line.ends - line.time <= lineSeconds && line.username.count <= 64
                && NetworkLimits.fits(line.avatar, NetworkLimits.addressBytes)
        }
        let here = page.here.prefix(mostHere).filter { $0.username.count <= 64 && NetworkLimits.fits($0.avatar, NetworkLimits.addressBytes) }
        return NetworkLobbyPage(lines: Array(lines), here: Array(here))
    }

    /// How a line's time shows: "now", "12m", "2h", or once it's within 15 minutes of going, "8m left".
    static func age(_ line: NetworkLobbyLine, now: Int64) -> String {
        let left = line.ends - now
        if left <= 60 { return "going" }
        if left <= 15 * 60 { return "\(left / 60)m left" }
        let age = now - line.time
        return age < 60 ? "now" : age < 60 * 60 ? "\(age / 60)m" : "\(age / (60 * 60))h"
    }

    /// Lines near their end fade: full until 15 minutes are left, then 0.7, then 0.4 in the last five.
    static func opacity(_ line: NetworkLobbyLine, now: Int64) -> Double {
        let left = line.ends - now
        return left <= 5 * 60 ? 0.4 : left <= 15 * 60 ? 0.7 : 1
    }

    /// Lines from one person this close together share a run: one name and face for them all.
    static let runGap: Int64 = 5 * 60

    /// The lines as the room shows them: runs of one person's lines, each within `runGap` of the last.
    static func runs(_ lines: [NetworkLobbyLine]) -> [NetworkLobbyRun] {
        var runs: [[NetworkLobbyLine]] = []
        for line in lines {
            if let last = runs.last?.last, last.fid == line.fid, line.time - last.time <= runGap {
                runs[runs.count - 1].append(line)
            } else {
                runs.append([line])
            }
        }
        return runs.map(NetworkLobbyRun.init)
    }

    /// Who's here, others first and you last, as the faces in the room's title bar and Here now list them.
    static func othersFirst(_ here: [NetworkLobbyPerson], you: UInt64?) -> [NetworkLobbyPerson] {
        here.filter { $0.fid != you } + here.filter { $0.fid == you }
    }

    /// The line under the room's title: "Just you", or how many are here. Nil before anyone's counted.
    static func hereLine(_ here: [NetworkLobbyPerson], you: UInt64?) -> String? {
        if here.isEmpty { return nil }
        return here.count == 1 && here[0].fid == you ? "Just you" : "\(here.count) here"
    }
}

/// One person's lines in a row, none more than `NetworkLobby.runGap` after the one before.
struct NetworkLobbyRun: Identifiable, Equatable {
    let lines: [NetworkLobbyLine]

    var id: Int64 { lines[0].id }
    var first: NetworkLobbyLine { lines[0] }
    var person: NetworkLobbyPerson { NetworkLobbyPerson(fid: first.fid, username: first.username, avatar: first.avatar) }
}

/// One line in the Lobby, as `GET /lobby` sends it.
struct NetworkLobbyLine: Codable, Hashable, Identifiable, Sendable {
    let id: Int64
    let fid: UInt64
    let username: String
    /// A signed link to their picture's thumb size.
    var avatar: String?
    let time: Int64
    let text: String
    let ends: Int64
}

/// Someone with the room open.
struct NetworkLobbyPerson: Codable, Hashable, Identifiable, Sendable {
    let fid: UInt64
    let username: String
    var avatar: String?

    var id: UInt64 { fid }
}

/// `GET /lobby`: the last six hours' lines after the one asked for, oldest first, and who's here.
struct NetworkLobbyPage: Codable, Sendable {
    var lines: [NetworkLobbyLine]
    var here: [NetworkLobbyPerson]
}

/// A line said on this phone that the network hasn't answered for yet. It shows at once, under the rest,
/// marked sending; lines go one at a time, in the order they were said. One that fails stays, marked, to
/// try again or delete.
struct NetworkLobbyOutgoing: Identifiable, Hashable, Sendable {
    enum State: Hashable, Sendable {
        case waiting
        case sending
        /// What the network or the connection said.
        case failed(String)
    }

    let id = UUID()
    let fid: UInt64
    let text: String
    let time: Int64
    var state = State.waiting
}

/// The selected network's Lobby as this app last read it. One for each network shown: `NetworkModel`
/// makes a new one when the network changes, and when Labs' Lobby goes off.
@MainActor @Observable
final class NetworkLobbyRoom {
    private(set) var lines: [NetworkLobbyLine] = []
    private(set) var here: [NetworkLobbyPerson] = []
    /// Read at least once, so an empty room says it's empty rather than loading.
    private(set) var loaded = false
    /// Lines said here that the network hasn't answered for, oldest first.
    private(set) var outgoing: [NetworkLobbyOutgoing] = []
    /// When a line last arrived or was said here, in Unix seconds, so the room reads faster while people talk.
    private(set) var lastActivity: Int64 = 0
    /// Whether lines are going to the network now, so only one run sends them, in order (`NetworkModel`).
    var sending = false

    /// The newest line's id, which the next read asks after.
    var lastID: Int64 { lines.last?.id ?? 0 }
    /// The newest line, for Home's bar.
    var newest: NetworkLobbyLine? { lines.last }
    /// The next line to send, once the one before it has been answered for.
    var nextToSend: NetworkLobbyOutgoing? {
        outgoing.contains { $0.state == .sending } ? nil : outgoing.first { $0.state == .waiting }
    }

    /// How long the open room waits between reads: a second while people are talking, else four.
    func readEvery(now: Int64) -> Duration {
        now - lastActivity < NetworkLobby.busySeconds ? NetworkLobby.busyPoll : NetworkLobby.openPoll
    }

    /// A read's lines join those kept, by id, oldest first; lines past their end go. A line still showing
    /// as sending that the read brings shows once, as the network's; so does one marked failed, whose
    /// answer was lost on the way though the network had it, so trying again doesn't say it twice.
    func take(_ page: NetworkLobbyPage, now: Int64) {
        let kept = NetworkLobby.kept(page)
        var byID = Dictionary(lines.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let arrived = kept.lines.filter { byID[$0.id] == nil }
        for line in kept.lines { byID[line.id] = line }
        let merged = byID.values.filter { $0.ends > now }.sorted { $0.id < $1.id }.suffix(NetworkLobby.mostLines)
        if Array(merged) != lines { lines = Array(merged) }
        if kept.here != here { here = kept.here }
        if !arrived.isEmpty {
            let landed = outgoing.filter { said in said.state != .waiting && arrived.contains { $0.fid == said.fid && $0.text == said.text } }
            if !landed.isEmpty { outgoing.removeAll { said in landed.contains { $0.id == said.id } } }
            if arrived.contains(where: { $0.time > now - NetworkLobby.busySeconds }) { lastActivity = now }
        }
        loaded = true
    }

    /// A line said here: it shows at once, waiting its turn.
    func say(_ text: String, fid: UInt64, now: Int64) {
        outgoing.append(NetworkLobbyOutgoing(fid: fid, text: text, time: now))
        lastActivity = now
    }

    func markSending(_ id: UUID) {
        guard let index = outgoing.firstIndex(where: { $0.id == id }) else { return }
        outgoing[index].state = .sending
    }

    /// The network has the line: it joins the rest, by id, and stops showing as sending.
    func sent(_ id: UUID, as line: NetworkLobbyLine, now: Int64) {
        outgoing.removeAll { $0.id == id }
        take(NetworkLobbyPage(lines: [line], here: here), now: now)
    }

    /// The line didn't go. It stays, marked, unless a read already brought it.
    func failed(_ id: UUID, _ message: String) {
        guard let index = outgoing.firstIndex(where: { $0.id == id }) else { return }
        outgoing[index].state = .failed(message)
    }

    /// A failed line tries again, after any still waiting.
    func retry(_ id: UUID) {
        guard let index = outgoing.firstIndex(where: { $0.id == id }), case .failed = outgoing[index].state else { return }
        var line = outgoing.remove(at: index)
        line.state = .waiting
        outgoing.append(line)
    }

    /// A failed line, let go.
    func discard(_ id: UUID) {
        outgoing.removeAll { $0.id == id && $0.state != .sending }
    }
}
