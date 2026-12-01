import UIKit
import XCTest

final class FatlineTests: XCTestCase {
    /// The first run with no network on this iPhone: Welcome, then the invite step, which says what's
    /// wrong with what's typed, and where a sign-in's address goes.
    @MainActor
    func testFirstRunAsksForAnInvite() {
        let app = XCUIApplication()
        // A profile of its own with no networks, so the Simulator's own memberships are never touched.
        app.launchArguments += ["-FatlineProfile", "first-run-test", "-FatlineForgetNetworks", "YES"]
        app.launch()
        let start = app.buttons["welcome-continue"]
        XCTAssertTrue(start.waitForExistence(timeout: 5))
        attachScreenshot("Welcome", app: app)
        start.tap()

        let field = app.textFields["no-invite-field"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Fatline is invite only"].exists)
        app.buttons["no-invite-sign-in"].tap()
        XCTAssertTrue(app.staticTexts["Type your network’s address above, such as demo.fatline.tech, then tap Sign in."]
            .waitForExistence(timeout: 5))

        field.tap()
        field.typeText("not an address")
        app.buttons["no-invite-continue"].tap()
        XCTAssertTrue(app.staticTexts["Use the format server.example or CODE@server.example."].waitForExistence(timeout: 5))
        attachScreenshot("No Invite", app: app)
    }

    @MainActor
    private func attachScreenshot(_ name: String, app: XCUIApplication) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
