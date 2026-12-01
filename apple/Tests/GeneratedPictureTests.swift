import XCTest
@testable import Fatline

/// A member with no photo shows the same generated picture here as on the web (docs/NETWORK.md, Pictures).
final class GeneratedPictureTests: XCTestCase {
    private struct Vector: Decodable {
        let input: String
        let hash: UInt32
        let hueA: Int
        let hueB: Int
        let start: String
        let end: String
        let letter: String
    }

    /// The vectors the network's own tests use (network/test/picture-vectors.json).
    private func vectors() throws -> [Vector] {
        let file = URL(filePath: #filePath).deletingLastPathComponent()
            .appending(path: "../../network/test/picture-vectors.json")
        guard let data = try? Data(contentsOf: file) else { throw XCTSkip("network/ isn't next to apple/.") }
        struct File: Decodable { let vectors: [Vector] }
        return try JSONDecoder().decode(File.self, from: data).vectors
    }

    func testEveryVector() throws {
        let vectors = try vectors()
        XCTAssertGreaterThanOrEqual(vectors.count, 12)
        for vector in vectors {
            let picture = GeneratedPicture(input: vector.input)
            XCTAssertEqual(picture.hash, vector.hash, vector.input)
            XCTAssertEqual(picture.hues.start, vector.hueA, vector.input)
            XCTAssertEqual(picture.hues.end, vector.hueB, vector.input)
            XCTAssertEqual(picture.start.hex, vector.start, vector.input)
            XCTAssertEqual(picture.end.hex, vector.end, vector.input)
            XCTAssertEqual(picture.letter, vector.letter, vector.input)
        }
    }

    func testInputIsTheUsernameLowercasedOrTheMemberNumber() {
        XCTAssertEqual(GeneratedPicture.input(username: "DWR", fid: 3), "dwr")
        XCTAssertEqual(GeneratedPicture.input(username: "", fid: 1_000_000_000_001), "1000000000001")
        XCTAssertEqual(GeneratedPicture.input(username: nil, fid: 42), "42")
        // A network's handle: a username, or "!" and the member number without one.
        XCTAssertEqual(GeneratedPicture.input(handle: "Phil"), "phil")
        XCTAssertEqual(GeneratedPicture.input(handle: "!1000000000001"), "1000000000001")
        XCTAssertEqual(GeneratedPicture(handle: "!42").hash, GeneratedPicture(username: nil, fid: 42).hash)
    }

    func testLetterIsPointFourTwoOfTheCircle() {
        XCTAssertEqual([24, 32, 44, 64, 96].map { GeneratedPicture.letterSize($0) }, [10, 13, 18, 27, 40])
        XCTAssertEqual(GeneratedPicture.letterSize(FatlineStyle.avatarSize), 18)
    }
}
