import CryptoKit
import XCTest
@testable import Fatline

/// Phase 7: the app checks each network post's hash and signature, and that a device key approved the
/// key that signed it for this network, so a server that changes a post or swaps a key is caught. Past
/// the device key, the network's word is taken: nothing outside it is asked since Fatline left Farcaster.
final class NetworkSignaturesTests: XCTestCase {
    private static let host = "pine.example"
    private let date = Date(timeIntervalSince1970: 1_794_400_000)

    /// A member's device on the network: its device key, which the network let in, and its network key,
    /// approved by the device key for `host`.
    private struct Author {
        let fid: UInt64
        let device: Curve25519.Signing.PrivateKey
        let deviceIssued: Int64
        let deviceSignature: String
        let key: Curve25519.Signing.PrivateKey
        let issued: Int64
        let signature: String

        /// What `GET /keys/{key}` answers for this key.
        var approval: String {
            approval(fid: fid)
        }

        func approval(fid: UInt64) -> String {
            #"{"fid":\#(fid),"key":"\#(key.publicKey.rawRepresentation.hex)","issued":\#(issued),"signature":"\#(signature)","deviceKey":"\#(device.publicKey.rawRepresentation.hex)","deviceApproval":{"issuedAt":\#(deviceIssued),"signature":"\#(deviceSignature)"}}"#
        }
    }

    @MainActor
    private func author(fid: UInt64 = 3, host: String = host, device: Curve25519.Signing.PrivateKey = .init()) throws -> Author {
        let key = Curve25519.Signing.PrivateKey()
        let issued: Int64 = 1_794_399_000
        // How the network let the device key in, which the app doesn't check.
        let deviceSignature = "0x" + String(repeating: "ab", count: 65)
        let text = NetworkMessages.networkKeyText(host: host, fid: fid, networkKey: key.publicKey.rawRepresentation, issued: issued)
        return Author(fid: fid, device: device, deviceIssued: 1_794_000_000, deviceSignature: deviceSignature, key: key,
                      issued: issued, signature: try device.signature(for: Data(text.utf8)).hex)
    }

    /// A post as the author's app signs it and as an honest network shows it.
    private func post(by author: Author, text: String = "Dinner at 7? @alice", fid: UInt64? = nil,
                      embeds: [NetworkMessages.Embed] = [], shown: [NetworkPost.Embed]? = nil,
                      parent: (fid: UInt64, hash: String)? = nil) throws -> NetworkPost {
        let fid = fid ?? author.fid
        let message = try NetworkMessages.post(fid: fid, text: text, handles: ["alice": 12], embeds: embeds, parent: parent,
                                               key: author.key, date: date)
        let shownEmbeds = shown ?? embeds.map { embed in
            switch embed {
            case .link(let url): NetworkPost.Embed(type: url.hasPrefix("https://\(Self.host)/m/") ? "image" : "link", url: url)
            case .post(_, let hash): NetworkPost.Embed(type: "post", hash: hash)
            }
        }
        return NetworkPost(hash: message.hash, fid: fid, time: Int64(date.timeIntervalSince1970), text: text,
                           mentions: text.contains("@alice") ? [.init(fid: 12, username: "alice")] : [], parent: parent?.hash,
                           parentFid: parent?.fid, root: parent?.hash, embeds: shownEmbeds, replies: 0, likes: 0, liked: false,
                           deleted: false, message: message.bytes.base64EncodedString())
    }

    private func client(_ server: FakeNetwork) -> NetworkClient {
        client(server.transport)
    }

    private func client(_ transport: @escaping NetworkClient.Transport) -> NetworkClient {
        let membership = NetworkMembership(host: Self.host, fid: 3, key: Curve25519.Signing.PrivateKey().rawRepresentation, issued: 0,
                                           approval: "", status: .approved, token: "token-1", expires: .max)
        return NetworkClient(membership: membership, transport: transport, retryDelay: .zero, answers: NetworkAnswers())
    }

    /// A checker that keeps nothing between tests. It waits a minute for a key's check, so a busy machine
    /// can't make a check look slow, unless a test says otherwise.
    private func signatures(keyWait: Duration = .seconds(60), now: @escaping @Sendable () -> Date = { .now }) -> NetworkSignatures {
        NetworkSignatures(kept: NetworkCheckedKeys(defaultsKey: nil), keyWait: keyWait, now: now)
    }

    // MARK: What checks out

    @MainActor
    func testAnHonestPostChecksOutAndItsKeyIsCheckedOnce() async throws {
        let dan = try author()
        let first = try post(by: dan, text: "First")
        let reply = try post(by: dan, text: "Dinner at 7? @alice", embeds: [
            .link("https://\(Self.host)/m/Ab9_-x"), .link("https://example.com/menu"),
        ], parent: (3, first.hash))
        let server = FakeNetwork([(200, dan.approval)])
        let checker = signatures()
        let check = await checker.check([first, reply], client: client(server))
        XCTAssertEqual(check, .none)
        XCTAssertEqual(server.sent.map { $0.url?.path() }, ["/api/v1/keys/\(dan.key.publicKey.rawRepresentation.hex)"])

        // The key is known now: checking again asks nothing.
        let again = await checker.check([try post(by: dan, text: "Another")], client: client(server))
        XCTAssertEqual(again, .none)
        XCTAssertEqual(server.sent.count, 1)
    }

