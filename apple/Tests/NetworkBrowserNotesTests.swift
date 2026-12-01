import CryptoKit
import XCTest
@testable import Fatline

/// The browsers signed in to an account, in Activity (docs/NETWORK.md, Browsers, step 5): what the app
/// asks a network and takes from its answer, where each line sits, how it reads, and signing one out.
final class NetworkBrowserNotesTests: XCTestCase {
    private let chrome = "0x" + String(repeating: "c4", count: 32)
    private let safari = "0x" + String(repeating: "5a", count: 32)

    private func client(_ server: FakeNetwork, token: String? = "token-1") -> NetworkClient {
        let membership = NetworkMembership(host: "pine.example", fid: 3, key: Curve25519.Signing.PrivateKey().rawRepresentation, issued: 0,
                                           approval: "", status: .approved, token: token, expires: .max)
        return NetworkClient(membership: membership, transport: server.transport, retryDelay: .zero, answers: NetworkAnswers())
    }

    private func reply(_ hash: String, time: Int) -> String {
        #"{"kind":"reply","post":{"hash":"\#(hash)","fid":4,"time":\#(time),"text":"hi","mentions":[],"parent":null,"embeds":[],"replies":0,"likes":0,"liked":false,"deleted":false},"parent":null}"#
    }

    private func note(_ key: String, _ label: String? = "Chrome on Mac", added: Int64 = 100, ended: Int64? = nil) -> NetworkBrowserNote {
        NetworkBrowserNote(key: key, label: label, added: added, ended: ended)
    }

