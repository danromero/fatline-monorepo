import XCTest
@testable import Fatline

/// Links to an invite: the invite page's `fatline://join` button, the invite's own address, and the
/// same pasted into Add Network; and who an invite is for, as the admin types it.
final class InviteLinkTests: XCTestCase {
    func testTheInvitesOwnAddress() throws {
        let link = try XCTUnwrap(InviteLink(URL(string: "https://37.fatline.tech/i/7KQ4M2XHPR")!))
        XCTAssertEqual(link.host, "37.fatline.tech")
        XCTAssertEqual(link.code, "7KQ4M2XHPR")
        XCTAssertEqual(link.typed, "7KQ4M2XHPR@37.fatline.tech")
        XCTAssertEqual(InviteLink(URL(string: "https://Club.Example:8443/i/CABIN-01")!)?.host, "club.example:8443")
    }

    func testThePagesButton() throws {
        let link = try XCTUnwrap(InviteLink(URL(string: "fatline://join?network=club.example%3A8443&invite=CABIN-01")!))
        XCTAssertEqual(link.host, "club.example:8443")
        XCTAssertEqual(link.code, "CABIN-01")
    }

    func testAnythingElseIsntAnInvite() {
        let bad = [
            "https://37.fatline.tech/i/",
            "https://37.fatline.tech/i/CODE/more",
            "https://37.fatline.tech/p/CODE",
            "https://37.fatline.tech/i/CODE?x=1",
            "https://37.fatline.tech/i/CODE#x",
            "https://37.fatline.tech/i/BAD%20CODE",
            "https://37.fatline.tech/i/\(String(repeating: "A", count: 129))",
            "ftp://37.fatline.tech/i/CODE",
            "fatline://join?network=37.fatline.tech",
            "fatline://join?invite=CODE",
            "fatline://open?network=37.fatline.tech&invite=CODE",
            "fatline://join?network=37.fatline.tech/evil&invite=CODE",
            "fatline://join?network=user@37.fatline.tech&invite=CODE",
        ]
        for text in bad { XCTAssertNil(InviteLink(URL(string: text)!), text) }
    }

    @MainActor
    func testAddNetworkTakesAPastedLink() {
        XCTAssertTrue(NetworkModel.parse("  https://37.fatline.tech/i/7KQ4M2XHPR ") == ("37.fatline.tech", "7KQ4M2XHPR"))
        XCTAssertTrue(NetworkModel.parse("7KQ4M2XHPR@37.fatline.tech") == ("37.fatline.tech", "7KQ4M2XHPR"))
        XCTAssertTrue(NetworkModel.parse("37.fatline.tech") == ("37.fatline.tech", nil))
        XCTAssertTrue(NetworkModel.parse("BAD CODE@37.fatline.tech") == (nil, nil))
    }

    func testAnInvitesLinkIsMadeFromTheNetworksAddress() {
        let invite = NetworkAdminInvite(code: "CABIN-01", usesLeft: 1, expires: 2_000_000_000, revoked: nil, note: nil, forUsername: "sam")
        XCTAssertEqual(invite.link(host: "37.fatline.tech").absoluteString, "https://37.fatline.tech/i/CABIN-01")
        XCTAssertTrue(invite.isOpen(at: 1_900_000_000))
        XCTAssertFalse(invite.isOpen(at: 2_000_000_000), "expired")
        let used = NetworkAdminInvite(code: "CABIN-02", usesLeft: 0, expires: nil, revoked: nil, note: "Jordan", forUsername: nil)
        XCTAssertFalse(used.isOpen(at: 0))
    }
}