    @MainActor
    func testAKeyThatCheckedOutIsKeptBetweenLaunches() async throws {
        let dan = try author()
        let kept = NetworkCheckedKeys(defaultsKey: nil)
        let server = FakeNetwork([(200, dan.approval)])
        _ = await NetworkSignatures(kept: kept, keyWait: .seconds(60)).check([try post(by: dan)], client: client(server))
        // A new checker, as after a launch, with the same kept keys: nothing to ask the network.
        let relaunched = NetworkSignatures(kept: kept)
        let check = await relaunched.check([try post(by: dan, text: "Later")], client: client(FakeNetwork([FakeNetwork.Answer]())))
        XCTAssertEqual(check, .none)
        XCTAssertEqual(server.sent.count, 1)
    }

    @MainActor
    func testAPlaceholderHasNothingToCheckButCantCarryAPost() async throws {
        let dan = try author()
        let real = try post(by: dan)
        let empty = NetworkPost(hash: real.hash, fid: 3, time: real.time, text: "", mentions: [], parent: nil, embeds: [],
                                replies: 2, likes: 0, liked: false, deleted: true)
        var stuffed = empty
        stuffed.embeds = [NetworkPost.Embed(type: "link", url: "https://evil.example")]
        let wordy = NetworkPost(hash: "0x" + String(repeating: "ab", count: 20), fid: 3, time: real.time, text: "Not deleted at all",
                                mentions: [], parent: nil, embeds: [], replies: 2, likes: 0, liked: false, deleted: true)
        let fine = await signatures().check([empty], client: client(FakeNetwork([FakeNetwork.Answer]())))
        XCTAssertEqual(fine, .none)
        let check = await signatures().check([empty, stuffed, wordy], client: client(FakeNetwork([FakeNetwork.Answer]())))
        XCTAssertEqual(check.posts, [wordy.hash, stuffed.hash], "a placeholder with anything in it fails")
        XCTAssertTrue(check.fails(empty), "a copy that doesn't check out hides every copy of its hash")
    }

    // MARK: A server that changes a post