    private func page(items: [String] = [], browsers: String?) -> FakeNetwork.Answer {
        .init(body: #"{"items":[\#(items.joined(separator: ","))],"next":null\#(browsers.map { #","browsers":\#($0)"# } ?? "")}"#)
    }

    // MARK: Reading the answer

    func testTheAppAsksAndReadsBrowsersSignedInAndSignedOut() async throws {
        let browsers = #"[{"key":"\#(safari)","label":"Safari on Mac","added":1795620000,"ended":null},"#
            + #"{"key":"\#(chrome)","label":"Chrome on Mac","added":1795610000,"ended":1795630000}]"#
        let server = FakeNetwork([page(items: [reply("0x01", time: 1_795_615_000)], browsers: browsers)])
        let read = try await client(server).activityPage(likes: true, quotes: true, inbox: true, browsers: true)
        XCTAssertEqual(server.sent[0].url?.absoluteString, "https://pine.example/api/v1/activity?likes=1&quotes=1&inbox=1&browsers=1")
        XCTAssertEqual(read.browsers, [note(safari, "Safari on Mac", added: 1_795_620_000),
                                       note(chrome, added: 1_795_610_000, ended: 1_795_630_000)])
        XCTAssertTrue(read.browsers[0].isSignedIn)
        XCTAssertFalse(read.browsers[1].isSignedIn)
        XCTAssertEqual(read.items.map(\.post.hash), ["0x01"])
        XCTAssertEqual(read.inbox, [])
    }

    func testANetworkFromBeforeBrowsersSendsNoneAndActivityIsAsItWas() async throws {
        let server = FakeNetwork([page(items: [reply("0x01", time: 100)], browsers: nil)])
        let read = try await client(server).activityPage(browsers: true)
        XCTAssertEqual(server.sent[0].url?.query(), "browsers=1")
        XCTAssertEqual(read.browsers, [])
        XCTAssertEqual(read.items.map(\.post.hash), ["0x01"])
    }

    func testAnAppThatDoesntAskTakesNone() async throws {
        let server = FakeNetwork([page(browsers: #"[{"key":"\#(chrome)","label":"Chrome on Mac","added":100,"ended":null}]"#)])
        let read = try await client(server).activityPage(likes: true)
        XCTAssertEqual(server.sent[0].url?.query(), "likes=1", "the Mac asks as it did")
        XCTAssertEqual(read.browsers, [])
    }

    func testBrowsersThatCantBeReadLeaveActivityAsItIs() async throws {
        let server = FakeNetwork([page(items: [reply("0x01", time: 100)], browsers: #""nonsense""#),
                                  page(items: [reply("0x01", time: 100)], browsers: #"[{"label":"No key","added":100,"ended":null}]"#)])
        for _ in 0..<2 {
            let read = try await client(server).activityPage(browsers: true)
            XCTAssertEqual(read.browsers, [])
            XCTAssertEqual(read.items.map(\.post.hash), ["0x01"])
        }
    }

    func testALabelOrAnEndThatCantBeReadStillLeavesTheBrowsersLine() async throws {
        let browsers = #"[{"key":"\#(chrome)","label":7,"added":100,"ended":"later"},{"key":"\#(safari)","added":90}]"#
        let read = try await client(FakeNetwork([page(browsers: browsers)])).activityPage(browsers: true)
        XCTAssertEqual(read.browsers, [note(chrome, nil), note(safari, nil, added: 90)])
        XCTAssertEqual(read.browsers.map(\.name), ["A browser", "A browser"])
        XCTAssertTrue(read.browsers[0].isSignedIn, "signed in until the network says otherwise, so it can still be signed out")
    }

    func testAKeyThatIsntAKeyIsDroppedAndTheListStopsAtTen() async throws {
        let keys = (0..<12).map { "0x" + String(format: "%02x", $0) + String(repeating: "00", count: 31) }
        let many = keys.enumerated().map { #"{"key":"\#($1)","label":"Chrome on Mac","added":\#(1000 - $0),"ended":null}"# }
        let odd = [#"{"key":"0x1234","label":"Short","added":3,"ended":null}"#,
                   #"{"key":"\#(chrome)/../../session","label":"Path","added":2,"ended":null}"#,
                   #"{"key":"\#(chrome.uppercased().replacingOccurrences(of: "0X", with: "0x"))","label":"Capitals","added":1,"ended":null}"#]
        let server = FakeNetwork([page(browsers: "[\(odd.joined(separator: ","))]"), page(browsers: "[\(many.joined(separator: ","))]")])
        let first = try await client(server).activityPage(browsers: true)
        XCTAssertEqual(first.browsers.map(\.label), ["Capitals"])
        let second = try await client(server).activityPage(browsers: true)
        XCTAssertEqual(second.browsers.map(\.key), Array(keys.prefix(NetworkLimits.browsers)))
    }

    // MARK: The name

    /// The label is the browser's own word, kept by the network as it came, so Activity shows it only
    /// when it's a name the web app makes, by the approving screen's own rule (`BrowserLink.cleanName`).
    func testTheNameIsTheLabelWhenTheWebAppMakesItAndABrowserOtherwise() {
        XCTAssertEqual(note(chrome, "Chrome on Mac").name, "Chrome on Mac")
        XCTAssertEqual(note(chrome, "  Firefox on Linux \n").name, "Firefox on Linux")
        XCTAssertEqual(note(chrome, "Edge").name, "Edge")
        XCTAssertEqual(note(chrome, "A browser on Chromebook").name, "A browser on Chromebook")
        for other in [nil, "", "   ", "Chrome\non Mac", "Chrome\u{202E}caM no", "Chrome\u{200B} on Mac", String(repeating: "x", count: 64),
                      String(repeating: "x", count: 65), "Fatline", "Fatline · re-verify to keep posting", "Chrome on Mac ✓", "chrome on mac",
                      "**Chrome** [on](https://example.com) Mac", "Firefox Developer Edition on Windows 11, in the upstairs study"] {
            XCTAssertEqual(note(chrome, other).name, BrowserLink.unnamed, "\(other ?? "nil")")
        }
    }

    // MARK: Where a line sits

    func testABrowsersLineSitsAmongActivityByWhenItWasApproved() throws {
        let items = try [reply("0x03", time: 300), reply("0x01", time: 100)].map {
            try JSONDecoder().decode(NetworkActivity.Item.self, from: Data($0.utf8))
        }
        let inbox = [NetworkInboxItem(kind: "error", ref: "12", time: 250, fid: 4, username: "sam", text: "Down.")]
        // Placed by `added`: one signed out later, at 400, stays where it signed in.
        let browsers = [note(safari, "Safari on Mac", added: 350), note(chrome, added: 200, ended: 400), note(keyed(1), added: 50)]
        let merged = NetworkActivityEntry.merged(items, inbox, browsers)
        XCTAssertEqual(merged.map(\.when), [350, 300, 250, 200, 100, 50])
        XCTAssertEqual(merged.map(\.id), ["browser \(safari)", "reply 0x03", "inbox error 12", "browser \(chrome)", "reply 0x01", "browser \(keyed(1))"])
    }

    func testAtTheSameTimeAPostGoesFirstThenAnErrorThenABrowser() throws {
        let item = try JSONDecoder().decode(NetworkActivity.Item.self, from: Data(reply("0x01", time: 100).utf8))
        let inbox = [NetworkInboxItem(kind: "feedback", ref: "0xab", time: 100, fid: 4, username: "sam", text: "Hi @feedback")]
        let merged = NetworkActivityEntry.merged([item], inbox, [note(chrome, added: 100)])
        XCTAssertEqual(merged.map(\.id), ["reply 0x01", "inbox feedback 0xab", "browser \(chrome)"])
    }

    func testBrowsersAloneAndNoneAtAll() throws {
        XCTAssertEqual(NetworkActivityEntry.merged([], [], [note(safari, added: 2), note(chrome, added: 1)]).map(\.when), [2, 1])
        let item = try JSONDecoder().decode(NetworkActivity.Item.self, from: Data(reply("0x01", time: 100).utf8))
        XCTAssertEqual(NetworkActivityEntry.merged([item], []).map(\.id), ["reply 0x01"], "the Mac, which asks for none")
    }

    /// What marks Activity as having news is the newest of these and how many came after the last look
    /// (`NetworkModel.note`), so a browser that signed in since counts as a reply does.
    func testANewBrowserIsNewsAsAReplyIs() throws {
        let item = try JSONDecoder().decode(NetworkActivity.Item.self, from: Data(reply("0x01", time: 100).utf8))
        let seen: Int64 = 100
        let news = NetworkActivityEntry.merged([item], [], [note(safari, added: 180), note(chrome, added: 150, ended: 170), note(keyed(1), added: 90)])
        XCTAssertEqual(news.first?.when, 180)
        XCTAssertEqual(news.filter { $0.when > seen }.count, 2, "signed out since or not; the one from before the last look isn't new")
    }

    private func keyed(_ byte: UInt8) -> String { "0x" + String(repeating: String(format: "%02x", byte), count: 32) }

    // MARK: How a line reads

    func testTheLinesWords() {
        XCTAssertEqual(NetworkBrowserLine.action(note(chrome)), "signed in")
        XCTAssertEqual(NetworkBrowserLine.action(note(chrome, ended: 200)), "signed in, then signed out")
        XCTAssertEqual(NetworkBrowserLine.question(note(chrome)), "Sign out Chrome on Mac?")
        XCTAssertEqual(NetworkBrowserLine.question(note(chrome, "Fatline · tap Sign Out to stay signed in")), "Sign out A browser?")
        XCTAssertEqual(NetworkBrowserLine.action(note(chrome, "Fatline", ended: 200)), "signed in, then signed out")
    }

    // MARK: Signing one out

    func testSigningABrowserOutEndsItsKeyWithThisSession() async throws {
        let server = FakeNetwork([.init(status: 204)])
        try await client(server).endKey(chrome)
        let sent = try XCTUnwrap(server.sent.first)
        XCTAssertEqual(sent.httpMethod, "DELETE")
        XCTAssertEqual(sent.url?.absoluteString, "https://pine.example/api/v1/me/keys/\(chrome)")
        XCTAssertEqual(sent.value(forHTTPHeaderField: "authorization"), "Bearer token-1")
        XCTAssertNil(sent.httpBody)
    }

    func testAKeyThatWasEndedAlreadyIsSignedOutAsAsked() async throws {
        let server = FakeNetwork([.init(status: 404, body: #"{"message":"That isn't one of your keys here.","code":"no-own-key"}"#)])
        try await client(server).endKey(chrome)
        XCTAssertEqual(server.sent.count, 1)
    }

    func testAnyOtherAnswerIsAFailureInTheNetworksWords() async {
        let server = FakeNetwork([
            .init(status: 404, body: #"{"message":"Not found."}"#),
            .init(status: 500, body: #"{"message":"Something went wrong on the server."}"#),
            .init(status: 401, body: #"{"message":"Sign in again."}"#),
            .init(error: URLError(.notConnectedToInternet)),
        ])
        let client = client(server)
        var failures: [NetworkError] = []
        for _ in 0..<4 {
            do { try await client.endKey(chrome) } catch { failures.append(error as? NetworkError ?? .unreachable) }
        }
        XCTAssertEqual(failures, [.server(status: 404, message: "Not found."), .server(status: 500, message: "Something went wrong on the server."),
                                  .notSignedIn, .unreachable])
        XCTAssertEqual(server.sent.count, 4, "a write goes once, since the first may have arrived")
    }

    func testWhatIsntAKeyIsNeverSent() async {
        let server = FakeNetwork([FakeNetwork.Answer]())
        for key in ["", "0x1234", "\(chrome)/../../session", "session"] {
            do {
                try await client(server).endKey(key)
                XCTFail("\(key) went out")
            } catch {}
        }
        do {
            try await client(server, token: nil).endKey(chrome)
            XCTFail("signed out, it went out")
        } catch {
            XCTAssertEqual(error as? NetworkError, .notSignedIn)
        }
        XCTAssertEqual(server.sent.count, 0)
    }
}
