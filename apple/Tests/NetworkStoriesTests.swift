import CryptoKit
import XCTest
@testable import Fatline

/// Stories v1 (design/stories-plan.md): what the app reads from a network that takes them, the row's
/// order, and that a story is signed as one and can't be passed off as a post, or a post as one.
final class NetworkStoriesTests: XCTestCase {
    private static let host = "pine.example"
    private static let you = #"{"fid":3,"username":"dwr","displayName":"Dan","bio":"","role":"member","joined":1,"muted":false}"#
    private let now: Int64 = 1_794_400_000

    private func client(_ server: FakeNetwork) -> NetworkClient {
        let membership = NetworkMembership(host: Self.host, fid: 3, key: Curve25519.Signing.PrivateKey().rawRepresentation, issued: 0,
                                           approval: "", status: .approved, token: "token-1", expires: .max)
        return NetworkClient(membership: membership, transport: server.transport, retryDelay: .zero, answers: NetworkAnswers())
    }

    private func storyJSON(_ hash: String, fid: Int, time: Int64, text: String = "Tables are up.", seen: Bool = false,
                           story: Bool = true, views: Int? = nil) -> String {
        let extra = views.map { #","views":\#($0)"# } ?? ""
        return #"{"hash":"\#(hash)","fid":\#(fid),"time":\#(time),"parent":null,"parentFid":null,"root":null,"replies":0,"text":"\#(text)","mentions":[],"embeds":[],"likes":0,"liked":false,"deleted":false,"story":\#(story),"seen":\#(seen)\#(extra)}"#
    }

    private func person(_ fid: UInt64, newest: Int64, seen: [Bool]) -> NetworkStoryPerson {
        NetworkStoryPerson(fid: fid, username: "m\(fid)", stories: seen.enumerated().map { at, watched in
            var story = NetworkPost(hash: "0x\(fid)\(at)", fid: fid, time: newest - Int64(seen.count - 1 - at) * 60, text: "Hi",
                                    mentions: [], parent: nil, embeds: [], replies: 0, likes: 0, liked: false, deleted: false)
            story.story = true
            story.seen = watched
            return story
        })
    }

    // MARK: Reading

    func testTheNetworkSaysWhetherItTakesStories() throws {
        let on = try JSONDecoder().decode(NetworkInfo.self, from: Data(#"{"name":"Stories","stories":true,"you":\#(Self.you)}"#.utf8))
        XCTAssertEqual(on.stories, true)
        let off = try JSONDecoder().decode(NetworkInfo.self, from: Data(#"{"name":"37 Club","you":\#(Self.you)}"#.utf8))
        XCTAssertNil(off.stories, "every other network leaves it out")
    }

    func testStoriesAreReadByPersonAndAnUnchangedReadComesFromTheKeptCopy() async throws {
        let body = #"{"people":[{"fid":3,"username":"dwr","avatar":null,"stories":[\#(storyJSON("0xa", fid: 3, time: now, seen: true, views: 2))]},{"fid":7,"username":"helen","avatar":"https://pine.example/media/h/thumb","stories":[\#(storyJSON("0xb", fid: 7, time: now - 60)),\#(storyJSON("0xc", fid: 7, time: now, text: "Bring a bag."))]}]}"#
        let server = FakeNetwork([.init(body: body, etag: "\"s1\""), .init(status: 304)])
        let client = client(server)
        let people = try await client.stories()
        XCTAssertEqual(server.sent.first?.url?.absoluteString, "https://pine.example/api/v1/stories")
        XCTAssertEqual(people.map(\.fid), [3, 7])
        XCTAssertEqual(people[0].stories.first?.views, 2)
        XCTAssertEqual(people[1].stories.map(\.text), ["Tables are up.", "Bring a bag."])
        XCTAssertTrue(people[1].stories.allSatisfy { $0.isStory && !$0.isSeen })
        XCTAssertEqual(people[1].avatar, "https://pine.example/media/h/thumb")

        let again = try await client.stories()
        XCTAssertEqual(server.sent[1].value(forHTTPHeaderField: "if-none-match"), "\"s1\"")
        XCTAssertEqual(again, people)
    }

    func testAPersonsPostsThatArentStoriesOrArentTheirsAreLeftOut() async throws {
        let body = #"{"people":[{"fid":7,"username":"helen","stories":[\#(storyJSON("0xb", fid: 7, time: now, story: false)),\#(storyJSON("0xc", fid: 8, time: now)),\#(storyJSON("0xd", fid: 7, time: now))]},{"fid":9,"username":"theo","stories":[\#(storyJSON("0xe", fid: 9, time: now, story: false))]}]}"#
        let people = try await client(FakeNetwork([(200, body)])).stories()
        XCTAssertEqual(people.map(\.fid), [7], "someone left with none is dropped")
        XCTAssertEqual(people.first?.stories.map(\.hash), ["0xd"])
    }

    func testWatchingAndWhoWatched() async throws {
        let views = #"{"viewers":[{"fid":7,"username":"helen","avatar":null,"time":1794400100,"liked":true},{"fid":8,"username":"theo","time":1794400050,"liked":false}],"count":2}"#
        let server = FakeNetwork([(204, ""), (200, views)])
        let client = client(server)
        try await client.markSeen("0xabc")
        XCTAssertEqual(server.sent[0].httpMethod, "POST")
        XCTAssertEqual(server.sent[0].url?.path(), "/api/v1/stories/0xabc/seen")
        let read = try await client.views(of: "0xabc")
        XCTAssertEqual(server.sent[1].url?.path(), "/api/v1/stories/0xabc/views")
        XCTAssertEqual(read.count, 2)
        XCTAssertEqual(read.viewers.map(\.username), ["helen", "theo"])
        XCTAssertEqual(read.viewers.map(\.liked), [true, false])
    }

    // MARK: The row

    func testTheRowIsYouThenUnseenByNewestThenSeen() {
        let people = [
            person(5, newest: now - 300, seen: [true]),
            person(6, newest: now - 100, seen: [true, false]),
            person(3, newest: now - 500, seen: [true]),
            person(7, newest: now - 50, seen: [true]),
            person(8, newest: now - 200, seen: [false]),
        ]
        XCTAssertEqual(NetworkStories.ordered(people, you: 3).map(\.fid), [3, 6, 8, 7, 5])
        XCTAssertEqual(NetworkStories.ordered(people, you: 4).map(\.fid), [6, 8, 7, 5, 3], "with none of yours, nobody comes first")
    }

    func testWatchingHereMovesSomeoneAmongTheSeenBeforeTheNetworkSays() {
        let people = [person(6, newest: now - 100, seen: [false]), person(7, newest: now - 50, seen: [true])]
        XCTAssertEqual(NetworkStories.ordered(people, you: 3).map(\.fid), [6, 7])
        let watched = NetworkStories.ordered(people, you: 3, seen: ["0x60"])
        XCTAssertEqual(watched.map(\.fid), [7, 6])
        XCTAssertTrue(watched[1].stories[0].isSeen)
    }

    func testWatchingStartsAtTheFirstStoryYouHaventSeen() {
        XCTAssertEqual(NetworkStories.start(of: person(6, newest: now, seen: [true, true, false, false])), 2)
        XCTAssertEqual(NetworkStories.start(of: person(6, newest: now, seen: [true, true])), 0, "all seen: from the first")
    }

    func testYourStoriesLightUntilYouWatchThemHere() {
        // The network sends your own as seen; here they're new until watched on this iPhone.
        let people = [person(3, newest: now, seen: [true, true, true]), person(7, newest: now, seen: [true])]
        let marked = NetworkStories.markingYours(people, you: 3, watched: ["0x30", "0x31"])
        XCTAssertEqual(marked[0].stories.map(\.isSeen), [true, true, false], "the one you just shared is new")
        XCTAssertTrue(marked[0].hasUnseen, "so your ring lights")
        XCTAssertEqual(NetworkStories.start(of: marked[0]), 2, "and opens on it, not your oldest")
        XCTAssertEqual(marked[1], people[1], "nobody else's change")
        let all = NetworkStories.markingYours(people, you: 3, watched: ["0x30", "0x31", "0x32"])
        XCTAssertFalse(all[0].hasUnseen, "watched them all: a hairline again")
        XCTAssertEqual(NetworkStories.markingYours(people, you: nil, watched: []), people, "signed out: as the network sent them")
    }

    func testYourWatchedStoriesAreKeptWhileTheyreLive() {
        let watched = ["0xa": now - NetworkStories.lifetime + 60, "0xb": now - NetworkStories.lifetime]
        XCTAssertEqual(NetworkStories.keptWatched(watched, at: now), ["0xa": now - NetworkStories.lifetime + 60])
    }

    func testAStoryEnds24HoursAfterItsTime() {
        let people = [person(6, newest: now, seen: [false, false]), person(7, newest: now - NetworkStories.lifetime, seen: [false])]
        let live = NetworkStories.live(people, at: now + 30)
        XCTAssertEqual(live.map(\.fid), [6], "someone whose stories all ended leaves the row")
        XCTAssertEqual(live[0].stories.count, 2)
        XCTAssertEqual(NetworkStories.live(people, at: now + NetworkStories.lifetime - 30)[0].stories.count, 1)
    }

    func testAStorysTextIsOneLineOf140Characters() {
        XCTAssertEqual(NetworkStories.text("  Bring a bag.  "), "Bring a bag.")
        XCTAssertNil(NetworkStories.text("Two\nlines"))
        XCTAssertNotNil(NetworkStories.text(String(repeating: "é", count: 140)))
        XCTAssertNil(NetworkStories.text(String(repeating: "a", count: 141)))
    }

    // MARK: Signing

    func testAStoryIsSignedAsOneAndChecksOut() throws {
        let key = Curve25519.Signing.PrivateKey()
        let image = "https://\(Self.host)/m/Ab9_-x"
        let message = try NetworkMessages.story(fid: 3, text: "Tables are up.", image: image, key: key,
                                                date: Date(timeIntervalSince1970: TimeInterval(now)))
        let signed = try XCTUnwrap(SignedNetworkPost(message: message.bytes))
        XCTAssertTrue(signed.story)
        XCTAssertEqual(String(decoding: signed.text, as: UTF8.self), "Tables are up.")
        XCTAssertEqual(signed.embeds, [.url(image)])
        XCTAssertNil(signed.parent)

        var shown = NetworkPost(hash: message.hash, fid: 3, time: now, text: "Tables are up.", mentions: [], parent: nil,
                                embeds: [NetworkPost.Embed(type: "image", url: image)], replies: 0, likes: 0, liked: false, deleted: false,
                                message: message.bytes.base64EncodedString())
        XCTAssertFalse(shown.says(signed, host: Self.host), "a story the network shows as a post doesn't check out")
        shown.story = true
        XCTAssertTrue(shown.says(signed, host: Self.host))

        // A picture alone, and a line alone.
        XCTAssertNotNil(try NetworkMessages.story(fid: 3, text: "", image: image, key: key))
        XCTAssertNotNil(try NetworkMessages.story(fid: 3, text: "Bring a bag.", image: nil, key: key))
        XCTAssertThrowsError(try NetworkMessages.story(fid: 3, text: "  ", image: nil, key: key), "nothing to show")
        XCTAssertThrowsError(try NetworkMessages.story(fid: 3, text: "Two\nlines", image: nil, key: key))
    }

    func testAPostIsntAStoryAndAnyOtherParentURLIsRefused() throws {
        let key = Curve25519.Signing.PrivateKey()
        let post = try NetworkMessages.post(fid: 3, text: "Hello", handles: [:], key: key)
        let signed = try XCTUnwrap(SignedNetworkPost(message: post.bytes))
        XCTAssertFalse(signed.story)
        var shown = NetworkPost(hash: post.hash, fid: 3, time: signed.time, text: "Hello", mentions: [], parent: nil, embeds: [],
                                replies: 0, likes: 0, liked: false, deleted: false, message: post.bytes.base64EncodedString())
        XCTAssertTrue(shown.says(signed, host: Self.host))
        shown.story = true
        XCTAssertFalse(shown.says(signed, host: Self.host), "a post the network passes off as a story doesn't check out")

        func sign(_ build: (inout Protobuf) -> Void) throws -> SignedNetworkPost? {
            var body = Protobuf()
            build(&body)
            return SignedNetworkPost(message: try SnapchainMessage.sign(type: 1, field: 5, body: body.data, fid: 3, key: key, network: nil).bytes)
        }
        XCTAssertNil(try sign { $0.bytes(4, Data("Hi".utf8)); $0.bytes(7, Data("https://example.com/channel".utf8)) },
                     "a channel's parent_url isn't a story")
        XCTAssertNil(try sign { $0.bytes(4, Data("Hi".utf8)); $0.bytes(7, Data("fatline:story ".utf8)) })
        XCTAssertNil(try sign { body in
            var fids = Protobuf()
            fids.packed(12)
            var positions = Protobuf()
            positions.packed(0)
            body.bytes(2, fids.data)
            body.bytes(4, Data("Hi".utf8))
            body.bytes(5, positions.data)
            body.bytes(7, Data(NetworkStories.mark.utf8))
        }, "a story mentions nobody")
        XCTAssertNil(try sign { body in
            var image = Protobuf()
            image.bytes(1, Data("https://pine.example/m/a".utf8))
            body.bytes(6, image.data)
            body.bytes(6, image.data)
            body.bytes(7, Data(NetworkStories.mark.utf8))
        }, "a story has one picture at most")
        XCTAssertNotNil(try sign { $0.bytes(4, Data("Hi".utf8)); $0.bytes(7, Data(NetworkStories.mark.utf8)) })
    }

    func testAReplyToAStoryChecksOutOnlyAgainstTheStoryItQuotes() throws {
        let key = Curve25519.Signing.PrivateKey()
        let story = "0x" + String(repeating: "ab", count: 20)
        let message = try NetworkMessages.post(fid: 3, text: "Best commute in the city.", handles: [:],
                                               embeds: [.post(fid: 7, hash: story)], key: key)
        let signed = try XCTUnwrap(SignedNetworkPost(message: message.bytes))
        var shown = NetworkPost(hash: message.hash, fid: 3, time: signed.time, text: "Best commute in the city.", mentions: [],
                                parent: nil, embeds: [], replies: 0, likes: 0, liked: false, deleted: false,
                                message: message.bytes.base64EncodedString())
        XCTAssertTrue(shown.says(signed, host: Self.host), "without its mark, as an older app reads it: the story is left out, not added")
        shown.storyReply = .init(fid: 7, hash: story.uppercased().replacingOccurrences(of: "0X", with: "0x"))
        XCTAssertTrue(shown.says(signed, host: Self.host))
        shown.storyReply = .init(fid: 8, hash: story)
        XCTAssertFalse(shown.says(signed, host: Self.host), "someone else's story")
        shown.storyReply = .init(fid: 7, hash: "0x" + String(repeating: "cd", count: 20))
        XCTAssertFalse(shown.says(signed, host: Self.host), "another story")

        let plain = try NetworkMessages.post(fid: 3, text: "Hello", handles: [:], key: key)
        var marked = NetworkPost(hash: plain.hash, fid: 3, time: signed.time, text: "Hello", mentions: [], parent: nil, embeds: [],
                                 replies: 0, likes: 0, liked: false, deleted: false, message: plain.bytes.base64EncodedString())
        marked.storyReply = .init(fid: 7, hash: story)
        XCTAssertFalse(marked.says(try XCTUnwrap(SignedNetworkPost(message: plain.bytes)), host: Self.host),
                       "a network can't put a post under a story")
    }

    // MARK: Activity

    func testAReplyToYourStoryComesWithStoriesAndKeepsItsMark() async throws {
        let story = storyJSON("0xs", fid: 3, time: now, seen: true)
        let reply = #"{"hash":"0xr","fid":7,"time":\#(now + 60),"parent":null,"parentFid":null,"root":null,"replies":0,"text":"Saving me a plant?","mentions":[],"embeds":[],"likes":0,"liked":false,"deleted":false,"storyReply":{"fid":3,"hash":"0xs"}}"#
        let item = #"{"kind":"storyReply","post":\#(reply),"parent":\#(story)}"#
        let page = #"{"items":[\#(item)],"next":null}"#
        let server = FakeNetwork([(200, page), (200, page)])
        let client = client(server)
        let items = try await client.activity(stories: true)
        XCTAssertEqual(server.sent[0].url?.query(), "storyreplies=1")
        XCTAssertEqual(items.count, 1)
        XCTAssertTrue(items[0].isStoryReply)
        XCTAssertEqual(items[0].post.storyReply, .init(fid: 3, hash: "0xs"))
        XCTAssertEqual(NetworkActivityList.action(items[0]), " replied to your story")

        let without = try await client.activity()
        XCTAssertNil(server.sent[1].url?.query())
        XCTAssertTrue(without.isEmpty, "a network that sent one anyway: it's left out")
    }

    func testALikeOnYourStoryComesOnlyWhenAskedFor() async throws {
        let story = storyJSON("0xs", fid: 3, time: now, seen: true)
        let like = #"{"kind":"like","post":\#(story),"parent":null,"likers":[{"fid":7,"username":"helen"}],"count":1,"time":\#(now + 60)}"#
        let page = #"{"items":[\#(like)],"next":null}"#
        let server = FakeNetwork([(200, page), (200, page)])
        let client = client(server)
        let items = try await client.activity(likes: true, quotes: true, stories: true)
        XCTAssertEqual(server.sent[0].url?.query(), "likes=1&quotes=1&stories=1&storyreplies=1")
        XCTAssertEqual(items.count, 1)
        XCTAssertTrue(items[0].post.isStory)
        XCTAssertEqual(NetworkLikeRow.header(names: ["helen"], count: 1, reply: false, story: true).map(\.text).joined(),
                       "helen liked your story")

        let without = try await client.activity(likes: true, quotes: true)
        XCTAssertEqual(server.sent[1].url?.query(), "likes=1&quotes=1")
        XCTAssertTrue(without.isEmpty, "a network that sent one anyway: it's left out")
    }
}

extension NetworkStoriesTests {
    /// A reply to a story says how long it has left, as the web does (time.ts, goneIn).
    func testGoneInRoundsHoursThenMinutesThenNothing() {
        XCTAssertNil(NetworkStories.goneIn(ends: nil, now: 1000))
        XCTAssertEqual(NetworkStories.goneIn(ends: 1000 + 3 * 3600 - 10, now: 1000), "gone in 3h")
        XCTAssertEqual(NetworkStories.goneIn(ends: 1000 + 40 * 60, now: 1000), "gone in 40m")
        XCTAssertEqual(NetworkStories.goneIn(ends: 1020, now: 1000), "gone in 1m")
        XCTAssertNil(NetworkStories.goneIn(ends: 1000, now: 1000))
    }
}
