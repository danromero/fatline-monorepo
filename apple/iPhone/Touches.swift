import SwiftUI
import UIKit.UIGestureRecognizerSubclass

/// When the app was last touched, so the minute's check of the networks can slow down while nobody is
/// using it (`PollPace`). A recognizer on the app's window sees every touch begin and claims none.
@MainActor @Observable
final class Touches {
    static let shared = Touches()

    /// Goes up each time a touch ends five minutes without one. The poll restarts on it, and so reads at once.
    private(set) var returns = 0
    @ObservationIgnored private(set) var last = Date.now

    /// Coming forward counts as a touch, and the window may be new: watches any that isn't watched yet.
    func cameForward() {
        last = .now
        for case let scene as UIWindowScene in UIApplication.shared.connectedScenes {
            for window in scene.windows where !(window.gestureRecognizers ?? []).contains(where: { $0 is Watcher }) {
                window.addGestureRecognizer(Watcher())
            }
        }
    }

    fileprivate func touched(now: Date = .now) {
        if PollPace.returns(now: now, touched: last) { returns += 1 }
        last = now
    }

    /// Fails as soon as a touch begins, so it never delays or takes one from the views under it.
    private final class Watcher: UIGestureRecognizer {
        init() {
            super.init(target: nil, action: nil)
            cancelsTouchesInView = false
            delaysTouchesBegan = false
            delaysTouchesEnded = false
        }

        override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
            Touches.shared.touched()
            state = .failed
        }
    }
}
