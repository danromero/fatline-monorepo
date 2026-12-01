import XCTest
@testable import Fatline

/// Passkeys on a network that still takes Farcaster accounts: `GET /` may say `passkeys` without
/// `accounts`, members bank a passkey, and the admin can turn the prompt on (`passkeyNudge`). Only
/// `accounts` ever sends a join to the username flow or a passkey sign-in.
final class NetworkPasskeyNudgeTests: XCTestCase {
    func testTheRootSaysPasskeysWithOrWithoutAccounts() throws {
        func flags(_ json: String) throws -> NetworkRootFlags { try JSONDecoder().decode(NetworkRootFlags.self, from: Data(json.utf8)) }
        XCTAssertEqual(try flags(#"{"fatline":"network","version":1,"passkeys":true}"#), NetworkRootFlags(accounts: false, passkeys: true))
        XCTAssertEqual(try flags(#"{"fatline":"network","version":1,"accounts":true,"passkeys":true}"#), NetworkRootFlags(accounts: true, passkeys: true))
        XCTAssertEqual(try flags(#"{"fatline":"network","version":1,"accounts":true}"#), NetworkRootFlags(accounts: true, passkeys: true),
                       "accounts implies passkeys")
        XCTAssertEqual(try flags(#"{"fatline":"network","version":1}"#), NetworkRootFlags(accounts: false, passkeys: false), "an older network")
        XCTAssertEqual(try flags(#"{"passkeys":"yes"}"#), NetworkRootFlags(accounts: false, passkeys: false), "a value that isn't true isn't")
    }

    func testPasskeysAloneNeverOpensTheUsernameFlowOrAPasskeySignIn() async throws {
        let server = FakeNetwork([(200, #"{"fatline":"network","version":1,"passkeys":true}"#)])
        let accounts = try await NetworkClient.keepsAccounts(host: "37.example", transport: server.transport)
        XCTAssertFalse(accounts, "what the join steps read: passkeys alone isn't accounts")
        // An invite on such a network carries no `accounts`, so it never opens the username steps.
        let invite = try NetworkInvite(data: Data(#"{"name":"37 Club","icon":null,"invitedBy":"dwr","forFid":null,"forUsername":null,"passkeys":true}"#.utf8))
        XCTAssertFalse(invite.opensAccount)
        let preview = NetworkJoiner.Preview.make(host: "37.example", lookup: .live(invite), fid: nil, others: [])
        XCTAssertFalse(preview.opensAccount)
        // A membership there takes passkeys, for Settings, without being an account the network keeps.
        var membership = NetworkMembership(host: "37.fatline.tech", fid: 3, key: Data(repeating: 1, count: 32), issued: 0, approval: "",
                                           status: .approved)
        XCTAssertFalse(membership.takesPasskeys, "an older network: no Passkeys row")
        membership.passkeys = true
        XCTAssertTrue(membership.takesPasskeys)
        XCTAssertNotEqual(membership.accounts, true)
        XCTAssertFalse(membership.hasOwnDevice)
    }

    func testTheNetworksInfoCarriesTheNudge() throws {
        let you = #"{"fid":3,"username":"phil","displayName":"","bio":"","role":"member","joined":1,"muted":false}"#
        let on = try JSONDecoder().decode(NetworkInfo.self, from: Data(#"{"name":"37 Club","passkeyNudge":1795900000,"you":\#(you)}"#.utf8))
        XCTAssertEqual(on.passkeyNudge, 1_795_900_000)
        let off = try JSONDecoder().decode(NetworkInfo.self, from: Data(#"{"name":"37 Club","you":\#(you)}"#.utf8))
        XCTAssertNil(off.passkeyNudge)
    }

    func testThePromptShowsOncePerTimeTheAdminTurnsItOn() {
        // On, never shown here, no passkey: it shows.
        XCTAssertTrue(PasskeyNudge.isDue(nudge: 100, shown: nil, hasPasskey: nil, canUseSheet: true))
        XCTAssertTrue(PasskeyNudge.isDue(nudge: 100, shown: nil, hasPasskey: false, canUseSheet: true))
        // Shown for this value already: not again.
        XCTAssertFalse(PasskeyNudge.isDue(nudge: 100, shown: 100, hasPasskey: false, canUseSheet: true))
        // Off and on again is a new value: once more.
        XCTAssertTrue(PasskeyNudge.isDue(nudge: 200, shown: 100, hasPasskey: false, canUseSheet: true))
        // The member's list has one, made on another device since.
        XCTAssertFalse(PasskeyNudge.isDue(nudge: 200, shown: 100, hasPasskey: true, canUseSheet: true))
        // Off, or an older network that never says.
        XCTAssertFalse(PasskeyNudge.isDue(nudge: nil, shown: 100, hasPasskey: false, canUseSheet: true))
        XCTAssertFalse(PasskeyNudge.isDue(nudge: nil, shown: nil, hasPasskey: nil, canUseSheet: true))
        // A host the app's own sheet can't serve.
        XCTAssertFalse(PasskeyNudge.isDue(nudge: 100, shown: nil, hasPasskey: false, canUseSheet: false))
        XCTAssertTrue(PasskeyNudge.ownSheetServes("37.fatline.tech"))
        XCTAssertFalse(PasskeyNudge.ownSheetServes("friends.example.com"))
        XCTAssertFalse(PasskeyNudge.ownSheetServes("demo.fatline.tech:8443"))
    }

    func testWhatSpendsTheAsk() {
        typealias Outcome = PasskeyNudge.Outcome
        // Presented but never on screen (a kill, a story over Home): nothing spent.
        XCTAssertFalse(PasskeyNudge.spends(Outcome()))
        XCTAssertFalse(PasskeyNudge.spends(Outcome(notNow: true)))
        // On screen: spent, even if the app goes away with it up.
        XCTAssertTrue(PasskeyNudge.spends(Outcome(appeared: true)))
        // A plain Not Now spends it; so does a save.
        XCTAssertTrue(PasskeyNudge.spends(Outcome(appeared: true, notNow: true)))
        XCTAssertTrue(PasskeyNudge.spends(Outcome(appeared: true, saved: true)))
        // A failed sheet then Not Now, with nothing saved: asked again next launch.
        XCTAssertFalse(PasskeyNudge.spends(Outcome(appeared: true, failed: true, notNow: true)))
        // A failed sheet, then a save that worked: spent.
        XCTAssertTrue(PasskeyNudge.spends(Outcome(appeared: true, saved: true, failed: true)))
        // A failed sheet with the prompt still up: spent until Not Now gives it back.
        XCTAssertTrue(PasskeyNudge.spends(Outcome(appeared: true, failed: true)))
    }
}

/// Check This Passkey (Settings › Passkeys): the network verifies a real answer and lets no device in.
final class PasskeyCheckTests: XCTestCase {
    func testTheCheckOptionsAndAnswerDecode() throws {
        let options = try JSONDecoder().decode(PasskeyUseOptions.self, from: Data(#"""
            {"challenge":"q8H2kXv0dYbGmCw3sLr9Tg","rpId":"37.fatline.tech","userVerification":"required","timeout":300000,
             "allowCredentials":[{"type":"public-key","id":"AQID"},{"type":"public-key","id":"BAUG"}]}
            """#.utf8))
        XCTAssertEqual(options.rpId, "37.fatline.tech")
        XCTAssertEqual(options.allowCredentials?.map(\.id), ["AQID", "BAUG"])
        let signIn = try JSONDecoder().decode(PasskeyUseOptions.self, from: Data(#"{"challenge":"AA","rpId":"demo.example"}"#.utf8))
        XCTAssertNil(signIn.allowCredentials, "a sign-in's options name no passkeys")
        XCTAssertEqual(try JSONDecoder().decode(PasskeyChecked.self, from: Data(#"{"id":"AQID","used":1795970000}"#.utf8)),
                       PasskeyChecked(id: "AQID", used: 1_795_970_000))
    }

    func testTheCheckGoesAsTheSheetAnsweredAndARefusalSaysSo() async throws {
        var membership = NetworkMembership(host: "demo.example", fid: 3, key: Data(), issued: 0, approval: "", status: .approved)
        membership.token = "session"
        let server = FakeNetwork([(200, #"{"id":"AQID","used":1795970000}"#),
                                  (401, #"{"message":"That passkey's signature doesn't check out.","code":"passkey-refused"}"#)])
        let client = NetworkClient(membership: membership, transport: server.transport, retryDelay: .zero, answers: NetworkAnswers())
        let assertion = PasskeyAssertion(id: Data([1, 2, 3]), clientDataJSON: Data("{}".utf8), authenticatorData: Data([1]), signature: Data([0x30]))
        let checked = try await client.checkPasskey(assertion)
        XCTAssertEqual(checked.used, 1_795_970_000)
        XCTAssertEqual(server.sent[0].url?.path(), "/api/v1/passkeys/check")
        XCTAssertEqual(try server.json(0)["id"] as? String, "AQID")
        XCTAssertEqual(try server.json(0)["clientDataJSON"] as? String, "e30")
        do {
            _ = try await client.checkPasskey(assertion)
            XCTFail("refused")
        } catch {
            XCTAssertEqual(PasskeyCheckResult.from(error, atOptions: false, hasPasskeys: true), .refused)
        }
    }

    func testTheRowSaysWhenItWasChecked() {
        let now = Date(timeIntervalSince1970: 1_796_000_000)
        let today = Int64(now.timeIntervalSince1970) - 60
        var passkey = NetworkPasskey(id: "AQID", label: "iPhone", added: today, used: nil)
        XCTAssertEqual(NetworkPasskeysView.detail(passkey, now: now), "Saved today · Not checked yet")
        passkey.used = today
        XCTAssertEqual(NetworkPasskeysView.detail(passkey, now: now), "Saved today · Checked today")
        let earlier = NetworkPasskey(id: "AQID", label: nil, added: today - 5 * 86_400, used: nil)
        let day = Date(timeIntervalSince1970: TimeInterval(today - 5 * 86_400)).formatted(.dateTime.month(.wide).day())
        XCTAssertEqual(NetworkPasskeysView.detail(earlier, now: now), "Saved \(day) · Not checked yet")
    }

    func testWhatEachFailureSays() {
        let network = "37 Club"
        XCTAssertEqual(PasskeyCheckResult.works.words(network: network), "It works. 37 Club checked it just now.")
        let refused = NetworkRefusal(status: 401, code: "passkey-refused", message: "That passkey doesn't check out here.")
        XCTAssertEqual(PasskeyCheckResult.from(refused, atOptions: false, hasPasskeys: true).words(network: network),
                       "37 Club couldn’t check that passkey. Remove it and save a new one.")
        let copied = NetworkRefusal(status: 401, code: "passkey-refused", message: "That passkey was copied. Remove it and make a new one.")
        XCTAssertEqual(PasskeyCheckResult.from(copied, atOptions: false, hasPasskeys: true), .refused)
        // A 401 that isn't about the passkey never says to remove it: the sheet left up too long, a
        // session that ended, a page in front of the network.
        let late = NetworkRefusal(status: 401, code: "passkey-refused", message: "That took too long. Try again.")
        XCTAssertEqual(PasskeyCheckResult.from(late, atOptions: false, hasPasskeys: true), .failed("That took too long. Try again."))
        let signedOut = NetworkRefusal(status: 401, code: "signed-out", message: "Sign in again.")
        XCTAssertEqual(PasskeyCheckResult.from(signedOut, atOptions: false, hasPasskeys: true), .failed("Sign in again."))
        XCTAssertEqual(PasskeyCheckResult.from(NetworkRefusal(status: 401, code: nil, message: "The network answered 401."), atOptions: false, hasPasskeys: true),
                       .failed("The network answered 401."))
        XCTAssertEqual(PasskeyCheckResult.from(NetworkError.notSignedIn, atOptions: false, hasPasskeys: true),
                       .failed(NetworkError.notSignedIn.localizedDescription))
        // The list on screen is stale: the network says there's none left to check.
        XCTAssertEqual(PasskeyCheckResult.from(NetworkRefusal(status: 404, code: "not-found", message: "No passkey to check."), atOptions: true, hasPasskeys: true),
                       .gone)
        // 404 on the options from a network from before checks.
        XCTAssertEqual(PasskeyCheckResult.from(NetworkError.server(status: 404, message: "Not found"), atOptions: true, hasPasskeys: true)
            .words(network: network), "This network can’t check passkeys yet.")
        // 404 on the answer: that passkey isn't theirs any more.
        XCTAssertEqual(PasskeyCheckResult.from(NetworkRefusal(status: 404, code: "not-found", message: "x"), atOptions: false, hasPasskeys: true),
                       .gone)
        // Anything else: the network's words.
        XCTAssertEqual(PasskeyCheckResult.from(NetworkRefusal(status: 429, code: "too-many", message: "Too many requests."), atOptions: false,
                                               hasPasskeys: true), .failed("Too many requests."))
    }
}
