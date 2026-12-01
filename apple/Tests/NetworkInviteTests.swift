import XCTest
@testable import Fatline

/// The confirm step before joining shows what an invite code's network says about itself, checked as
/// for a network joined, and nothing at all for an address alone.
final class NetworkInviteTests: XCTestCase {
    func testTheInviteAnswerParses() throws {
        let invite = try NetworkInvite(data: Data(#"{"name":"Pine Street","icon":"https://pine.example/icon?v=2"}"#.utf8))
        XCTAssertEqual(invite, NetworkInvite(name: "Pine Street", icon: "https://pine.example/icon?v=2"))
        XCTAssertEqual(try NetworkInvite(data: Data(#"{"name":null,"icon":null}"#.utf8)), NetworkInvite(name: nil, icon: nil))
        XCTAssertThrowsError(try NetworkInvite(data: Data("<html>Not found</html>".utf8)))
        let locked = try NetworkInvite(data: Data(#"{"name":"Cabin","icon":null,"invitedBy":"dwr","forFid":1201,"forUsername":"sam","expires":null}"#.utf8))
        XCTAssertEqual(locked, NetworkInvite(name: "Cabin", icon: nil, invitedBy: "dwr", forFid: 1201, forUsername: "sam"))
    }

    @MainActor
    func testAnInviteThatCantLetThisAccountInOffersAskToJoin() {
        let cabin = NetworkInvite(name: "Cabin", icon: nil, invitedBy: "dwr", forFid: 1201, forUsername: "sam")
        let forSam = NetworkJoiner.Preview.make(host: "cabin.example", lookup: .live(cabin), fid: 1201, others: [])
        XCTAssertTrue(forSam.hasInvite)
        XCTAssertEqual(forSam.invitedBy, "dwr")
        XCTAssertNil(forSam.problem)

        let forSomeoneElse = NetworkJoiner.Preview.make(host: "cabin.example", lookup: .live(cabin), fid: 1202, others: [])
        XCTAssertFalse(forSomeoneElse.hasInvite)
        XCTAssertNil(forSomeoneElse.name, "nothing the network says shows to someone it isn't for")
        XCTAssertEqual(forSomeoneElse.problem?.words, "This invite is for @sam.")

        XCTAssertEqual(NetworkJoiner.Preview.make(host: "cabin.example", lookup: .used, fid: 1, others: []).problem?.words, "This invite was already used.")
        XCTAssertEqual(NetworkJoiner.Preview.make(host: "cabin.example", lookup: .expired, fid: 1, others: []).problem?.words, "This invite expired.")
        XCTAssertEqual(NetworkJoiner.Preview.make(host: "cabin.example", lookup: .unknown, fid: 1, others: []).problem?.words, "That invite code isn’t valid.")

        let spoofed = NetworkInvite(name: "Cabin", icon: nil, invitedBy: "Apple Support", forFid: nil, forUsername: nil)
        XCTAssertNil(NetworkJoiner.Preview.make(host: "cabin.example", lookup: .live(spoofed), fid: 1, others: []).invitedBy,
                     "only a username shows as who invited you")
    }

    @MainActor
    func testTheConfirmStepChecksTheName() {
        let cabin = NetworkMembership(host: "cabin.example", fid: 3, key: Data(repeating: 1, count: 32), issued: 0, approval: "",
                                      status: .approved, name: "Cabin")
        let pine = NetworkJoiner.Preview.make(host: "pine.example", invite: NetworkInvite(name: "Pine Street", icon: nil), others: [cabin])
        XCTAssertTrue(pine.hasInvite)
        XCTAssertEqual(pine.name, "Pine Street")
        for name in ["Farcaster", "Cabin", "cabin.example", "Pine\u{202E} Street"] {
            let fake = NetworkJoiner.Preview.make(host: "evil.example", invite: NetworkInvite(name: name, icon: nil), others: [cabin])
            XCTAssertNil(fake.name, "\(name.debugDescription) shows the host instead")
        }
        let asking = NetworkJoiner.Preview.make(host: "pine.example", invite: nil, others: [cabin])
        XCTAssertFalse(asking.hasInvite)
        XCTAssertNil(asking.name)
        XCTAssertNil(asking.icon)
    }
}
