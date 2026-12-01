import Foundation

/// Errors this app showed from a network, each sent to that network's admin as one line
/// (`POST /errors`, docs/NETWORK.md, Errors from the apps). iPhone only: the Mac is on hold.
///
/// - Nothing goes for not reaching the network, and nothing waits to go later: a report that doesn't
///   get through is dropped.
/// - The same words from the same network go once in `quiet`, so a poll that keeps failing, or an error
///   the client reported and a screen then shows, sends one.
/// - At most `hourly` an hour to a network, whatever they say.
final class NetworkErrorReports: @unchecked Sendable {
    static let shared = NetworkErrorReports()
    static let quiet: TimeInterval = 5 * 60
    static let hourly = 30

    private let lock = NSLock()
    /// When each network and words last went.
    private var sent: [String: Date] = [:]
    /// When each network's reports in the last hour went.
    private var recent: [String: [Date]] = [:]

    /// Whether `failure` should go to `host` now. A yes counts it as sent.
    func shouldSend(_ failure: NetworkFailure, to host: String, now: Date = .now) -> Bool {
        lock.withLock {
            let key = "\(host)\n\(failure.message)"
            if let last = sent[key], now.timeIntervalSince(last) < Self.quiet { return false }
            let hour = (recent[host] ?? []).filter { now.timeIntervalSince($0) < 3600 }
            guard hour.count < Self.hourly else {
                recent[host] = hour
                return false
            }
            sent = sent.filter { now.timeIntervalSince($0.value) < Self.quiet }
            sent[key] = now
            recent[host] = hour + [now]
            return true
        }
    }

    /// Sends `failure` to the network `membership` belongs to, signed in as it is, in the background.
    func report(_ failure: NetworkFailure, membership: NetworkMembership) {
        guard membership.status == .approved, membership.token != nil, shouldSend(failure, to: membership.host) else { return }
        let failure = NetworkFailure(message: String(failure.message.prefix(300)), request: failure.request.map { String($0.prefix(120)) },
                                     status: failure.status)
        Task.detached(priority: .utility) {
            try? await NetworkClient(membership: membership).reportError(failure)
        }
    }

    /// For an error a screen shows that may not have come from a request, such as a post the app couldn't
    /// make. Not reaching the network, a session that ended, and a request called off go to no one.
    func report(_ error: any Error, membership: NetworkMembership?) {
        guard let membership, !(error is CancellationError) else { return }
        if let error = error as? NetworkError, error != .notSignedIn, error != .unreachable, error != .refused {
            guard let (status, message) = error.answered, status != 426 else { return }
            report(NetworkFailure(message: message, status: status == 0 ? nil : status), membership: membership)
        } else if let refusal = error as? NetworkRefusal {
            // What sign-in and join throw, with the network's code: filtered as a read's errors are.
            guard refusal.isReportable else { return }
            report(NetworkFailure(message: refusal.message, status: refusal.status), membership: membership)
        } else if !(error is NetworkError) {
            report(NetworkFailure(message: error.localizedDescription), membership: membership)
        }
    }
}
