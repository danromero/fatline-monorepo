import CryptoKit
import os
import XCTest
@testable import Fatline

/// What the app takes from a network server, which might not be honest.
final class NetworkLimitsTests: XCTestCase {
    private func uploaded(id: String, url: String) throws -> NetworkClient.Uploaded {
        try JSONDecoder().decode(NetworkClient.Uploaded.self, from: Data(#"{"id":"\#(id)","url":"\#(url)"}"#.utf8))
    }

    func testAnUploadMustLinkToTheNetworksOwnPicture() throws {
        let host = "harbor.example.net"
        XCTAssertTrue(try uploaded(id: "Ab9_-x", url: "https://harbor.example.net/m/Ab9_-x").isOwnLink(on: host))
        XCTAssertTrue(try uploaded(id: "Ab9", url: "https://localhost:8787/m/Ab9").isOwnLink(on: "localhost:8787"))
        for (id, url) in [
            ("Ab9", "https://evil.example.com/m/Ab9"),
            ("Ab9", "http://harbor.example.net/m/Ab9"),
            ("Ab9", "https://harbor.example.net/m/Other"),
            ("Ab9", "https://harbor.example.net/media/Ab9"),
            ("Ab9", "https://harbor.example.net/m/Ab9?x=1"),
            ("Ab9", "https://harbor.example.net.evil.com/m/Ab9"),
            ("A/b", "https://harbor.example.net/m/A/b"),
            ("", "https://harbor.example.net/m/"),
            (String(repeating: "a", count: 65), "https://harbor.example.net/m/" + String(repeating: "a", count: 65)),
        ] {
            XCTAssertFalse(try uploaded(id: id, url: url).isOwnLink(on: host), url)
        }
    }

    private func post(text: String = "hi", mentions: Int = 0, embeds: [String] = []) throws -> NetworkPost {
        let mentioned = (0..<mentions).map { #"{"fid":\#($0),"username":"u\#($0)"}"# }.joined(separator: ",")
        let json = #"{"hash":"0xab","fid":3,"time":1,"text":\#(String(data: try JSONEncoder().encode(text), encoding: .utf8)!),"mentions":[\#(mentioned)],"parent":null,"embeds":[\#(embeds.joined(separator: ","))],"replies":0,"likes":0,"liked":false,"deleted":false}"#
        return try JSONDecoder().decode(NetworkPost.self, from: Data(json.utf8))
    }

    func testTheFeedAsksForRepliesAndReadsWhomEachAnswers() async throws {
        let asked = OSAllocatedUnfairLock<URL?>(initialState: nil)
        let reply = #"{"hash":"0xcd","fid":4,"time":2,"text":"In!","mentions":[],"parent":"0xab","parentFid":3,"embeds":[],"replies":0,"likes":0,"liked":false,"deleted":false}"#
        let answered = #"{"hash":"0xab","fid":3,"time":1,"text":"Dinner?","mentions":[],"parent":null,"parentFid":null,"embeds":[],"replies":1,"likes":0,"liked":false,"deleted":false}"#
        let membership = NetworkMembership(host: "pine.example", fid: 3, key: Curve25519.Signing.PrivateKey().rawRepresentation, issued: 0,
                                           approval: "", status: .approved, token: "token-1", expires: .max)
        let client = NetworkClient(membership: membership, transport: { request in
            asked.withLock { $0 = request.url }
            return (Data(#"{"posts":[\#(reply),\#(answered)],"next":null}"#.utf8),
                    HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        })
        let feed = try await client.feed()
        XCTAssertEqual(asked.withLock { $0 }?.absoluteString, "https://pine.example/api/v1/feed?replies=1")
        XCTAssertEqual(feed.map(\.parentFid), [3, nil])
        XCTAssertNil(try post().parentFid, "a network from before replies showed in the feed sends none")
    }

    func testPostsPastWhatANetworkCanSendAreDropped() throws {
        let link = #"{"type":"link","url":"https://example.com"}"#
        let fine = try post(text: String(repeating: "é", count: 280), mentions: 10, embeds: [link, link])
        XCTAssertTrue(fine.fitsLimits)
        for tooMuch in [
            try post(text: String(repeating: "a", count: 1025)),
            try post(mentions: 11),
            try post(embeds: [link, link, link]),
            try post(embeds: [#"{"type":"link","url":"https://example.com/\#(String(repeating: "a", count: 300))"}"#]),
            try post(embeds: [#"{"type":"link","url":"https://example.com","preview":{"title":"\#(String(repeating: "a", count: 5000))"}}"#]),
            try post(embeds: [#"{"type":"post","hash":"0xcd","post":{"hash":"0xcd","fid":4,"text":"\#(String(repeating: "a", count: 2000))"}}"#]),
        ] {
            XCTAssertFalse(tooMuch.fitsLimits)
        }
        let kept = NetworkPost.kept(Array(repeating: fine, count: 150) + [try post(text: String(repeating: "a", count: 5000))], limit: 100)
        XCTAssertEqual(kept.count, 100)
    }

    func testAPostCanHaveTenPicturesAndTwoLinksBesides() throws {
        let link = #"{"type":"link","url":"https://example.com"}"#
        let picture = #"{"type":"image","url":"https://pine.example/m/Ab9","width":4,"height":3,"src":"https://pine.example/media/Ab9/display","full":"https://pine.example/media/Ab9/original"}"#
        XCTAssertTrue(try post(embeds: Array(repeating: picture, count: 10) + [link, link]).fitsLimits)
        XCTAssertFalse(try post(embeds: Array(repeating: picture, count: 11)).fitsLimits)
        XCTAssertFalse(try post(embeds: [picture, link, link, link]).fitsLimits)
    }

    func testANetworkThatDoesntSayItsPictureLimitTakesTwoAttachmentsInAll() {
        XCTAssertEqual(NetworkMessages.pictureLimit(network: nil, link: false), 2)
        XCTAssertEqual(NetworkMessages.pictureLimit(network: nil, link: true), 1)
        XCTAssertTrue(NetworkMessages.hasRoomForLink(pictures: 1, network: nil))
        XCTAssertFalse(NetworkMessages.hasRoomForLink(pictures: 2, network: nil))
        XCTAssertEqual(NetworkMessages.pictureLimitText(network: nil), "A post can have two attachments.")

        XCTAssertEqual(NetworkMessages.pictureLimit(network: 10, link: true), 10, "links have their own room")
        XCTAssertTrue(NetworkMessages.hasRoomForLink(pictures: 10, network: 10))
        XCTAssertEqual(NetworkMessages.pictureLimit(network: 40, link: false), 10, "never more than the app shows")
        XCTAssertEqual(NetworkMessages.pictureLimitText(network: 10), "A post can have 10 pictures.")
    }

    func testTheNetworkSaysHowManyPicturesAPostCanHave() throws {
        let you = #"{"fid":3,"username":"dwr","displayName":"Dan","bio":"","role":"member","joined":1,"muted":false}"#
        let newer = #"{"name":"Pine","icon":null,"retention":"30 days","maxPictures":10,"you":\#(you)}"#
        XCTAssertEqual(try JSONDecoder().decode(NetworkInfo.self, from: Data(newer.utf8)).maxPictures, 10)
        let older = #"{"name":"Pine","icon":null,"retention":"30 days","you":\#(you)}"#
        XCTAssertNil(try JSONDecoder().decode(NetworkInfo.self, from: Data(older.utf8)).maxPictures)
    }

    /// What a screenshot may show: a server from before November 25, 2026 says nothing, which allows
    /// everything, and a rule this app doesn't know yet leaves out the most.
    func testTheNetworkSaysWhatAScreenshotMayShow() throws {
        let you = #"{"fid":3,"username":"dwr","displayName":"Dan","bio":"","role":"member","joined":1,"muted":false}"#
        let names = #"{"name":"Pine","icon":null,"retention":"30 days","screenshots":"names","you":\#(you)}"#
        let said = try JSONDecoder().decode(NetworkInfo.self, from: Data(names.utf8)).screenshots
        XCTAssertEqual(ScreenshotRule(said: said), .names)
        let older = #"{"name":"Pine","icon":null,"retention":"30 days","you":\#(you)}"#
        XCTAssertEqual(ScreenshotRule(said: try JSONDecoder().decode(NetworkInfo.self, from: Data(older.utf8)).screenshots), .allowed)
        XCTAssertEqual(ScreenshotRule(said: "posts"), .posts)
        XCTAssertEqual(ScreenshotRule(said: "blur"), .posts)
    }

    /// A member is held to the network's rule once let in. Its admins aren't, so they can screenshot a
    /// bug, and nor is someone still waiting.
    func testAdminsScreenshotEverything() {
        var membership = NetworkMembership(host: "pine.example", fid: 3, key: Data(), issued: 0, approval: "", status: .approved)
        membership.screenshots = .posts
        XCTAssertEqual(membership.screenshotRule, .posts)
        membership.isAdmin = true
        XCTAssertEqual(membership.screenshotRule, .allowed)
        membership.isAdmin = false
        membership.status = .pending
        XCTAssertEqual(membership.screenshotRule, .allowed)
    }

    /// Enough for each picture to fill its box in the swiping row at 3x, and no more.
    @MainActor func testARowKeepsEachPictureAtTheRowsSize() {
        XCTAssertEqual(CastImages.rowPicturePixels(ratio: 4.0 / 3), 1024)
        XCTAssertEqual(CastImages.rowPicturePixels(ratio: 3.0 / 4), 768)
        XCTAssertEqual(CastImages.rowPicturePixels(ratio: 9.0 / 16), 1024)
        XCTAssertEqual(CastImages.rowPicturePixels(ratio: 3.0 / 2), 1280)
        XCTAssertEqual(CastImages.rowPicturePixels(ratio: 16.0 / 9), CastImages.feedPicturePixels)
        XCTAssertEqual(CastImages.rowPicturePixels(ratio: nil), CastImages.feedPicturePixels)
    }

    func testMembersPastWhatANetworkCanSendAreDropped() throws {
        func member(bio: String) throws -> NetworkMember {
            let json = #"{"fid":3,"username":"dwr","displayName":"Dan","bio":"\#(bio)","role":"member","joined":1,"muted":false}"#
            return try JSONDecoder().decode(NetworkMember.self, from: Data(json.utf8))
        }
        XCTAssertTrue(try member(bio: "Hello").fitsLimits)
        XCTAssertFalse(try member(bio: String(repeating: "a", count: 100_000)).fitsLimits)
    }
}
