import CryptoKit
import XCTest
@testable import Fatline

/// Accounts a network keeps itself, and passkeys (docs/NETWORK.md, Accounts and Passkeys): the texts a
/// device key signs match the network's own byte for byte, the requests carry what the routes take, and
/// a membership keeps its own device key beside the Farcaster ones, which work as before.
final class NetworkAccountsTests: XCTestCase {
    /// Made by network/src/protocol/approvals.ts (`accountText`, `deviceText`) and @noble/curves'
    /// Ed25519 from the seed 0x01…0x20, so both sides sign the same bytes.
    private enum Vector {
        static let seed = Data(hex: "0x0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20")!
        static let publicKey = "0x79b5562e8fe654f94078b112e8a98ba7901f853ae695bed7e0e3910bad049664"
        static let account = "Fatline account\nnetwork: demo.fatline.tech\nusername: ada\nkey: 0x79b5562e8fe654f94078b112e8a98ba7901f853ae695bed7e0e3910bad049664\nissued: 1778000000"
        static let accountSignature = "0x98e24822f5e3273636cc226e8321588178e8b36ffcd54a95a5989a403d9f86f0e3083a105b1b99378dcdede86da49d816a9d7460f43457476c90a3b2b3615305"
        static let device = "Fatline device\nnetwork: friends.example.com\nkey: 0x79b5562e8fe654f94078b112e8a98ba7901f853ae695bed7e0e3910bad049664\nrequest: q8H2kXv0dYbGmCw3sLr9Tg"
        static let deviceSignature = "0x33c52ecc044bef3bb5cb4c08c5234a0b7f7fe5ce6961cb9968f7a2de0ee8a8a9d1ae4035386cc1e61f745658b36f6241618b0b71750cb8464a2746c035d0e20d"
    }

    private func verifies(_ signature: String, _ text: String, by key: Data) throws -> Bool {
        let publicKey = try Curve25519.Signing.PublicKey(rawRepresentation: key)
        return publicKey.isValidSignature(try XCTUnwrap(Data(hex: signature)), for: Data(text.utf8))
    }

    // MARK: What's signed

    func testTheSignedTextsMatchTheNetworksOwn() throws {
        let key = try Curve25519.Signing.PrivateKey(rawRepresentation: Vector.seed)
        let publicKey = key.publicKey.rawRepresentation
        XCTAssertEqual(publicKey.hex, Vector.publicKey)
        XCTAssertEqual(NetworkMessages.accountText(host: "demo.fatline.tech", username: "ada", deviceKey: publicKey, issued: 1_778_000_000),
                       Vector.account)
        XCTAssertEqual(NetworkMessages.deviceText(host: "friends.example.com", deviceKey: publicKey, request: "q8H2kXv0dYbGmCw3sLr9Tg"),
                       Vector.device)
        // The network's signatures over those bytes check out here, and this app's do there.
        XCTAssertTrue(try verifies(Vector.accountSignature, Vector.account, by: publicKey))
        XCTAssertTrue(try verifies(Vector.deviceSignature, Vector.device, by: publicKey))
        XCTAssertTrue(try verifies(try key.signature(for: Data(Vector.account.utf8)).hex, Vector.account, by: publicKey))
    }

    func testAUsernameIsKeptLowercaseByTheNetworksRule() {
        XCTAssertEqual(NetworkUsername.key("  @Ada "), "ada")
        XCTAssertNil(NetworkUsername.problem("sim-ada-2"))
        XCTAssertEqual(NetworkUsername.problem(""), "empty")
        XCTAssertEqual(NetworkUsername.problem(String(repeating: "a", count: 21)), "too-long")
        XCTAssertNil(NetworkUsername.problem(String(repeating: "a", count: 20)))
        XCTAssertEqual(NetworkUsername.problem("ada lovelace"), "characters")
        XCTAssertEqual(NetworkUsername.problem("adá"), "characters")
        XCTAssertEqual(NetworkUsername.problem("-ada"), "hyphen")
        XCTAssertEqual(NetworkUsername.problem("ada-"), "hyphen")
        XCTAssertEqual(NetworkUsername.problem("feedback"), "reserved")
        XCTAssertEqual(NetworkUsername.words(for: .init(name: "ada", free: true), network: "Stories"),
                       "@ada is free. Letters, numbers and hyphens, up to 20.")
        XCTAssertEqual(NetworkUsername.words(for: .init(name: "dwr", free: false, problem: "taken"), network: "Stories"),
                       "@dwr is taken in Stories.")
    }

    // MARK: The invite and the network's root

