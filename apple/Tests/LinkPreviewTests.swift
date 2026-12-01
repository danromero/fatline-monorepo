import XCTest
@testable import Fatline

/// The link card a network post gets: which link, and what the page says about itself.
final class LinkPreviewTests: XCTestCase {
    func testTheFirstSecureLinkBecomesTheCard() {
        XCTAssertEqual(LinkPreview.firstLink(in: "Lunch at https://example.com/menu today")?.absoluteString, "https://example.com/menu")
        XCTAssertEqual(LinkPreview.firstLink(in: "Lunch at example.com/menu")?.absoluteString, "https://example.com/menu", "a bare address gets https")
        XCTAssertEqual(LinkPreview.firstLink(in: "http://plain.example.com then https://b.example.com")?.absoluteString, "https://b.example.com",
                       "a link typed with http stays text")
        XCTAssertNil(LinkPreview.firstLink(in: "No links here."))
    }

    func testAPageNamesItselfWithItsTagsOrItsTitle() {
        let tagged = LinkPreview.parse(#"<head><title>Plain</title><meta property="og:title" content="Tom &amp; Jerry"><meta name="description" content='A &quot;cat&quot;'></head>"#)
        XCTAssertEqual(tagged, LinkPreview(title: "Tom & Jerry", description: "A \"cat\""))
        XCTAssertEqual(LinkPreview.parse("<title> Only a title </title>"), LinkPreview(title: "Only a title", description: nil))
        XCTAssertEqual(LinkPreview.parse("<p>nothing</p>"), LinkPreview(title: nil, description: nil))
    }

    /// x.com's tags for a post, as it sent them on November 29, 2026: the text in `og:description` with
    /// its line breaks, `content` before `property`, and a second, stand-in picture.
    func testAPostOnXGivesItsAuthorTextAndPicture() {
        let post = LinkPreview.parse("""
        <title>Dan Romero on X: &quot;Have found OpenRouter quite handy.

        Voice, music, sfx&quot; / X</title><meta property="og:title" content="Dan Romero (@dwr) on X"/><meta property="og:description" content="Have found OpenRouter quite handy.

        Voice, music, sfx, images, video

        Allows Claude to sample a few models cheaply."/><meta content="https://pbs.twimg.com/profile_images/1/a_400x400.png" property="og:image"/><meta content="https://abs.twimg.com/og/default-og.jpg" name="og:image:fallback" property="og:image"/>
        """)
        XCTAssertEqual(post.title, "Dan Romero (@dwr) on X")
        XCTAssertEqual(post.description, "Have found OpenRouter quite handy. Voice, music, sfx, images, video Allows Claude to sample a few models cheaply.",
                       "line breaks become spaces")
        XCTAssertEqual(post.image?.absoluteString, "https://pbs.twimg.com/profile_images/1/a_400x400.png", "the first picture, not the stand-in")
    }

    func testATagIsReadAttributeByAttribute() {
        XCTAssertEqual(LinkPreview.parse(#"<META NAME="Description" CONTENT="a -> b, then c > d">"#).description, "a -> b, then c > d",
                       "a > inside a value doesn't end the tag")
        XCTAssertEqual(LinkPreview.parse(#"<meta property="og:title" content=""><meta name="twitter:title" content="Second">"#).title, "Second",
                       "an empty tag passes to the next name")
        XCTAssertEqual(LinkPreview.parse(#"<meta property=og:title content=Bare>"#).title, "Bare")
        XCTAssertEqual(LinkPreview.parse(#"<meta name="author" content="og:title"><meta itemprop="og:title" content="No">"#), LinkPreview(title: nil, description: nil),
                       "only property and name say which tag it is")
    }

    func testALinkAtTheEndIsLeftOutWhenItsCardShows() {
        let page = "https://x.com/someone/status/1"
        func says(_ text: String, _ links: String...) -> String { LinkPreview.trimmingTrailing(links: links, from: text) }
        XCTAssertEqual(says(page, page), "", "only the link")
        XCTAssertEqual(says("Look at this\n\n\(page) ", page), "Look at this")
        XCTAssertEqual(says("see x.com/someone/status/1", page), "see", "typed without https, as the app sends it with")
        XCTAssertEqual(says("\(page) is the one", page), "\(page) is the one", "a link in the middle stays")
        XCTAssertEqual(says("see \(page).", page), "see \(page).", "and one with a full stop after it")
        XCTAssertEqual(says("see \(page)"), "see \(page)", "no card, so the link is all there is")
        XCTAssertEqual(says("see \(page)?s=20", page), "see \(page)?s=20", "a card for another link")
        XCTAssertEqual(says("two https://example.com/menu \(page)", page), "two https://example.com/menu", "one link at a time")
        XCTAssertEqual(says("", page), "")
    }

    func testPagesAreAskedForAsSignalAsks() {
        XCTAssertEqual(LinkPreview.session.configuration.httpAdditionalHeaders?["User-Agent"] as? String, "WhatsApp/2")
    }}
