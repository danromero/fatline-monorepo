import CryptoKit
import XCTest
@testable import Fatline

/// A way into a network that keeps accounts survives a lost answer, a failed join, a killed app and too
/// many requests: each resumes from the entry kept in the Keychain, with the same key and name, and spends
/// nothing twice (design/relaunch-plan.md, A3).
final class NetworkEntryFlowTests: XCTestCase {
    /// Answers by path, so a test says what each route does on each call, and keeps what was sent.
    private final class Routes: @unchecked Sendable {
        typealias Answer = (status: Int, body: String)
        private let lock = NSLock()
        private var plans: [String: [Result<Answer, URLError>]]
        private(set) var sent: [URLRequest] = []

        init(_ plans: [String: [Result<Answer, URLError>]]) { self.plans = plans }

        func count(_ path: String) -> Int { lock.withLock { sent.filter { $0.url?.path() == "/api/v1/\(path)" }.count } }

        func bodies(_ path: String) -> [[String: Any]] {
            lock.withLock { sent.filter { $0.url?.path() == "/api/v1/\(path)" } }
                .compactMap { $0.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } }
        }

        var transport: NetworkClient.Transport {
            { [self] request in
                let path = String(request.url!.path().dropFirst("/api/v1/".count))
                let next: Result<Answer, URLError> = lock.withLock {
                    sent.append(request)
                    guard var list = plans[path], !list.isEmpty else { return .success((500, "{}")) }
                    let first = list.removeFirst()
                    // The last plan for a route keeps answering.
                    plans[path] = list.isEmpty ? [first] : list
                    return first
                }
                let answer = try next.get()
                return (Data(answer.body.utf8), HTTPURLResponse(url: request.url!, statusCode: answer.status, httpVersion: nil, headerFields: nil)!)
            }
        }
    }

    private static let host = "demo.example"
    private static let account: Result<Routes.Answer, URLError> = .success((201, #"{"fid":1000000000007,"username":"ada","role":"member"}"#))
    private static let approved: Result<Routes.Answer, URLError> = .success((200, #"{"status":"approved"}"#))
    private static let session: Result<Routes.Answer, URLError> = .success((200, #"{"token":"t1","expires":4102444800}"#))
    private static let lost: Result<Routes.Answer, URLError> = .failure(URLError(.timedOut))

    private func flow(_ store: NetworkPendingStore, _ routes: Routes) -> NetworkEntryFlow {
        var flow = NetworkEntryFlow(store: store, transport: routes.transport)
        #if DEBUG
        flow.stopBeforeJoin = false
        #endif
        return flow
    }

    func testALostAccountsAnswerResendsTheSameKeyAndName() async throws {
        let store = NetworkPendingStore.inMemory()
        let routes = Routes(["accounts": [Self.lost, Self.account], "join": [Self.approved], "session": [Self.session]])
        do {
            _ = try await flow(store, routes).openAccount(host: Self.host, invite: "CODE42", username: "Ada")
            XCTFail("no answer can't finish")
        } catch NetworkEntryError.unfinished(_, let rateLimited) {
            XCTAssertFalse(rateLimited)
        }
        let kept = try XCTUnwrap(store.entry(for: Self.host), "kept before the request went out")
        XCTAssertNil(kept.fid)
        XCTAssertEqual(kept.username, "ada")

        // Try Again, even with another name typed since: the same request goes again.
        let joined = try await flow(store, routes).openAccount(host: Self.host, invite: "CODE42", username: "someone-else")
        let sent = routes.bodies("accounts")
        XCTAssertEqual(sent.count, 2)
        XCTAssertEqual(sent[0]["deviceKey"] as? String, sent[1]["deviceKey"] as? String)
        XCTAssertEqual(sent.map { $0["username"] as? String }, ["ada", "ada"])
        XCTAssertEqual(joined.account.fid, 1_000_000_000_007)
        XCTAssertEqual(joined.membership.status, .approved)
        XCTAssertEqual(joined.membership.ownDeviceKey, kept.deviceKey)
        XCTAssertEqual(joined.membership.token, "t1")
        XCTAssertNotNil(store.entry(for: Self.host), "kept until the membership is saved")
        flow(store, routes).finished(Self.host)
        XCTAssertNil(store.entry(for: Self.host))
    }

    func testAnAppKilledBetweenTheAccountAndTheMembershipFinishesOnRelaunch() async throws {
        let store = NetworkPendingStore.inMemory()
        // The account opens, then the join never comes back: as good as the app stopping there.
        let first = Routes(["accounts": [Self.account], "join": [Self.lost]])
        do {
            _ = try await flow(store, first).openAccount(host: Self.host, invite: "CODE42", username: "ada")
            XCTFail("the join didn't finish")
        } catch NetworkEntryError.unfinished {}
        let kept = try XCTUnwrap(store.entry(for: Self.host))
        XCTAssertEqual(kept.fid, 1_000_000_000_007, "who the device is, kept the moment the network said")

        // Relaunch: a new flow over the same Keychain resumes with the join, and opens nothing new.
        let second = Routes(["join": [Self.approved], "session": [Self.session]])
        let joined = try await flow(store, second).resume(host: Self.host)
        XCTAssertEqual(second.count("accounts"), 0)
        XCTAssertEqual(second.count("join"), 1)
        XCTAssertEqual(joined.membership.ownDeviceKey, kept.deviceKey)
        XCTAssertNil(second.bodies("join").first?["deviceApproval"])
        XCTAssertEqual(second.bodies("join").first?["fid"] as? UInt64, 1_000_000_000_007)
    }

    func testAPasskeySignInWhoseJoinFailsRetriesWithoutAnotherFaceID() async throws {
        let store = NetworkPendingStore.inMemory()
        let routes = Routes([
            "passkeys/signin/options": [.success((200, #"{"challenge":"q8H2kXv0dYbGmCw3sLr9Tg","rpId":"demo.example","userVerification":"required","timeout":1}"#))],
            "passkeys/signin": [.success((200, #"{"fid":1000000000007,"username":"ada","role":"member"}"#))],
            "join": [.success((503, #"{"message":"Try again in a minute."}"#)), Self.approved],
            "session": [Self.session],
        ])
        let sheets = Counter()
        let assert: @Sendable (PasskeyUseOptions) async throws -> PasskeyAssertion = { _ in
            sheets.add()
            return PasskeyAssertion(id: Data([1]), clientDataJSON: Data("{}".utf8), authenticatorData: Data([1]), signature: Data([1]))
        }
        do {
            _ = try await flow(store, routes).signInWithPasskey(host: Self.host, assert: assert)
            XCTFail("the join failed")
        } catch NetworkEntryError.unfinished {}
        XCTAssertEqual(store.entry(for: Self.host)?.kind, .passkey)
        // Signing in again, or resuming, joins with the kept key: no sheet, no second device.
        let joined = try await flow(store, routes).signInWithPasskey(host: Self.host, assert: assert)
        XCTAssertEqual(sheets.value, 1)
        XCTAssertEqual(routes.count("passkeys/signin"), 1)
        let keys = routes.bodies("join").map { $0["deviceKey"] as? String }
        XCTAssertEqual(keys.count, 2)
        XCTAssertEqual(keys[0], keys[1])
        XCTAssertEqual(joined.account.username, "ada")
    }

    func testTooManyRequestsSaysSoAndKeepsTheEntry() async throws {
        let store = NetworkPendingStore.inMemory()
        let routes = Routes(["accounts": [.success((429, #"{"message":"Too many requests.","code":"too-many"}"#))]])
        do {
            _ = try await flow(store, routes).openAccount(host: Self.host, invite: "CODE42", username: "ada")
            XCTFail("a 429 doesn't finish")
        } catch NetworkEntryError.unfinished(let words, let rateLimited) {
            XCTAssertTrue(rateLimited)
            XCTAssertEqual(words, NetworkEntryError.rateLimitedWords)
        }
        XCTAssertNotNil(store.entry(for: Self.host))
        // And on the join.
        let joinLimited = Routes(["accounts": [Self.account], "join": [.success((429, #"{"message":"Too many.","code":"too-many"}"#))]])
        do {
            _ = try await flow(store, joinLimited).resume(host: Self.host)
            XCTFail("a 429 doesn't finish")
        } catch NetworkEntryError.unfinished(_, let rateLimited) {
            XCTAssertTrue(rateLimited)
        }
        XCTAssertEqual(store.entry(for: Self.host)?.fid, 1_000_000_000_007)
    }

    func testOnlyARefusalThatOpensNothingClearsTheEntry() async throws {
        for (status, code) in [(409, "username-taken"), (400, "username-reserved"), (404, "invite-used"), (404, "invite-expired"), (409, "device-known")] {
            let store = NetworkPendingStore.inMemory()
            let routes = Routes(["accounts": [.success((status, #"{"message":"No.","code":"\#(code)"}"#))]])
            do {
                _ = try await flow(store, routes).openAccount(host: Self.host, invite: "CODE42", username: "ada")
                XCTFail(code)
            } catch NetworkEntryError.refused {}
            XCTAssertNil(store.entry(for: Self.host), code)
        }
        // A server error is not knowing: kept.
        let store = NetworkPendingStore.inMemory()
        let routes = Routes(["accounts": [.success((502, "Bad gateway"))]])
        do {
            _ = try await flow(store, routes).openAccount(host: Self.host, invite: "CODE42", username: "ada")
            XCTFail("a 502 doesn't finish")
        } catch NetworkEntryError.unfinished {}
        XCTAssertNotNil(store.entry(for: Self.host))
    }

    // MARK: Only the network's own answers end an entry (round 7, item 2)

    func testOnlyTheNetworksOwnWordAtTheJoinClearsTheEntry() async throws {
        let gone = #"{"message":"This device isn't signed in to that account any more.","code":"signed-out"}"#
        let unknown = #"{"message":"This network doesn't know that device.","code":"signed-out"}"#
        let refused = #"{"message":"Not a member.","code":"refused","status":"refused"}"#
        for answer in [(401, gone), (401, unknown), (403, refused)] {
            let store = NetworkPendingStore.inMemory()
            let routes = Routes(["accounts": [Self.account], "join": [.success(answer)]])
            do {
                _ = try await flow(store, routes).openAccount(host: Self.host, invite: "CODE42", username: "ada")
                XCTFail("turned down")
            } catch NetworkEntryError.refused {}
            XCTAssertNil(store.entry(for: Self.host), answer.1)
        }
    }

    func testAClockThatsOffOrAPageInFrontOfTheNetworkKeepsTheKey() async throws {
        let clock = #"{"message":"Your device's clock is off. Check the time and try again.","code":"signed-out"}"#
        // A 401 at /session with the network's clock words, a 401 with no code at all, and a 403 with none.
        for answer in [(401, clock), (401, "<html>Sign in to the Wi-Fi</html>"), (403, "Forbidden")] {
            let store = NetworkPendingStore.inMemory()
            let routes = Routes(["accounts": [Self.account], "join": [Self.approved], "session": [.success(answer)]])
            do {
                _ = try await flow(store, routes).openAccount(host: Self.host, invite: "CODE42", username: "ada")
                XCTFail("not finished")
            } catch NetworkEntryError.unfinished(let words, _) {
                if answer.1 == clock { XCTAssertEqual(words, "Your device's clock is off. Check the time and try again.") }
            }
            XCTAssertEqual(store.entry(for: Self.host)?.fid, 1_000_000_000_007, "the open account's key is kept: \(answer.1)")
        }
    }

    func testAnUnknownNetworkKeyAtTheSessionJoinsAgainWithANewOneOnce() async throws {
        let store = NetworkPendingStore.inMemory()
        let lost = #"{"message":"This network doesn't know that key. Join again.","code":"signed-out"}"#
        let routes = Routes(["accounts": [Self.account], "join": [Self.approved], "session": [.success((401, lost)), Self.session]])
        let joined = try await flow(store, routes).openAccount(host: Self.host, invite: "CODE42", username: "ada")
        XCTAssertEqual(joined.membership.token, "t1")
        let keys = routes.bodies("join").map { $0["networkKey"] as? String }
        XCTAssertEqual(keys.count, 2)
        XCTAssertNotEqual(keys[0], keys[1], "a new network key the second time")
    }

    // MARK: A membership signed out everywhere, then a link or a passkey (round 7, item 1)

    func testARefusedMembershipIsReplacedByTheKeyALinkLetIn() async throws {
        var old = NetworkMembership(host: Self.host, fid: 1_000_000_000_007, key: Data(repeating: 1, count: 32), issued: 0, approval: "",
                                    status: .refused, name: "Stories")
        old.ownDeviceKey = Data(repeating: 9, count: 32)
        old.wasApproved = true
        let store = NetworkPendingStore.inMemory()
        let routes = Routes(["welcome-back": [.success((200, #"{"fid":1000000000007,"username":"ada","role":"member"}"#))],
                             "join": [Self.approved], "session": [Self.session]])
        let joined = try await flow(store, routes).openWelcomeBack(host: Self.host, code: "LINK42")
        let saved = try NetworkModel.adding(joined.membership, to: [old])
        XCTAssertEqual(saved.count, 1)
        XCTAssertEqual(saved[0].ownDeviceKey, joined.membership.ownDeviceKey)
        XCTAssertNotEqual(saved[0].ownDeviceKey, old.ownDeviceKey, "the new key is kept, in place of the dead one")
        XCTAssertEqual(saved[0].status, .approved)
    }

    func testAKeychainThatWontKeepTheKeyStopsWithItHeld() async throws {
        let store = NetworkPendingStore.inMemory(failingWrites: true)
        let routes = Routes([
            "passkeys/signin/options": [.success((200, #"{"challenge":"q8H2kXv0dYbGmCw3sLr9Tg","rpId":"demo.example","userVerification":"required","timeout":1}"#))],
            "passkeys/signin": [.success((200, #"{"fid":1000000000007,"username":"ada","role":"member"}"#))],
            "join": [Self.approved], "session": [Self.session],
        ])
        let assert: @Sendable (PasskeyUseOptions) async throws -> PasskeyAssertion = { _ in
            PasskeyAssertion(id: Data([1]), clientDataJSON: Data("{}".utf8), authenticatorData: Data([1]), signature: Data([1]))
        }
        do {
            _ = try await flow(store, routes).signInWithPasskey(host: Self.host, assert: assert)
            XCTFail("the key wasn't kept")
        } catch NetworkEntryError.notKept {}
        XCTAssertEqual(routes.count("join"), 0, "nothing goes on with nothing kept")
        // Held in memory for this launch, so Try Again joins with it.
        let joined = try await flow(store, routes).resume(host: Self.host)
        XCTAssertEqual(joined.account.username, "ada")
    }

    // MARK: One way in at a time (round 7, item 4)

    func testAKeptAccountIsNeverReplacedByAnotherWayIn() async throws {
        let store = NetworkPendingStore.inMemory()
        let first = Routes(["accounts": [Self.lost]])
        do {
            _ = try await flow(store, first).openAccount(host: Self.host, invite: "CODE42", username: "ada")
        } catch NetworkEntryError.unfinished {}
        let kept = try XCTUnwrap(store.entry(for: Self.host))
        let routes = Routes([:])
        let sheets = Counter()
        do {
            _ = try await flow(store, routes).signInWithPasskey(host: Self.host) { _ in
                sheets.add()
                throw URLError(.cancelled)
            }
            XCTFail("a kept account finishes first")
        } catch NetworkEntryError.kept(let host) {
            XCTAssertEqual(host, Self.host)
        }
        do {
            _ = try await flow(store, routes).openWelcomeBack(host: Self.host, code: "LINK42")
            XCTFail("a kept account finishes first")
        } catch NetworkEntryError.kept {}
        XCTAssertEqual(sheets.value, 0)
        XCTAssertEqual(routes.sent.count, 0)
        XCTAssertEqual(store.entry(for: Self.host), kept)
    }

    // MARK: On launch (round 7, item 5)

    func testWhatAKeptEntryDoesWhenTheAppOpens() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        func entry(_ kind: NetworkPendingEntry.Kind, minutesAgo: Double?) -> NetworkPendingEntry {
            NetworkPendingEntry(host: Self.host, kind: kind, deviceKey: Data(repeating: 1, count: 32), username: "ada",
                                fid: kind == .account ? nil : 1, started: minutesAgo.map { now.addingTimeInterval(-$0 * 60) })
        }
        XCTAssertEqual(entry(.account, minutesAgo: 5).onLaunch(now: now), .run)
        XCTAssertEqual(entry(.account, minutesAgo: 16).onLaunch(now: now), .ask)
        XCTAssertEqual(entry(.account, minutesAgo: 60 * 48).onLaunch(now: now), .ask, "an account's key may be its only way in")
        XCTAssertEqual(entry(.account, minutesAgo: nil).onLaunch(now: now), .ask, "from a build before `started`")
        XCTAssertEqual(entry(.passkey, minutesAgo: 1).onLaunch(now: now), .ask)
        XCTAssertEqual(entry(.welcomeBack, minutesAgo: 60 * 23).onLaunch(now: now), .ask)
        XCTAssertEqual(entry(.welcomeBack, minutesAgo: 60 * 24 * 30).onLaunch(now: now), .ask, "its key is all the spent link bought")
        XCTAssertEqual(entry(.passkey, minutesAgo: 60 * 25).onLaunch(now: now), .drop)
        XCTAssertEqual(entry(.account, minutesAgo: 1).finishQuestion, "Finish opening @ada?")
        XCTAssertEqual(entry(.passkey, minutesAgo: 1).finishQuestion, "Finish signing in as @ada?")
        var asked = entry(.account, minutesAgo: 1)
        XCTAssertFalse(asked.mayHaveAccount)
        asked.asked = true
        XCTAssertTrue(asked.mayHaveAccount, "Start Over asks first")
        XCTAssertFalse(entry(.passkey, minutesAgo: 1).mayHaveAccount)
        XCTAssertNil(entry(.passkey, minutesAgo: 1).startOverQuestion, "another Face ID replaces it")
        XCTAssertNil(entry(.account, minutesAgo: 1).startOverQuestion, "nothing has been sent yet")
        XCTAssertEqual(asked.startOverQuestion, NetworkPendingEntry.startOverWarning)
        XCTAssertEqual(entry(.welcomeBack, minutesAgo: 1).startOverQuestion, NetworkPendingEntry.linkSpentWarning)
    }

    /// What sign-in and join throw is filtered for the admin's error inbox as a read's errors are.
    func testARefusalIsReportedOnlyWhenAReadsErrorWouldBe() {
        func refusal(_ status: Int, _ code: String? = nil) -> NetworkRefusal { NetworkRefusal(status: status, code: code, message: "words") }
        XCTAssertFalse(refusal(401, "signed-out").isReportable, "a session that ended, or a clock that's off")
        XCTAssertFalse(refusal(426).isReportable, "update Fatline")
        XCTAssertFalse(refusal(403, "refused").isReportable)
        XCTAssertTrue(refusal(500).isReportable)
        XCTAssertTrue(refusal(429).isReportable)
        XCTAssertTrue(refusal(429, "daily-limit").isDailyLimit)
        XCTAssertFalse(refusal(429).isDailyLimit)
    }

    // MARK: Mending a lost network key (round 7, item 3)

    func testAnUnknownNetworkKeyIsMendedOnceForEveryReadThatFailed() async throws {
        let device = Curve25519.Signing.PrivateKey()
        let oldKey = Curve25519.Signing.PrivateKey()
        var membership = NetworkMembership(host: Self.host, fid: 1_000_000_000_007, key: oldKey.rawRepresentation, issued: 0,
                                           approval: "", status: .approved, name: "Stories")
        membership.ownDeviceKey = device.rawRepresentation
        membership.pushChoices = PushChoices()
        let oldHex = oldKey.publicKey.rawRepresentation.hex
        let counts = Counter()
        let joins = Counter()
        let transport: NetworkClient.Transport = { request in
            let path = request.url!.path()
            let body = request.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
            var answer = (500, "{}")
            if path == "/api/v1/join" {
                joins.add()
                try await Task.sleep(for: .milliseconds(50))
                answer = (200, #"{"status":"approved"}"#)
            } else if path == "/api/v1/session" {
                counts.add()
                answer = body["networkKey"] as? String == oldHex
                    ? (401, #"{"message":"This network doesn't know that key. Join again.","code":"signed-out"}"#)
                    : (200, #"{"token":"fresh","expires":4102444800}"#)
            }
            return (Data(answer.1.utf8), HTTPURLResponse(url: request.url!, statusCode: answer.0, httpVersion: nil, headerFields: nil)!)
        }
        let repair = NetworkKeyRepair()
        let signer = try XCTUnwrap(membership.ownSigner)
        let start = membership
        let results = try await withThrowingTaskGroup(of: NetworkMembership.self) { group in
            for _ in 0..<5 { group.addTask { try await repair.signIn(start, signer: signer, transport: transport) } }
            var all: [NetworkMembership] = []
            for try await one in group { all.append(one) }
            return all
        }
        XCTAssertEqual(joins.value, 1, "five reads that failed at once mend once")
        XCTAssertEqual(Set(results.map(\.key)).count, 1)
        XCTAssertNotEqual(results[0].key, membership.key)
        XCTAssertEqual(results[0].token, "fresh")
        XCTAssertEqual(results[0].ownDeviceKey, membership.ownDeviceKey, "the device key and everything else stay")
        XCTAssertEqual(results[0].name, "Stories")
        XCTAssertNotNil(results[0].pushChoices)
        // A sign-in that fails for another reason isn't mended.
        let clock: NetworkClient.Transport = { request in
            (Data(#"{"message":"Your device's clock is off. Check the time and try again.","code":"signed-out"}"#.utf8),
             HTTPURLResponse(url: request.url!, statusCode: 401, httpVersion: nil, headerFields: nil)!)
        }
        var other = membership
        other = NetworkMembership(host: "other.example", fid: 3, key: Curve25519.Signing.PrivateKey().rawRepresentation, issued: 0,
                                  approval: "", status: .approved)
        do {
            _ = try await repair.signIn(other, signer: signer, transport: clock)
            XCTFail("a clock that's off isn't a lost key")
        } catch let refusal as NetworkRefusal {
            XCTAssertFalse(refusal.networkKeyUnknown)
        }
    }

    func testOnlyTheNetworksRefusalEndsAMembershipAtSignIn() async throws {
        let membership = NetworkMembership(host: Self.host, fid: 3, key: Curve25519.Signing.PrivateKey().rawRepresentation, issued: 0,
                                           approval: "", status: .approved)
        let refused = FakeNetwork([(403, #"{"message":"You were removed.","code":"refused","status":"refused"}"#)])
        let ended = try await NetworkClient(membership: membership, transport: refused.transport).signIn()
        XCTAssertEqual(ended.status, .refused)
        let portal = FakeNetwork([(403, "<html>Blocked</html>")])
        do {
            _ = try await NetworkClient(membership: membership, transport: portal.transport).signIn()
            XCTFail("a page in front of the network isn't the network")
        } catch let refusal as NetworkRefusal {
            XCTAssertNil(refusal.code)
        }
    }

    func testKeptVerdictsFromTheUnfixedBuildAreClearedOnce() {
        let defaults = UserDefaults(suiteName: "verdicts-\(UUID().uuidString)")!
        let keys = NetworkCheckedKeys(defaultsKey: nil)
        keys.keep("demo.example 0xab", fid: 3)
        NetworkModel.clearKeptVerdictsOnce(defaults, keys: keys)
        XCTAssertNil(keys.fid("demo.example 0xab"))
        keys.keep("demo.example 0xcd", fid: 1_000_000_000_007)
        NetworkModel.clearKeptVerdictsOnce(defaults, keys: keys)
        XCTAssertEqual(keys.fid("demo.example 0xcd"), 1_000_000_000_007, "once only")
    }

    // MARK: A network this device is in already (E)

    func testNoJoinReplacesAMembershipThisDeviceIsIn() throws {
        func membership(_ status: NetworkMembership.Status, key: UInt8, own: UInt8? = nil) -> NetworkMembership {
            var made = NetworkMembership(host: Self.host, fid: 1_000_000_000_007, key: Data(repeating: key, count: 32), issued: 0,
                                         approval: "", status: status)
            made.ownDeviceKey = own.map { Data(repeating: $0, count: 32) }
            return made
        }
        let own = membership(.approved, key: 1, own: 9)
        // Another device key, by passkey or a second account, never takes its place.
        XCTAssertThrowsError(try NetworkModel.adding(membership(.approved, key: 2, own: 8), to: [own]))
        // Nor a Farcaster request for the same host.
        XCTAssertThrowsError(try NetworkModel.adding(membership(.pending, key: 3), to: [own]))
        // Nor anything over a Farcaster membership that's in.
        XCTAssertThrowsError(try NetworkModel.adding(membership(.pending, key: 4), to: [membership(.approved, key: 1)]))
        // A waiting request's own refresh, a request that was turned down, or a new host, is fine.
        XCTAssertEqual(try NetworkModel.adding(membership(.approved, key: 5), to: [membership(.pending, key: 6)]).map(\.key),
                       [Data(repeating: 5, count: 32)])
        XCTAssertEqual(try NetworkModel.adding(membership(.approved, key: 1, own: 9), to: [own]).count, 1)
        // One signed out everywhere, refused here, is replaced, its dead device key with it.
        XCTAssertEqual(try NetworkModel.adding(membership(.approved, key: 8, own: 8), to: [membership(.refused, key: 1, own: 9)])
            .map(\.ownDeviceKey), [Data(repeating: 8, count: 32)])
        var elsewhere = membership(.approved, key: 7, own: 7)
        elsewhere = NetworkMembership(host: "other.example", fid: 3, key: elsewhere.key, issued: 0, approval: "", status: .approved)
        XCTAssertEqual(try NetworkModel.adding(elsewhere, to: [own]).count, 2)
    }
}

private final class Counter: @unchecked Sendable {
    private let lock = NSLock()
    private var count = 0
    var value: Int { lock.withLock { count } }
    func add() { lock.withLock { count += 1 } }
}