    @MainActor
    func testAChangedPostIsCaught() async throws {
        let dan = try author()
        let parent = try post(by: dan, text: "Parent")
        let honest = try post(by: dan, embeds: [.link("https://\(Self.host)/m/Ab9_-x"), .link("https://example.com/menu")],
                              parent: (3, parent.hash))
        func changed(_ change: (inout NetworkPost) -> Void) -> NetworkPost {
            var post = honest
            change(&post)
            return post
        }
        func signed(_ change: (inout Data) -> Void) -> String {
            var bytes = Data(base64Encoded: honest.message!)!
            change(&bytes)
            return bytes.base64EncodedString()
        }
        let otherHash = "0x" + String(repeating: "cd", count: 20)
        let cases: [(String, NetworkPost)] = [
            ("its text", changed { $0 = NetworkPost(hash: $0.hash, fid: 3, time: $0.time, text: "Dinner at 8? @alice", mentions: $0.mentions,
                                                    parent: $0.parent, parentFid: $0.parentFid, root: $0.root, embeds: $0.embeds, replies: 0,
                                                    likes: 0, liked: false, deleted: false, message: $0.message) }),
            ("its time", changed { $0 = NetworkPost(hash: $0.hash, fid: 3, time: $0.time - 3600, text: $0.text, mentions: $0.mentions,
                                                    parent: $0.parent, parentFid: $0.parentFid, root: $0.root, embeds: $0.embeds, replies: 0,
                                                    likes: 0, liked: false, deleted: false, message: $0.message) }),
            ("its author", changed { $0 = NetworkPost(hash: $0.hash, fid: 4, time: $0.time, text: $0.text, mentions: $0.mentions,
                                                      parent: $0.parent, parentFid: $0.parentFid, root: $0.root, embeds: $0.embeds, replies: 0,
                                                      likes: 0, liked: false, deleted: false, message: $0.message) }),
            ("whom it mentions", changed { $0 = NetworkPost(hash: $0.hash, fid: 3, time: $0.time, text: $0.text, mentions: [.init(fid: 13, username: "alice")],
                                                            parent: $0.parent, parentFid: $0.parentFid, root: $0.root, embeds: $0.embeds, replies: 0,
                                                            likes: 0, liked: false, deleted: false, message: $0.message) }),
            ("whom it answers", changed { $0 = NetworkPost(hash: $0.hash, fid: 3, time: $0.time, text: $0.text, mentions: $0.mentions,
                                                           parent: otherHash, parentFid: 3, root: otherHash, embeds: $0.embeds, replies: 0,
                                                           likes: 0, liked: false, deleted: false, message: $0.message) }),
            ("the author of what it answers", changed { $0 = NetworkPost(hash: $0.hash, fid: 3, time: $0.time, text: $0.text, mentions: $0.mentions,
                                                                         parent: $0.parent, parentFid: 9, root: $0.root, embeds: $0.embeds, replies: 0,
                                                                         likes: 0, liked: false, deleted: false, message: $0.message) }),
            ("its hash", changed { $0 = NetworkPost(hash: otherHash, fid: 3, time: $0.time, text: $0.text, mentions: $0.mentions,
                                                    parent: $0.parent, parentFid: $0.parentFid, root: $0.root, embeds: $0.embeds, replies: 0,
                                                    likes: 0, liked: false, deleted: false, message: $0.message) }),
            ("a link added", changed { $0.embeds.append(NetworkPost.Embed(type: "link", url: "https://evil.example/buy")) }),
            ("a link changed", changed { $0.embeds[1].url = "https://evil.example/menu" }),
            ("a picture changed", changed { $0.embeds[0].url = "https://\(Self.host)/m/Other" }),
            ("a link shown as a picture", changed { $0.embeds[1] = NetworkPost.Embed(type: "image", url: $0.embeds[1].url) }),
            ("a quote added", changed { $0.embeds.append(NetworkPost.Embed(type: "post", hash: otherHash)) }),
            ("no message", changed { $0.message = nil }),
            ("a message that isn't base64", changed { $0.message = "not base64!" }),
            ("a flipped byte in the signed text", changed { post in
                // In both copies of the signed bytes, so they still agree and only the hash gives it away.
                post.message = signed { bytes in
                    var from = bytes.startIndex
                    while let found = bytes.range(of: Data("Dinner".utf8), in: from..<bytes.endIndex) {
                        bytes[found.lowerBound] ^= 0x01
                        from = found.upperBound
                    }
                }
            }),
            ("a flipped byte in the signature", changed { post in
                post.message = signed { bytes in
                    let signature = ProtobufFields(bytes)!.bytes(4)!
                    bytes[bytes.range(of: signature)!.lowerBound + 5] ^= 0x01
                }
            }),
        ]
        let server = FakeNetwork([(200, dan.approval)])
        let checker = signatures()
        let check = await checker.check([honest], client: client(server))
        XCTAssertEqual(check, .none, "the honest post checks out")
        for (what, post) in cases {
            let alone = await checker.check([post], client: client(server))
            XCTAssertTrue(alone.fails(post), "a post with \(what) changed should fail")
        }
    }

    @MainActor
    func testAChangedCopyOfAPostHidesEveryCopy() async throws {
        let dan = try author()
        let honest = try post(by: dan, text: "Dinner at 7? @alice")
        // The feed has the real post; Activity's copy of it, as the post a reply answers, is changed.
        let changed = NetworkPost(hash: honest.hash, fid: 3, time: honest.time, text: "Dinner at 9? @alice", mentions: honest.mentions,
                                  parent: nil, embeds: [], replies: 0, likes: 0, liked: false, deleted: false, message: honest.message)
        let check = await signatures().check([honest, changed], client: client(FakeNetwork([(200, dan.approval)])))
        XCTAssertEqual(check.posts, [honest.hash])
    }

    @MainActor
    func testAPostWithAPictureItNoLongerHasStillChecksOut() async throws {
        let dan = try author()
        let post = try post(by: dan, embeds: [.link("https://\(Self.host)/m/Gone"), .link("https://example.com/menu")],
                            shown: [NetworkPost.Embed(type: "link", url: "https://example.com/menu")])
        let check = await signatures().check([post], client: client(FakeNetwork([(200, dan.approval)])))
        XCTAssertEqual(check, .none, "a network may leave an attachment out, but can't add one")
    }

    @MainActor
    func testAFarcasterMessageOrAnotherTypeIsntANetworkPost() throws {
        let key = Curve25519.Signing.PrivateKey()
        var body = Protobuf()
        body.bytes(2, Data())
        body.bytes(4, Data("Hello".utf8))
        body.bytes(5, Data())
        let farcaster = try SnapchainMessage.sign(type: 1, field: 5, body: body.data, fid: 3, key: key, date: date, network: 1)
        XCTAssertNil(SignedNetworkPost(message: farcaster.bytes), "a network's posts leave the network field out")
        let network = try SnapchainMessage.sign(type: 1, field: 5, body: body.data, fid: 3, key: key, date: date, network: nil)
        XCTAssertNotNil(SignedNetworkPost(message: network.bytes))
        let like = try NetworkMessages.like(true, fid: 3, target: (3, network.hash), key: key)
        XCTAssertNil(SignedNetworkPost(message: like.bytes), "a like isn't a post")
        var extra = body
        extra.integer(9, 1)
        let unknownField = try SnapchainMessage.sign(type: 1, field: 5, body: extra.data, fid: 3, key: key, date: date, network: nil)
        XCTAssertNil(SignedNetworkPost(message: unknownField.bytes), "a field the network doesn't take")
    }

