import Foundation

/// How often an app in front checks its networks: each minute while it's been touched in the last five,
/// then every five until the next touch, which checks at once. A phone left on a stand, or a window
/// left open all day, otherwise reads the feed and Activity 1,440 times a day for no one (TODO,
/// network reads, part 4, November 28, 2026). A notification while in front still reads at once.
enum PollPace {
    /// How long after a touch the app counts as in use, and how far apart checks are once it isn't.
    static let idleAfter: TimeInterval = 5 * 60
    /// Checks come on the minute's tick, so one that's a few seconds short of due still goes.
    private static let slack: TimeInterval = 5

    /// Whether the minute's tick at `now` should check, given the last touch and the last check.
    static func isDue(now: Date, touched: Date, checked: Date) -> Bool {
        now.timeIntervalSince(touched) < idleAfter || now.timeIntervalSince(checked) >= idleAfter - slack
    }

    /// Whether a touch at `now` ends a stretch without one, so the app should check now rather than at the next tick.
    static func returns(now: Date, touched: Date) -> Bool {
        now.timeIntervalSince(touched) >= idleAfter
    }
}
