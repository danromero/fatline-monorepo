import SwiftUI

/// A Debug build launched with `-FatlineE2E` keeps its sign-in, connection, and files apart from the
/// ones saved on this device, so a test on the real network can never act as a real account.
enum E2EProfile {
    static var suffix: String {
        #if DEBUG
        ProcessInfo.processInfo.arguments.contains("-FatlineE2E") ? "-e2e" : ""
        #else
        ""
        #endif
    }
}

/// What differs between the iPhone and Mac apps, so shared code can stay the same for both.
enum Platform {
    static let deviceName = "iPhone"
    static let systemName = "iOS"
    static let pressVerb = "Tap"
    /// What cast pictures may use in memory and on disk.
    static let imageMemoryLimit = 100_000_000
    static let imageDiskLimit = 150_000_000

    /// "Fatline 0.4.0 (41)", for Debug and reports.
    static var versionLine: String {
        let info = Bundle.main.infoDictionary
        let version = info?["CFBundleShortVersionString"] as? String ?? "?"
        let build = info?["CFBundleVersion"] as? String ?? "?"
        return "Fatline \(version) (\(build))"
    }

    /// Activity's "quoted your post" rows, which count toward its dot. iPhone only: Mac development is
    /// on hold, so the Mac reads Activity as it did.
    static let showsQuotesInActivity = true

    /// For an admin, errors from members' apps and feedback copies in Activity, which count toward its
    /// dot, each opening its item on the admin pages. iPhone only, as quotes are.
    static let showsInboxInActivity = true

    /// The browsers signed in to your account, each a line in Activity that counts toward its dot and
    /// leads to signing it out (docs/NETWORK.md, Browsers). iPhone only, as quotes are.
    static let showsBrowsersInActivity = true

    /// Who joined, as lines in Activity ("sam joined") that never count toward its dot. iPhone only, as
    /// quotes are. Until November 27, 2026 they were rows in iPhone's feed.
    static let showsJoinsInActivity = true

    /// Likes in Activity, which never count toward its dot. iPhone only, as quotes are.
    static let showsLikesInActivity = true

    /// Where this app keeps its drafts and feed. A Mac app with no sandbox shares Application Support
    /// with every other build, so Fatline and Fatline Dev each need their own folder there.
    static var appFolder: URL {
        URL.applicationSupportDirectory.appending(path: "Fatline" + E2EProfile.suffix)
    }

    /// Where downloaded pictures are cached. It has to be a folder of its own: two caches can't share
    /// one, and `URLCache.shared` already uses the default.
    static var pictureCacheFolder: URL {
        URL.cachesDirectory.appending(path: "Pictures" + E2EProfile.suffix)
    }

    /// Where each network's feed and Activity are kept between launches (KeptNetwork), apart for each profile.
    static var keptNetworksFolder: URL {
        URL.cachesDirectory.appending(path: "Networks" + E2EProfile.suffix + DevProfile.suffix)
    }

    @MainActor
    static var reduceMotion: Bool {
        UIAccessibility.isReduceMotionEnabled
    }

    @MainActor
    static func copyToClipboard(_ text: String) {
        UIPasteboard.general.string = text
    }

    @MainActor
    static func announce(_ message: String) {
        AccessibilityNotification.Announcement(message).post()
    }

    enum Haptic {
        /// A deliberate press: the plus, Post, or a copy that has nothing on screen to confirm it.
        case tap
        /// Choosing between options.
        case pick
        /// Something finished, such as Sent.
        case done
        /// Something didn't work. The one haptic strong enough to notice with your eyes elsewhere.
        case problem
    }

    /// The app's only haptics, kept gentle on purpose. A Mac has none.
    @MainActor
    static func haptic(_ haptic: Haptic) {
        switch haptic {
        case .tap: UIImpactFeedbackGenerator(style: .light).impactOccurred(intensity: 0.7)
        case .pick: UISelectionFeedbackGenerator().selectionChanged()
        case .done: UIImpactFeedbackGenerator(style: .soft).impactOccurred(intensity: 0.8)
        case .problem: UINotificationFeedbackGenerator().notificationOccurred(.warning)
        }
    }
}