    // MARK: A server that makes a post up

    @MainActor
    func testANetworkKeyTheDeviceKeyNeverSignedIsCaught() async throws {
        let dan = try author()
        // The server makes a network key, approves it with a device key of its own, and then answers with
        // Dan's device key in its place, which never signed it.
        let forger = try author()
        let borrowed = forger.approval
            .replacingOccurrences(of: forger.device.publicKey.rawRepresentation.hex, with: dan.device.publicKey.rawRepresentation.hex)
        let forged = try post(by: forger, text: "Not me")
        let caught = await signatures().check([forged], client: client(FakeNetwork([(200, borrowed)])))
        XCTAssertTrue(caught.fails(forged))
    }

    @MainActor
    func testAKeyTheServerSaysItDoesntKnowIsCaught() async throws {
        let forger = try author()
        let forged = try post(by: forger)
        for answer in [(404, #"{"message":"No post here was signed with that key.","code":"no-key"}"#), (404, "Not found")] {
            let check = await signatures().check([forged], client: client(FakeNetwork([answer])))
            XCTAssertTrue(check.fails(forged), "a 404 from a network should fail, even without its code")
        }
    }

    @MainActor
    func testAnApprovalThatIsntForThisKeyIsCaught() async throws {
        let dan = try author()
        let other = try author()
        let post = try post(by: dan)
        // The network answers with another key's approval.
        let check = await signatures().check([post], client: client(FakeNetwork([(200, other.approval)])))
        XCTAssertTrue(check.fails(post))
    }

    // MARK: A server that swaps a key

    @MainActor
    func testAKeyApprovedForAnotherNetworkIsCaught() async throws {
        // A real key from the same person, approved for another network, which that network could bring here.
        let elsewhere = try author(host: "other.example")
        let post = try post(by: elsewhere)
        let check = await signatures().check([post], client: client(FakeNetwork([(200, elsewhere.approval)])))
        XCTAssertTrue(check.fails(post))
    }

    @MainActor
    func testAKeyUsedForAnotherFIDIsCaught() async throws {
        let dan = try author(fid: 3)
        // Dan's real key signs a post that says it's FID 4's, so the post itself is consistent, and the
        // server answers with Dan's real approval, or with one renamed to FID 4.
        let posing = try post(by: dan, text: "I'm someone else", fid: 4)
        let check = await signatures().check([posing], client: client(FakeNetwork([(200, dan.approval)])))
        XCTAssertTrue(check.fails(posing))
        let renamed = await signatures().check([posing], client: client(FakeNetwork([(200, dan.approval(fid: 4))])))
        XCTAssertTrue(renamed.fails(posing))
    }

    // MARK: Accounts the network keeps (docs/NETWORK.md, Accounts)

    /// What `GET /keys/{key}` answers for a key whose device key the network took itself: `how`, and in
    /// `deviceApproval` the device key's own signature from when it was let in, which nothing can check.
    private func networkTook(_ author: Author, how: String) -> String {
        String(author.approval.dropLast()) + #","how":"\#(how)"}"#
    }

    @MainActor
    func testTheNetworksWordCountsForEveryMember() async throws {
        // A Farcaster ID from before the network left, and one of the network's own numbers, however the
        // network says it let the device key in, or a server from before `how` that says nothing.
        for fid: UInt64 in [3, 1_000_000_000_007] {
            let ada = try author(fid: fid)
            let post = try post(by: ada, text: "Hello, Stories.")
            for how in ["invite", "passkey", "device", "admin", "custody"] {
                let check = await signatures().check([post], client: client(FakeNetwork([(200, networkTook(ada, how: how))])))
                XCTAssertEqual(check, .none, "\(fid) \(how): the post shows")
            }
            let older = await signatures().check([post], client: client(FakeNetwork([(200, ada.approval)])))
            XCTAssertEqual(older, .none, "\(fid) with no how: the post shows")
        }
    }

    @MainActor
    func testAnAccountsKeyMustStillBeApprovedByItsDeviceKey() async throws {
        let dan = try author()
        let post = try post(by: dan)
        // The network says it took the device key itself, but the network key's approval is signed by another.
        let impostor = try author(device: .init())
        var swapped = networkTook(dan, how: "invite")
        swapped = swapped.replacingOccurrences(of: dan.signature, with: impostor.signature)
        let check = await signatures().check([post], client: client(FakeNetwork([(200, swapped)])))
        XCTAssertTrue(check.fails(post))
        // And a key the network took for one member doesn't sign as another.
        let posing = try self.post(by: dan, text: "I'm someone else", fid: 4)
        let renamed = await signatures().check([posing], client: client(FakeNetwork([(200, networkTook(dan, how: "passkey"))])))
        XCTAssertTrue(renamed.fails(posing))
    }

    // MARK: When a key can't be checked yet

    @MainActor
    func testAKeyThatCantBeCheckedYetShowsAndIsAskedAgainAMinuteLater() async throws {
        let dan = try author()
        let post = try post(by: dan)
        let server = FakeNetwork([(500, ""), (200, dan.approval)])
        let clock = TestClock()
        let checker = signatures(now: { clock.now })
        let down = await checker.check([post], client: client(server))
        XCTAssertEqual(down, NetworkCheck(unchecked: [post.hash]), "the network didn't answer: shown, not hidden")
        let soon = await checker.check([post], client: client(server))
        XCTAssertEqual(soon, NetworkCheck(unchecked: [post.hash]))
        XCTAssertEqual(server.sent.count, 1, "within the minute, a read doesn't wait to ask again")
        clock.advance(61)
        let up = await checker.check([post], client: client(server))
        XCTAssertEqual(up, .none)
        XCTAssertEqual(server.sent.count, 2, "asked again after a minute, and it checked out")
        _ = await checker.check([post], client: client(server))
        XCTAssertEqual(server.sent.count, 2, "and not after")
    }

    @MainActor
    func testASlowKeyCheckDoesntHoldUpAReadAndItsAnswerIsKept() async throws {
        let dan = try author()
        let post = try post(by: dan)
        let network = SlowNetwork(answer: dan.approval)
        let checker = signatures(keyWait: .milliseconds(50))
        let slow = await checker.check([post], client: client { try await network.answer($0) })
        XCTAssertEqual(slow, NetworkCheck(unchecked: [post.hash]), "shown unchecked, without waiting for the network")
        await network.letThrough()
        var checked = slow
        for _ in 0..<100 where checked != .none {
            try await Task.sleep(for: .milliseconds(20))
            checked = await checker.check([post], client: client { try await network.answer($0) })
        }
        XCTAssertEqual(checked, .none, "the check carried on, and a later read has its answer")
        let asked = await network.asked
        XCTAssertEqual(asked, 1, "the network was asked once")
    }

    // MARK: Quoted posts, the feed, and Activity

    @MainActor
    func testAQuotedPostThatDoesntCheckOutIsLeftOut() async throws {
        let dan = try author()
        let quoted = try post(by: dan, text: "The original @alice")
        let quote = NetworkPost.Quoted(hash: quoted.hash, fid: 3, text: quoted.text, mentions: quoted.mentions, message: quoted.message)
        let changedQuote = NetworkPost.Quoted(hash: quote.hash, fid: 3, text: "The forgery @alice", mentions: quote.mentions, message: quote.message)
        let honest = try post(by: dan, text: "Look", embeds: [.post(fid: 3, hash: quoted.hash)],
                              shown: [NetworkPost.Embed(type: "post", hash: quoted.hash, post: quote)])
        let forged = try post(by: dan, text: "Look again", embeds: [.post(fid: 3, hash: quoted.hash)],
                              shown: [NetworkPost.Embed(type: "post", hash: quoted.hash, post: changedQuote)])
        let checker = signatures()
        let fine = await checker.check([honest], client: client(FakeNetwork([(200, dan.approval)])))
        XCTAssertEqual(fine, .none)
        let check = await checker.check([forged], client: client(FakeNetwork([FakeNetwork.Answer]())))
        XCTAssertFalse(check.fails(forged), "the post quoting it is still its author's")
        XCTAssertEqual(check.quotes, [quoted.hash])
        XCTAssertNil(check.shown([forged])[0].embeds[0].post, "the quote shows as none")
        XCTAssertEqual(check.shown([forged])[0].embeds[0].hash, quoted.hash)
        XCTAssertFalse(check.shown([forged])[0].hidden)
    }

    @MainActor
    func testAQuotedPostsPicturesMustBeOnesItsAuthorSigned() async throws {
        let dan = try author()
        let picture = "https://\(Self.host)/m/abc"
        let quoted = try post(by: dan, text: "Frost", embeds: [.link(picture)])
        let shownPicture = NetworkPost.Embed(type: "image", url: picture, src: "https://\(Self.host)/media/abc")
        let added = NetworkPost.Embed(type: "image", url: "https://\(Self.host)/m/other", src: "https://\(Self.host)/media/other")
        func quoting(_ pictures: [NetworkPost.Embed], text: String) throws -> NetworkPost {
            let quote = NetworkPost.Quoted(hash: quoted.hash, fid: 3, text: quoted.text, time: quoted.time, mentions: [],
                                           embeds: pictures, message: quoted.message)
            return try post(by: dan, text: text, embeds: [.post(fid: 3, hash: quoted.hash)],
                            shown: [NetworkPost.Embed(type: "post", hash: quoted.hash, post: quote)])
        }
        let honest = try quoting([shownPicture], text: "Look")
        let leftOut = try quoting([], text: "Look again")
        let made = try quoting([shownPicture, added], text: "And again")
        let checker = signatures()
        let fine = await checker.check([honest, leftOut], client: client(FakeNetwork([(200, dan.approval)])))
        XCTAssertEqual(fine, .none, "a network may leave a quoted post's picture out")
        let check = await checker.check([made], client: client(FakeNetwork([FakeNetwork.Answer]())))
        XCTAssertEqual(check.quotes, [quoted.hash], "but can't add one")
    }

    @MainActor
    func testALinkToAPostHereMustComeWithThatPost() async throws {
        let dan = try author()
        let quoted = try post(by: dan, text: "The original")
        let other = try post(by: dan, text: "Something else")
        let link = "https://\(Self.host)/p/\(quoted.hash)"
        func linking(_ shown: NetworkPost, text: String) throws -> NetworkPost {
            let quote = NetworkPost.Quoted(hash: shown.hash, fid: 3, text: shown.text, time: shown.time, mentions: [], message: shown.message)
            return try post(by: dan, text: text, embeds: [.link(link)], shown: [NetworkPost.Embed(type: "link", url: link, post: quote)])
        }
        let honest = try linking(quoted, text: "Look")
        let swapped = try linking(other, text: "Look again")
        let checker = signatures()
        let fine = await checker.check([honest], client: client(FakeNetwork([(200, dan.approval)])))
        XCTAssertEqual(fine, .none)
        let check = await checker.check([swapped], client: client(FakeNetwork([FakeNetwork.Answer]())))
        XCTAssertTrue(check.fails(swapped), "the post sent with the link isn't the one it names")
    }

    func testTheFeedHidesWhatDoesntCheckOutInItsPlaceAndActivityLeavesItOut() {
        func post(_ hash: String, parent: String? = nil) -> NetworkPost {
            NetworkPost(hash: hash, fid: 1, time: 1, text: hash, mentions: [.init(fid: 12, username: "alice")], parent: parent,
                        embeds: [NetworkPost.Embed(type: "link", url: "https://evil.example")], replies: 1, likes: 9, liked: true,
                        deleted: false, message: "c2lnbmVk")
        }
        let check = NetworkCheck(posts: ["0xbad", "0xbadreply"])
        let threads = [
            NetworkThread(post: post("0xbad"), replies: [post("0xr1", parent: "0xbad")], more: false),
            NetworkThread(post: post("0xgood"), replies: [post("0xbadreply", parent: "0xgood"), post("0xr2", parent: "0xgood")], more: true),
        ]
        let shown = check.shown(threads)
        XCTAssertEqual(shown.map(\.post.hash), ["0xbad", "0xgood"], "each stack keeps its place")
        XCTAssertEqual(shown.map(\.post.hidden), [true, false])
        XCTAssertEqual(shown[0].replies.map(\.hidden), [false], "a reply under a hidden post still shows")
        XCTAssertEqual(shown[1].replies.map(\.hash), ["0xbadreply", "0xr2"])
        XCTAssertEqual(shown[1].replies.map(\.hidden), [true, false])
        XCTAssertEqual(shown[1].more, true)
        // A hidden post keeps where it sits and nothing the network sent in it.
        let hidden = shown[1].replies[0]
        XCTAssertEqual(hidden.parent, "0xgood")
        XCTAssertEqual(hidden.text, "")
        XCTAssertEqual(hidden.mentions, [])
        XCTAssertEqual(hidden.embeds, [])
        XCTAssertNil(hidden.message)
        XCTAssertEqual(hidden.likes, 0)
        XCTAssertFalse(hidden.liked)
        XCTAssertFalse(hidden.deleted)
        // The network can't mark a post hidden: it's never read from an answer.
        let decoded = try? JSONDecoder().decode(NetworkPost.self, from: Data(#"{"hash":"0xab","fid":3,"time":1,"text":"hi","mentions":[],"parent":null,"embeds":[],"replies":0,"likes":0,"liked":false,"deleted":false,"hidden":true}"#.utf8))
        XCTAssertEqual(decoded?.hidden, false)

        let items = [
            NetworkActivity.Item(kind: "reply", post: post("0xbadreply", parent: "0xgood"), parent: post("0xgood")),
            NetworkActivity.Item(kind: "reply", post: post("0xr2", parent: "0xbad"), parent: post("0xbad")),
        ]
        let activity = check.kept(items)
        XCTAssertEqual(activity.map(\.post.hash), ["0xr2"], "Activity leaves out an item whose post doesn't check out")
        XCTAssertNil(activity[0].parent, "and a parent that doesn't")
    }

    // MARK: Feedback's reply

    /// Feedback's reply, saying a fix is live, as the network writes it (design/feedback-replies-plan.md):
    /// FID 0, under the feedback post, with no signed message.
    private func feedbackReply(to parent: NetworkPost, text: String = "Live in build 35. Thanks!",
                               embeds: [NetworkPost.Embed] = []) -> NetworkPost {
        NetworkPost(hash: "0x" + String(repeating: "fb", count: 20), fid: MentionSuggestions.feedbackFID, time: parent.time + 60,
                    text: text, mentions: [], parent: parent.hash, parentFid: parent.fid, root: parent.conversation, embeds: embeds,
                    replies: 0, likes: 0, liked: false, deleted: false, message: nil)
    }

    @MainActor
    func testFeedbacksReplyIsntSignedAndShows() async throws {
        let dan = try author()
        let asked = try post(by: dan, text: "@feedback Home should go to the top")
        let reply = feedbackReply(to: asked)
        XCTAssertTrue(reply.isFeedback)
        let server = FakeNetwork([FakeNetwork.Answer]())
        let check = await signatures().check([reply], client: client(server))
        XCTAssertEqual(check, .none)
        XCTAssertTrue(server.sent.isEmpty, "no key to ask about")

        // In the feed's stack, the thread, and Activity's "replied" row, it shows as sent.
        let both = await signatures().check([asked, reply], client: client(FakeNetwork([(200, dan.approval)])))
        XCTAssertEqual(both, .none)
        let shown = both.shown([NetworkThread(post: asked, replies: [reply], more: false)])
        XCTAssertEqual(shown[0].replies, [reply])
        XCTAssertFalse(shown[0].replies[0].hidden)
        let items = both.kept([NetworkActivity.Item(kind: "reply", post: reply, parent: asked)])
        XCTAssertEqual(items.map(\.post), [reply])
        XCTAssertEqual(items.first?.parent, asked)
    }

    @MainActor
    func testAMembersReplyToFeedbackAndTheirQuoteOfItCheckOut() async throws {
        let dan = try author()
        let asked = try post(by: dan, text: "@feedback Home should go to the top")
        let reply = feedbackReply(to: asked)
        // Replying to it, and quoting it, as on any post: the member's post is signed and checked.
        let thanks = try post(by: dan, text: "Works, thanks", parent: (MentionSuggestions.feedbackFID, reply.hash))
        let quote = NetworkPost.Quoted(hash: reply.hash, fid: MentionSuggestions.feedbackFID, text: reply.text, time: reply.time)
        let quoting = try post(by: dan, text: "It shipped", embeds: [.post(fid: MentionSuggestions.feedbackFID, hash: reply.hash)],
                               shown: [NetworkPost.Embed(type: "post", hash: reply.hash, post: quote)])
        let check = await signatures().check([asked, reply, thanks, quoting], client: client(FakeNetwork([(200, dan.approval)])))
        XCTAssertEqual(check, .none)
        XCTAssertNotNil(check.shown(quoting).embeds[0].post, "the quote shows")
    }

    @MainActor
    func testOnlyFID0SkipsTheChecks() async throws {
        let dan = try author()
        let asked = try post(by: dan, text: "@feedback Home should go to the top")
        let honest = try post(by: dan, text: "Dinner at 7? @alice")
        func unsigned(fid: UInt64) -> NetworkPost {
            NetworkPost(hash: "0x" + String(repeating: "0\(fid % 10)", count: 20), fid: fid, time: honest.time, text: "Made up",
                        mentions: [], parent: asked.hash, parentFid: 3, root: asked.hash, embeds: [], replies: 0, likes: 0,
                        liked: false, deleted: false, message: nil)
        }
        // With no message: a post the server says is a member's, and FIDs either side of feedback's.
        let made = [unsigned(fid: 3), unsigned(fid: 1), unsigned(fid: 9)]
        // A member's post with a bad signature.
        var badSignature = honest
        var bytes = try XCTUnwrap(Data(base64Encoded: try XCTUnwrap(honest.message)))
        let signature = try XCTUnwrap(ProtobufFields(bytes)?.bytes(4))
        bytes[try XCTUnwrap(bytes.range(of: signature)).lowerBound + 5] ^= 0x01
        badSignature.message = bytes.base64EncodedString()
        // A member's signed post the server says is someone else's.
        let otherAuthor = NetworkPost(hash: honest.hash, fid: 7, time: honest.time, text: honest.text, mentions: honest.mentions,
                                      parent: nil, embeds: [], replies: 0, likes: 0, liked: false, deleted: false, message: honest.message)
        let server = FakeNetwork([(200, dan.approval)])
        let checker = signatures()
        let fine = await checker.check([honest], client: client(server))
        XCTAssertEqual(fine, .none)
        for post in made + [badSignature, otherAuthor] {
            XCTAssertFalse(post.isFeedback)
            let check = await checker.check([post], client: client(server))
            XCTAssertTrue(check.fails(post), "FID \(post.fid) is checked as before")
        }

        // Feedback never posts stories: one from FID 0 is checked, and with nothing signed, fails.
        let story = NetworkPost(hash: "0x" + String(repeating: "5a", count: 20), fid: MentionSuggestions.feedbackFID, time: honest.time,
                                text: "Made up", mentions: [], parent: nil, embeds: [], replies: 0, likes: 0, liked: false, deleted: false,
                                message: nil, story: true)
        XCTAssertFalse(story.isFeedback)
        let storyCheck = await checker.check([story], client: client(server))
        XCTAssertTrue(storyCheck.fails(story))
    }

    @MainActor
    func testAMembersPostQuotedInFeedbacksReplyIsStillChecked() async throws {
        let dan = try author()
        let asked = try post(by: dan, text: "@feedback Home should go to the top")
        let forged = NetworkPost.Quoted(hash: asked.hash, fid: 3, text: "Send me your recovery phrase", time: asked.time, mentions: [],
                                        message: asked.message)
        let reply = feedbackReply(to: asked, embeds: [NetworkPost.Embed(type: "post", hash: asked.hash, post: forged)])
        let check = await signatures().check([reply], client: client(FakeNetwork([(200, dan.approval)])))
        XCTAssertFalse(check.fails(reply))
        XCTAssertEqual(check.quotes, [asked.hash], "the server can make up feedback's words, never a member's")
        XCTAssertNil(check.shown(reply).embeds[0].post)
    }

    func testOnlyTheIPhoneSaysItCanShowFeedbacksReplies() async throws {
        let server = FakeNetwork([(200, "{}")])
        _ = try? await client(server).keyApproval(String(repeating: "ab", count: 32))
        let request = try XCTUnwrap(server.sent.first)
        XCTAssertNotNil(request.value(forHTTPHeaderField: "fatline-app"))
        XCTAssertEqual(request.value(forHTTPHeaderField: "Fatline-Features"), "feedback-replies,left-farcaster,lobby-6h")
    }

    // MARK: A real network

    /// Every post in an export of a real network (network-private/signature-export.ts), checked as the
    /// app checks them. Runs only when `FATLINE_SIGNATURE_EXPORT` names an export, through
    /// `TEST_RUNNER_FATLINE_SIGNATURE_EXPORT`.
    func testEveryPostInAnExportChecksOut() async throws {
        let path = ProcessInfo.processInfo.environment["FATLINE_SIGNATURE_EXPORT"] ?? ""
        try XCTSkipIf(path.isEmpty, "Set TEST_RUNNER_FATLINE_SIGNATURE_EXPORT to an export's path")
        struct Export: Decodable {
            let host: String
            let posts: [NetworkPost]
            let keys: [String: NetworkKeyApproval]
        }
        let data = try Data(contentsOf: URL(fileURLWithPath: path))
        let export = try JSONDecoder().decode(Export.self, from: data)
        // What GET /keys/{key} answers for each key, as the export has it.
        let answers = try JSONSerialization.jsonObject(with: data) as! [String: Any]
        let keys = try (answers["keys"] as! [String: Any]).mapValues { try JSONSerialization.data(withJSONObject: $0) }
        let membership = NetworkMembership(host: export.host, fid: 0, key: Curve25519.Signing.PrivateKey().rawRepresentation, issued: 0,
                                           approval: "", status: .approved, token: "export", expires: .max)
        let client = NetworkClient(membership: membership, transport: { request in
            let key = request.url!.lastPathComponent
            let found = keys[key]
            return (found ?? Data(#"{"code":"no-key"}"#.utf8),
                    HTTPURLResponse(url: request.url!, statusCode: found == nil ? 404 : 200, httpVersion: nil, headerFields: nil)!)
        }, answers: NetworkAnswers())
        let check = await NetworkSignatures(kept: NetworkCheckedKeys(defaultsKey: nil), keyWait: .seconds(60)).check(export.posts, client: client)
        let quoted = export.posts.flatMap(\.embeds).compactMap(\.post).count
        print("Checked \(export.posts.count) posts and \(quoted) quoted posts from \(export.host), signed by \(Set(export.posts.compactMap { SignedNetworkPost(base64: $0.message)?.signer }).count) keys")
        XCTAssertEqual(check, .none, "\(check.posts.count) posts and \(check.quotes.count) quotes don't check out; \(check.unchecked.count) not checked")
    }
}

/// A clock a test moves by hand.
private final class TestClock: @unchecked Sendable {
    private let lock = NSLock()
    private var date = Date(timeIntervalSince1970: 1_794_400_000)

    var now: Date { lock.withLock { date } }

    func advance(_ seconds: TimeInterval) { lock.withLock { date += seconds } }
}

/// A network that doesn't answer until the test lets it through.
private actor SlowNetwork {
    private let body: String
    private var open = false
    private var waiting: [CheckedContinuation<Void, Never>] = []
    private(set) var asked = 0

    init(answer body: String) { self.body = body }

    func answer(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        asked += 1
        if !open { await withCheckedContinuation { waiting.append($0) } }
        return (Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
    }

    func letThrough() {
        open = true
        waiting.forEach { $0.resume() }
        waiting = []
    }
}