    func testAnInviteSaysWhetherItOpensAnAccount() throws {
        let opens = try NetworkInvite(data: Data(#"{"name":"Stories","icon":null,"invitedBy":"dwr","forFid":null,"forUsername":null,"expires":1796269369,"accounts":true,"ticket":"AAAA-_bb"}"#.utf8))
        XCTAssertTrue(opens.opensAccount)
        XCTAssertEqual(opens.ticket, "AAAA-_bb")
        let farcaster = try NetworkInvite(data: Data(#"{"name":"Cabin","icon":null,"invitedBy":"dwr","forFid":12,"forUsername":"sam"}"#.utf8))
        XCTAssertFalse(farcaster.opensAccount)
        XCTAssertFalse(NetworkInvite(name: "Odd", icon: nil, accounts: true).opensAccount, "no ticket, no names to ask about")
    }

    func testTheRootSaysWhetherTheNetworkKeepsAccounts() async throws {
        let server = FakeNetwork([(200, #"{"fatline":"network","version":1,"accounts":true}"#), (200, #"{"fatline":"network","version":1}"#)])
        let keeps = try await NetworkClient.keepsAccounts(host: "demo.example", transport: server.transport)
        XCTAssertTrue(keeps)
        let older = try await NetworkClient.keepsAccounts(host: "demo.example", transport: server.transport)
        XCTAssertFalse(older)
        XCTAssertEqual(server.sent[0].url?.absoluteString, "https://demo.example/api/v1/")
    }

    func testAUsernameIsAskedAboutWithTheTicketOnlyWhenItCouldBeOne() async throws {
        let server = FakeNetwork([(200, #"{"name":"ada","free":false,"problem":"taken"}"#), (200, #"{"name":"someone-else","free":true}"#)])
        let taken = try await NetworkClient.checkUsername("@Ada", host: "demo.example", ticket: "T1-_", transport: server.transport)
        XCTAssertEqual(taken, NetworkUsernameCheck(name: "ada", free: false, problem: "taken"))
        let url = try XCTUnwrap(server.sent.first?.url)
        XCTAssertEqual(url.path(), "/api/v1/usernames/ada")
        XCTAssertEqual(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems, [URLQueryItem(name: "ticket", value: "T1-_")])
        // A name that breaks the rule is answered here, and nothing goes.
        let spaced = try await NetworkClient.checkUsername("ada lovelace", host: "demo.example", ticket: "T1-_", transport: server.transport)
        XCTAssertEqual(spaced.problem, "characters")
        XCTAssertEqual(server.sent.count, 1)
        // An answer about another name than the one asked isn't taken.
        do {
            _ = try await NetworkClient.checkUsername("ada2", host: "demo.example", ticket: "T1-_", transport: server.transport)
            XCTFail("an answer about another name")
        } catch {}
    }

    // MARK: Opening an account

    func testOpeningAnAccountSignsForTheNameWithTheNewKey() async throws {
        let key = Curve25519.Signing.PrivateKey()
        let server = FakeNetwork([(201, #"{"fid":1000000000007,"username":"ada","role":"member"}"#)])
        let now = Date(timeIntervalSince1970: 1_778_000_000)
        let account = try await NetworkClient.openAccount(host: "demo.example", invite: "CODE42", username: " Ada", deviceKey: key, now: now,
                                                          transport: server.transport)
        XCTAssertEqual(account, NetworkAccount(fid: 1_000_000_000_007, username: "ada", role: "member"))
        XCTAssertEqual(server.sent[0].url?.path(), "/api/v1/accounts")
        let body = try server.json(0)
        XCTAssertEqual(body["invite"] as? String, "CODE42")
        XCTAssertEqual(body["username"] as? String, "ada")
        XCTAssertEqual(body["deviceKey"] as? String, key.publicKey.rawRepresentation.hex)
        XCTAssertEqual(body["issued"] as? Int, 1_778_000_000)
        let text = NetworkMessages.accountText(host: "demo.example", username: "ada", deviceKey: key.publicKey.rawRepresentation, issued: 1_778_000_000)
        XCTAssertTrue(try verifies(try XCTUnwrap(body["signature"] as? String), text, by: key.publicKey.rawRepresentation))
    }

    func testANameThatsTakenComesBackInTheNetworksWords() async throws {
        let server = FakeNetwork([(409, #"{"message":"That username is taken.","code":"username-taken"}"#)])
        do {
            _ = try await NetworkClient.openAccount(host: "demo.example", invite: "CODE42", username: "dwr", deviceKey: .init(),
                                                    transport: server.transport)
            XCTFail("a taken name opens nothing")
        } catch let error as NetworkRefusal {
            XCTAssertEqual(error, NetworkRefusal(status: 409, code: "username-taken", message: "That username is taken."))
        }
    }

    func testAnAccountsDeviceJoinsWithNoCustodyApprovalAndKeepsItsKey() async throws {
        let device = Curve25519.Signing.PrivateKey()
        let signer = NetworkDeviceSigner(fid: 1_000_000_000_007, key: device.rawRepresentation, custody: nil)
        let server = FakeNetwork([(200, #"{"status":"approved"}"#)])
        let joined = try await NetworkClient.joinTellingPush(host: "demo.example", signer: signer, invite: nil, push: nil,
                                                             transport: server.transport).membership
        XCTAssertEqual(joined.status, .approved)
        XCTAssertEqual(joined.fid, 1_000_000_000_007)
        XCTAssertEqual(joined.ownDeviceKey, device.rawRepresentation, "the device key is this network's alone, so it goes with the membership")
        let body = try server.json(0)
        XCTAssertNil(body["deviceApproval"], "only a custody address signs a deviceApproval")
        XCTAssertEqual(body["fid"] as? UInt64, 1_000_000_000_007)
        XCTAssertEqual(body["deviceKey"] as? String, device.publicKey.rawRepresentation.hex)
        let approval = try XCTUnwrap(body["networkApproval"] as? [String: Any])
        let networkKey = try XCTUnwrap(Data(hex: try XCTUnwrap(body["networkKey"] as? String)))
        let text = NetworkMessages.networkKeyText(host: "demo.example", fid: 1_000_000_000_007, networkKey: networkKey,
                                                  issued: try XCTUnwrap(approval["issued"] as? Int64))
        XCTAssertTrue(try verifies(try XCTUnwrap(approval["signature"] as? String), text, by: device.publicKey.rawRepresentation))
        XCTAssertEqual(joined.ownSigner?.fid, 1_000_000_000_007)
    }

    func testAFarcasterJoinIsAsBefore() async throws {
        let device = NetworkDevice(fid: 3, custody: "0x0000000000000000000000000000000000000003",
                                   key: Curve25519.Signing.PrivateKey().rawRepresentation, issuedAt: 1_794_000_000, signature: "0xabcd")
        let server = FakeNetwork([(200, #"{"status":"pending"}"#)])
        let joined = try await NetworkClient.joinTellingPush(host: "pine.example", device: device, invite: "CODE", push: nil,
                                                             transport: server.transport).membership
        XCTAssertNil(joined.ownDeviceKey)
        XCTAssertFalse(joined.hasOwnDevice)
        let body = try server.json(0)
        let approval = try XCTUnwrap(body["deviceApproval"] as? [String: Any])
        XCTAssertEqual(approval["issuedAt"] as? Int64, 1_794_000_000)
        XCTAssertEqual(approval["signature"] as? String, "0xabcd")
        XCTAssertEqual(body["invite"] as? String, "CODE")
    }

    func testAMembershipSavedBeforeAccountsStillReads() throws {
        let saved = #"[{"host":"pine.example","fid":3,"key":"AQID","issued":1,"approval":"0x01","status":"approved","isAdmin":false}]"#
        let memberships = try JSONDecoder().decode([NetworkMembership].self, from: Data(saved.utf8))
        XCTAssertEqual(memberships.first?.host, "pine.example")
        XCTAssertNil(memberships.first?.ownDeviceKey)
        XCTAssertNil(memberships.first?.accounts)
        // And one with its own key keeps it through a save.
        var own = memberships[0]
        own.ownDeviceKey = Data(repeating: 7, count: 32)
        own.username = "ada"
        own.accounts = true
        let again = try JSONDecoder().decode(NetworkMembership.self, from: JSONEncoder().encode(own))
        XCTAssertEqual(again.ownDeviceKey, own.ownDeviceKey)
        XCTAssertEqual(again.username, "ada")
        XCTAssertEqual(again.accounts, true)
    }

    func testABrowserIsApprovedWithTheMembershipsOwnKey() throws {
        let link = try XCTUnwrap(BrowserLink(URL(string: "https://demo.example/w/0x\(String(repeating: "ab", count: 32))?name=Chrome&t=\(Int(Date.now.timeIntervalSince1970))")!))
        var own = NetworkMembership(host: "demo.example", fid: 1_000_000_000_007, key: Data(), issued: 0, approval: "", status: .approved)
        own.ownDeviceKey = Data(repeating: 7, count: 32)
        XCTAssertEqual(link.membership(in: [own], device: nil).map(\.host), .success("demo.example"),
                       "no Farcaster device key is needed for an account with its own")
        own.ownDeviceKey = nil
        XCTAssertEqual(link.membership(in: [own], device: nil), .failure(.notMember))
    }

    // MARK: Passkeys

    func testSigningInWithAPasskeySendsTheAnswerAndTheNewKeysOwnSignature() async throws {
        let key = Curve25519.Signing.PrivateKey()
        let server = FakeNetwork([
            (200, #"{"challenge":"q8H2kXv0dYbGmCw3sLr9Tg","rpId":"demo.example","userVerification":"required","timeout":300000}"#),
            (200, #"{"fid":1000000000007,"username":"ada","role":"member"}"#),
        ])
        let options = try await NetworkClient.passkeySignInOptions(host: "demo.example", deviceKey: key.publicKey.rawRepresentation,
                                                                   transport: server.transport)
        XCTAssertEqual(try server.json(0)["deviceKey"] as? String, key.publicKey.rawRepresentation.hex)
        let assertion = PasskeyAssertion(id: Data([0xfb, 0xff, 1]), clientDataJSON: Data("{}".utf8), authenticatorData: Data([1, 2, 3]),
                                         signature: Data([0x30, 0x45]))
        let account = try await NetworkClient.passkeySignIn(host: "demo.example", challenge: options.challenge, assertion: assertion,
                                                            deviceKey: key, transport: server.transport)
        XCTAssertEqual(account.fid, 1_000_000_000_007)
        XCTAssertEqual(server.sent[1].url?.path(), "/api/v1/passkeys/signin")
        let body = try server.json(1)
        XCTAssertEqual(body["id"] as? String, "-_8B", "bytes go as base64url without padding")
        XCTAssertEqual(body["clientDataJSON"] as? String, "e30")
        XCTAssertEqual(body["authenticatorData"] as? String, "AQID")
        XCTAssertEqual(body["signature"] as? String, "MEU")
        XCTAssertEqual(body["deviceKey"] as? String, key.publicKey.rawRepresentation.hex)
        let text = NetworkMessages.deviceText(host: "demo.example", deviceKey: key.publicKey.rawRepresentation, request: "q8H2kXv0dYbGmCw3sLr9Tg")
        XCTAssertTrue(try verifies(try XCTUnwrap(body["deviceSignature"] as? String), text, by: key.publicKey.rawRepresentation))
    }

    func testAPasskeyForAnotherHostIsntAsked() async throws {
        let server = FakeNetwork([(200, #"{"challenge":"q8H2kXv0dYbGmCw3sLr9Tg","rpId":"evil.example","userVerification":"required","timeout":1}"#)])
        do {
            _ = try await NetworkClient.passkeySignInOptions(host: "demo.example", deviceKey: Data(repeating: 1, count: 32), transport: server.transport)
            XCTFail("a passkey belongs to the network's own host")
        } catch {}
    }

    func testMakingAPasskeySendsWhatTheSheetMade() async throws {
        var membership = NetworkMembership(host: "demo.example", fid: 1_000_000_000_007, key: Data(), issued: 0, approval: "", status: .approved)
        membership.token = "session"
        let server = FakeNetwork([
            (200, #"{"challenge":"AAEC","rp":{"id":"demo.example","name":"Stories"},"user":{"id":"BwgJ","name":"ada","displayName":"ada"},"pubKeyCredParams":[{"type":"public-key","alg":-7}],"excludeCredentials":[{"type":"public-key","id":"AQ"}],"authenticatorSelection":{"residentKey":"required","userVerification":"required"},"attestation":"none","timeout":300000}"#),
            (201, #"{"id":"AQ","added":1778000000,"label":null}"#),
            (200, #"{"passkeys":[{"id":"AQ","label":null,"added":1778000000,"used":null,"synced":true}]}"#),
            (204, ""),
        ])
        let client = NetworkClient(membership: membership, transport: server.transport, retryDelay: .zero, answers: NetworkAnswers())
        let options = try await client.passkeyOptions()
        XCTAssertEqual(options.rp.id, "demo.example")
        XCTAssertEqual(options.excludeCredentials?.map(\.id), ["AQ"])
        let kept = try await client.addPasskey(PasskeyMade(clientDataJSON: Data("{}".utf8), attestationObject: Data([0xa3])))
        XCTAssertEqual(kept.id, "AQ")
        XCTAssertEqual(try server.json(1)["clientDataJSON"] as? String, "e30")
        XCTAssertEqual(try server.json(1)["attestationObject"] as? String, "ow")
        let list = try await client.passkeys()
        XCTAssertEqual(list.map(\.id), ["AQ"])
        try await client.removePasskey("AQ")
        XCTAssertEqual(server.sent[3].httpMethod, "DELETE")
        XCTAssertEqual(server.sent[3].url?.path(), "/api/v1/passkeys/AQ")
        XCTAssertEqual(server.sent[3].value(forHTTPHeaderField: "authorization"), "Bearer session")
    }
}
