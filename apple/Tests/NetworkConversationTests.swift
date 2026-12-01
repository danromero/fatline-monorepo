import XCTest
@testable import Fatline

/// A post's screen with replies to replies (docs/FEED-THREADING.md, "The post's screen"). Rows read as
/// in that doc: `a<R` is a replying to R. A row is its hash, `^` when the line comes in from above, `v`
/// when it goes on below; `+a` is "Show more" opening a, and `...` the rest of the chain above.
final class NetworkConversationTests: XCTestCase {
    private func post(_ hash: String, _ time: Int64, _ parent: String? = nil) -> NetworkPost {
        NetworkPost(hash: hash, fid: 1, time: time, text: hash, mentions: [], parent: parent, parentFid: parent.map { _ in 1 },
                    root: parent.map { _ in "R" }, embeds: [], replies: 0, likes: 0, liked: false, deleted: false)
    }

    private func read(_ rows: [NetworkConversation.Row]) -> String {
        rows.map { row in
            switch row {
            case .post(let post, let above, let below): post.hash + (above ? "^" : "") + (below ? "v" : "")
            case .more(let post): "+" + post.hash
            case .earlier: "..."
            }
        }.joined(separator: " ")
    }

    /// Posts as `a<R b<a`, oldest first, then what the screen shows: its stacks, ` / ` between them.
    private func screen(_ posts: String, focus: String = "R", lit: String? = nil, wholeChain: Bool = false) -> (above: String, stacks: String) {
        var replies: [NetworkPost] = []
        for (index, item) in posts.split(separator: " ").enumerated() {
            let parts = item.split(separator: "<").map(String.init)
            replies.append(post(parts[0], Int64(index + 2), parts[1]))
        }
        let conversation = NetworkConversation(root: post("R", 1), replies: replies, focus: focus, lit: lit, wholeChain: wholeChain)
        return (read(conversation.ancestors), conversation.stacks.map(read).joined(separator: " / "))
    }

    func testRepliesToThePostAreEachTheirOwnStackOldestFirst() {
        XCTAssertEqual(screen("a<R b<R").stacks, "a / b")
        XCTAssertEqual(screen("").stacks, "")
    }

    func testAChainOfThreeShowsWhole() {
        XCTAssertEqual(screen("a<R b<a").stacks, "av b^")
    }

    func testALongerChainKeepsTheNewestAndItsParentWithShowMoreBetween() {
        // Under the post a stack starts at the reply, so three in a chain show whole; the feed, whose
        // stack starts at the post, puts "Show more" over the first of them.
        XCTAssertEqual(screen("a<R b<a c<b").stacks, "av b^v c^")
        XCTAssertEqual(screen("a<R b<a c<b d<c").stacks, "av +a c^v d^")
        XCTAssertEqual(screen("a<R b<a c<b d<c e<d").stacks, "av +a d^v e^")
    }

    func testOnlyTheNewestBranchShows() {
        XCTAssertEqual(screen("a<R b<a c<a").stacks, "av +a c^", "two replies to one reply")
        XCTAssertEqual(screen("a<R b<a c<b d<a").stacks, "av +a d^", "the newest is on the short branch")
        XCTAssertEqual(screen("a<R b<a d<a c<b").stacks, "av +a b^v c^", "the newest is on the deep branch")
    }

    func testALitReplyShowsInItsStackInTheNewestOnesPlace() {
        XCTAssertEqual(screen("a<R b<a c<a", lit: "b").stacks, "av +a b^")
        XCTAssertEqual(screen("a<R b<a c<b d<a", lit: "c").stacks, "av +a b^v c^")
        XCTAssertEqual(screen("a<R b<R", lit: "a").stacks, "a / b", "a reply to the post is already showing")
    }

    func testAReplyFromActivityShowsUnderThePostItAnswers() {
        // Build 28: ted (c) answered your reply (b) two levels down, and jacob (d) answered ted. Activity
        // lit your reply, and ted's stayed behind "Show more"; lit itself, it shows under yours.
        XCTAssertEqual(screen("a<R b<a c<b d<c", lit: "b").stacks, "av +a b^", "what Activity did")
        XCTAssertEqual(screen("a<R b<a c<b d<c", lit: "c").stacks, "av +a b^v c^")
    }

    func testAReplyOpensWithWhatItAnswersAboveIt() {
        let opened = screen("a<R b<a c<b", focus: "b")
        XCTAssertEqual(opened.above, "Rv a^v")
        XCTAssertEqual(opened.stacks, "c")
        XCTAssertEqual(screen("a<R b<a", focus: "a").above, "Rv")
    }

    func testADeepReplyShowsThePostShowMoreAndItsParentAbove() {
        XCTAssertEqual(screen("a<R b<a c<b d<c", focus: "d").above, "Rv ... c^v")
        XCTAssertEqual(screen("a<R b<a c<b d<c", focus: "d", wholeChain: true).above, "Rv a^v b^v c^v")
    }

    func testAReplyToSomeoneNotHereStaysOutWithEverythingUnderIt() {
        // m was muted, so the network left it out; x answers m and y answers x.
        XCTAssertEqual(screen("a<R x<m y<x").stacks, "a")
    }

    func testAMissingReplyOpensThePost() {
        let conversation = NetworkConversation(root: post("R", 1), replies: [post("a", 2, "R")], focus: "gone")
        XCTAssertEqual(conversation.focus.hash, "R")
        XCTAssertTrue(conversation.ancestors.isEmpty)
    }

    func testAReplyJustSentIsTheNewestUnderWhatItAnswers() {
        XCTAssertEqual(screen("a<R b<R c<a").stacks, "av c^ / b", "a reply on a reply joins that reply's stack")
        XCTAssertEqual(screen("a<R b<R c<R").stacks, "a / b / c", "a reply to the post is a stack at the end")
    }
}
