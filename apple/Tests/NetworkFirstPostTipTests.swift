import XCTest
@testable import Fatline

/// The composer's first-post tip says what the network's own settings say, as its welcome does.
final class NetworkFirstPostTipTests: XCTestCase {
    func testItNamesTheNetworkAndHowLongPostsLast() {
        let tip = NetworkFirstPostTip(name: "37 Club", retention: "14 days")
        XCTAssertEqual(tip.title, "Only 37 Club sees this")
        XCTAssertEqual(tip.detail, "Deletes after 14 days.")
        XCTAssertEqual(NetworkFirstPostTip(name: "Pine", retention: "30 days").detail, "Deletes after 30 days.")
    }

    func testANetworkThatKeepsPostsLeavesTheDaysOut() {
        for retention in ["forever", "", "0 days", "two weeks", "14 hours"] {
            XCTAssertEqual(NetworkFirstPostTip(name: "Pine", retention: retention).detail, "Kept until you delete it.", retention)
        }
    }
}
