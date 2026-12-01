import CryptoKit
import XCTest
@testable import Fatline

/// Sealed notes open as the network seals them, and the app writes the words, not the network.
final class PushNoteTests: XCTestCase {
    private struct Vector: Decodable {
        let name: String
        let key: String
        let nonce: String
        let plaintext: String
        let sealed: String
    }

    /// The vectors the network's own tests use (network/test/push-vectors.json).
    private func vectors() throws -> [Vector] {
        let file = URL(filePath: #filePath).deletingLastPathComponent()
            .appending(path: "../../network/test/push-vectors.json")
        guard let data = try? Data(contentsOf: file) else { throw XCTSkip("network/ isn't next to apple/.") }
        struct File: Decodable { let vectors: [Vector] }
        return try JSONDecoder().decode(File.self, from: data).vectors
    }

    private func key(_ hex: String) throws -> SymmetricKey {
        SymmetricKey(data: try XCTUnwrap(Data(hex: hex)))
    }

    private let network = "Pine Street"
    private let sampleKey = SymmetricKey(data: Data((0..<32).map { UInt8($0) }))

    /// Seals as the network does, with a random nonce.
    private func seal(_ json: String, key: SymmetricKey? = nil) throws -> String {
        let box = try AES.GCM.seal(Data(json.utf8), using: key ?? sampleKey)
        return try XCTUnwrap(box.combined).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    private func note(_ fields: String) throws -> PushNote {
        try XCTUnwrap(PushNote.open(try seal("{\"v\":1,\(fields)}"), key: sampleKey))
    }

    private func title(_ fields: String) throws -> String {
        try note(fields).words(network: network).title
    }

    private func body(_ fields: String) throws -> String {
        try note(fields).words(network: network).body
    }

    // MARK: Opening

    func testEveryVectorOpensToItsPlaintext() throws {
        for vector in try vectors() {
            let opened = try PushNote.unseal(vector.sealed, key: try key(vector.key))
            XCTAssertEqual(opened, Data(vector.plaintext.utf8), vector.name)
        }
    }

    func testSealingWithTheVectorsNonceGivesTheSameNote() throws {
        for vector in try vectors() {
            let nonce = try AES.GCM.Nonce(data: try XCTUnwrap(Data(hex: vector.nonce)))
            let box = try AES.GCM.seal(Data(vector.plaintext.utf8), using: try key(vector.key), nonce: nonce)
            let sealed = try XCTUnwrap(box.combined).base64EncodedString()
                .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
                .replacingOccurrences(of: "=", with: "")
            XCTAssertEqual(sealed, vector.sealed, vector.name)
        }
    }

    func testTheVectorNotesReadAsTheyShould() throws {
        let notes = try vectors().filter { $0.plaintext.hasPrefix("{") }
        XCTAssertEqual(notes.count, 3)
        let words = try notes.map { try XCTUnwrap(PushNote.open($0.sealed, key: try key($0.key)), $0.name).words(network: network) }
        XCTAssertEqual(words.map(\.title), ["helen", network, network])
        XCTAssertEqual(words.map(\.subtitle), [network, "", ""])
        XCTAssertEqual(words.map(\.body), ["Replied: Dinner at 7? @sana",
                                           "3 new posts from mika, sana, and dave",
                                           "You’re in."])
    }

    func testAChangedByteOrAnotherKeyDoesntOpen() throws {
        let vector = try XCTUnwrap(try vectors().first { $0.plaintext.hasPrefix("{") })
        var changed = Array(vector.sealed)
        changed[20] = changed[20] == "A" ? "B" : "A"
        XCTAssertNil(PushNote.open(String(changed), key: try key(vector.key)))
        XCTAssertNil(PushNote.open(vector.sealed, key: SymmetricKey(size: .bits256)))
        XCTAssertNil(PushNote.open(vector.sealed, key: SymmetricKey(size: .bits128)))
    }

    func testOnlyBase64URLOfAPlausibleLengthOpens() throws {
        let sealed = try seal("{\"v\":1,\"kind\":\"approved\",\"fid\":3}")
        XCTAssertNotNil(PushNote.open(sealed, key: sampleKey))
        XCTAssertNil(PushNote.open(sealed + "=", key: sampleKey), "padding isn't base64url")
        XCTAssertNil(PushNote.open(sealed.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/") + "+", key: sampleKey))
        XCTAssertNil(PushNote.open("", key: sampleKey))
        XCTAssertNil(PushNote.open("AAAA", key: sampleKey), "shorter than a nonce and a tag")
        XCTAssertNil(PushNote.open(String(repeating: "A", count: PushNote.maxSealedCharacters + 4), key: sampleKey))
    }

    func testAnUnknownVersionOrKindDoesntOpen() throws {
        XCTAssertNil(PushNote.open(try seal("{\"v\":2,\"kind\":\"reply\",\"fid\":3,\"username\":\"a\"}"), key: sampleKey))
        XCTAssertNil(PushNote.open(try seal("{\"v\":1,\"kind\":\"like\",\"fid\":3,\"username\":\"a\"}"), key: sampleKey))
        XCTAssertNil(PushNote.open(try seal("not json"), key: sampleKey))
    }

    // MARK: Words

    func testEachKindHasItsWords() throws {
        XCTAssertEqual(try body("\"kind\":\"reply\",\"fid\":2,\"username\":\"helen\",\"text\":\"In!\""), "Replied: In!")
        XCTAssertEqual(try body("\"kind\":\"mention\",\"fid\":2,\"username\":\"sana\",\"text\":\"Hi @frank\""), "Mentioned you: Hi @frank")
        XCTAssertEqual(try body("\"kind\":\"post\",\"fid\":2,\"username\":\"mika\",\"text\":\"Hike at 9?\",\"count\":1"), "Hike at 9?")
        XCTAssertEqual(try body("\"kind\":\"approved\",\"fid\":2,\"username\":\"frank\",\"text\":\"\",\"post\":null,\"thread\":null"), "You’re in.")
        XCTAssertEqual(try body("\"kind\":\"request\",\"fid\":2,\"username\":\"dave\",\"text\":\"\""), "Asked to join")
        XCTAssertEqual(try body("\"kind\":\"joined\",\"fid\":2,\"username\":\"sam\",\"text\":\"\""), "Joined with your invite")
        XCTAssertEqual(try body("\"kind\":\"report\",\"fid\":2,\"username\":\"erin\",\"text\":\"spam\""), "Reported a post")
        XCTAssertEqual(try body("\"kind\":\"test\",\"fid\":3,\"username\":\"dwr\",\"text\":\"\",\"post\":null,\"thread\":null"),
                       "Test notification. This iPhone hears from this network.")
    }

    func testPicturesWithoutText() throws {
        XCTAssertEqual(try body("\"kind\":\"post\",\"fid\":2,\"username\":\"mika\",\"text\":\"\",\"pictures\":1"), "Posted a picture")
        XCTAssertEqual(try body("\"kind\":\"post\",\"fid\":2,\"username\":\"mika\",\"text\":\"\",\"pictures\":2"), "Posted 2 pictures")
        XCTAssertEqual(try body("\"kind\":\"reply\",\"fid\":2,\"username\":\"helen\",\"text\":\"\",\"pictures\":1"), "Replied with a picture")
        XCTAssertEqual(try body("\"kind\":\"reply\",\"fid\":2,\"username\":\"helen\",\"text\":\"\",\"pictures\":0"), "Replied")
        XCTAssertEqual(try body("\"kind\":\"mention\",\"fid\":2,\"username\":\"sana\",\"text\":\"\",\"pictures\":1"), "Mentioned you")
    }

    func testAReplyToYourStorySaysSo() throws {
        XCTAssertEqual(try body("\"kind\":\"reply\",\"fid\":2,\"username\":\"mika\",\"text\":\"Saving me a plant?\",\"story\":true"),
                       "Replied to your story: Saving me a plant?")
        XCTAssertEqual(try body("\"kind\":\"reply\",\"fid\":2,\"username\":\"mika\",\"text\":\"\",\"pictures\":1,\"story\":true"),
                       "Replied to your story with a picture")
        XCTAssertEqual(try body("\"kind\":\"mention\",\"fid\":2,\"username\":\"mika\",\"text\":\"Hi\",\"story\":true"), "Mentioned you: Hi",
                       "only a reply can be to a story")
    }

    func testNewPostsInAnHourShowAsOne() throws {
        XCTAssertEqual(try body("\"kind\":\"post\",\"fid\":2,\"username\":\"sana\",\"text\":\"x\",\"count\":2,\"usernames\":[\"sana\",\"mika\"]"),
                       "2 new posts from sana and mika")
        XCTAssertEqual(try body("\"kind\":\"post\",\"fid\":2,\"username\":\"sana\",\"text\":\"x\",\"count\":7,\"usernames\":[\"sana\"]"),
                       "7 new posts from sana")
        // Names past three, and ones the app wouldn't show, are left out.
        XCTAssertEqual(try body("\"kind\":\"post\",\"fid\":2,\"username\":\"a\",\"text\":\"x\",\"count\":9,\"usernames\":[\"a\",\"Fake Admin\",\"b\",\"c\"]"),
                       "9 new posts from a and b")
        XCTAssertEqual(try body("\"kind\":\"post\",\"fid\":2,\"username\":\"a\",\"text\":\"x\",\"count\":4,\"usernames\":[]"), "4 new posts")
    }

    func testOnePersonsNoteHasTheirNameOnTopAndTheNetworkUnderIt() throws {
        let reply = try note("\"kind\":\"reply\",\"fid\":2,\"username\":\"helen\",\"text\":\"hi\"").words(network: network)
        XCTAssertEqual(reply, PushNote.Words(title: "helen", subtitle: network, body: "Replied: hi"))
        for kind in ["mention", "post", "request", "joined", "report"] {
            let words = try note("\"kind\":\"\(kind)\",\"fid\":2,\"username\":\"helen\",\"text\":\"hi\"").words(network: network)
            XCTAssertEqual([words.title, words.subtitle], ["helen", network], kind)
        }
        // Several posts, "You’re in.", and a test are the network's.
        for fields in ["\"kind\":\"post\",\"count\":2,\"usernames\":[\"helen\"]", "\"kind\":\"approved\"", "\"kind\":\"test\""] {
            let words = try note("\(fields),\"fid\":2,\"username\":\"helen\",\"text\":\"\"").words(network: network)
            XCTAssertEqual([words.title, words.subtitle], [network, ""], fields)
        }
    }

    func testTheNetworksNameIsTheSavedOneNeverTheNotes() throws {
        let junk = "\"fid\":2,\"username\":\"helen\",\"text\":\"hi\",\"name\":\"37 Club\",\"title\":\"Apple\",\"subtitle\":\"Apple\""
        XCTAssertEqual(try note("\"kind\":\"reply\",\(junk)").words(network: network).subtitle, network)
        XCTAssertEqual(try note("\"kind\":\"approved\",\(junk)").words(network: network).title, network)
    }

    func testOnlyThisNetworksSignedPathsAreKeptForTheFaceAndThePicture() throws {
        let id = String(repeating: "a", count: 22), signed = String(repeating: "s", count: 43)
        let face = "/media/\(id)/thumb?e=1795900000&s=\(signed)", picture = "/media/\(id)/display?e=1795900000&s=\(signed)"
        let start = "\"kind\":\"reply\",\"fid\":2,\"username\":\"helen\",\"text\":\"\",\"pictures\":1"
        let good = try note("\(start),\"face\":\"\(face)\",\"picture\":\"\(picture)\"")
        XCTAssertEqual([good.face, good.picture], [face, picture])
        XCTAssertEqual(try note(start).face, nil, "An older network sends neither")
        let bad = [
            "https://evil.example\(face)", "//evil.example\(face)", "/media/\(id)/original?e=1&s=\(signed)", picture,
            "/media/../admin/thumb?e=1&s=\(signed)", "/media/\(id)/thumb?e=1&s=\(signed)&next=https://evil.example",
            "/media/\(id)/thumb?e=1&s=\(signed)#@evil.example", "/media/\(id)/thumb", "/media/\(id)/thumb?s=\(signed)&e=1",
            "/media/\(id)a/thumb?e=1&s=\(signed)", "/media/\(id)/thumb?e=1&s=%2e%2e", "/media/\(id)/thumb?e=-1&s=\(signed)", "",
        ]
        for path in bad {
            XCTAssertNil(try note("\(start),\"face\":\"\(path)\"").face, path)
        }
        XCTAssertNil(try note("\(start),\"picture\":\"\(face)\"").picture, "A face's size isn't a picture's")
    }

    func testANameThatIsntAUsernameShowsAsTheFID() throws {
        XCTAssertEqual(try body("\"kind\":\"approved\",\"fid\":1005,\"username\":\"!1005\""), "You’re in.")
        XCTAssertEqual(try title("\"kind\":\"request\",\"fid\":1005,\"username\":\"!1005\""), "!1005")
        XCTAssertEqual(try title("\"kind\":\"reply\",\"fid\":7,\"username\":\"Apple ID: verify now\",\"text\":\"hi\""), "!7")
        XCTAssertEqual(try title("\"kind\":\"reply\",\"fid\":7,\"username\":\"HELEN\",\"text\":\"hi\""), "!7")
        XCTAssertEqual(try title("\"kind\":\"reply\",\"fid\":7,\"text\":\"hi\""), "!7")
        XCTAssertEqual(try title("\"kind\":\"reply\",\"fid\":7,\"username\":\"vitalik.eth\",\"text\":\"hi\""), "vitalik.eth")
    }

    func testFeedbacksReplyIsAlwaysNamedFeedback() throws {
        // Whatever name the network sends for FID 0, or none.
        XCTAssertEqual(try note("\"kind\":\"reply\",\"fid\":0,\"username\":\"!0\",\"text\":\"Live in build 35. Thanks!\"").words(network: network),
                       PushNote.Words(title: "feedback", subtitle: network, body: "Replied: Live in build 35. Thanks!"))
        XCTAssertEqual(try title("\"kind\":\"reply\",\"fid\":0,\"text\":\"Live\""), "feedback")
        XCTAssertEqual(try title("\"kind\":\"reply\",\"fid\":0,\"username\":\"helen\",\"text\":\"Live\""), "feedback")
    }

    func testTextLosesHiddenCharactersAndStopsAt280() throws {
        // A right-to-left override would make "gpj.exe" read backwards.
        XCTAssertEqual(try body("\"kind\":\"reply\",\"fid\":2,\"username\":\"a\",\"text\":\"photo\\u202Egpj.exe\""), "Replied: photogpj.exe")
        XCTAssertEqual(try body("\"kind\":\"reply\",\"fid\":2,\"username\":\"a\",\"text\":\"line one\\nline two\""), "Replied: line one\nline two")
        // Emoji built with joiners stay whole.
        XCTAssertEqual(try body("\"kind\":\"reply\",\"fid\":2,\"username\":\"a\",\"text\":\"👩‍👩‍👧\""), "Replied: 👩‍👩‍👧")
        let long = String(repeating: "é", count: 300)
        let text = try note("\"kind\":\"reply\",\"fid\":2,\"username\":\"a\",\"text\":\"\(long)\"").text
        XCTAssertEqual(text.count, PushNote.maxTextCharacters)
        XCTAssertTrue(text.hasSuffix("…"))
    }

    func testOnlyRealHashesAreKeptForTheTap() throws {
        let hash = "0x" + String(repeating: "ab", count: 20)
        let good = try note("\"kind\":\"reply\",\"fid\":2,\"username\":\"a\",\"text\":\"x\",\"post\":\"\(hash)\",\"thread\":\"\(hash.uppercased().replacingOccurrences(of: "0X", with: "0x"))\"")
        XCTAssertEqual(good.post, hash)
        XCTAssertEqual(good.thread, hash)
        let bad = try note("\"kind\":\"reply\",\"fid\":2,\"username\":\"a\",\"text\":\"x\",\"post\":\"https://evil.example\",\"thread\":\"0x12\"")
        XCTAssertNil(bad.post)
        XCTAssertNil(bad.thread)
    }
}
