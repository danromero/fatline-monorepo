import Foundation

// Joining a network, the way setup works: an invite opens an account the network keeps (a username, a
// passkey, a picture), and a network you're in already takes your passkey or a welcome-back link. Each
// app draws the steps; this is their logic.

/// What the join steps share: the address, what's happening, and what went wrong.
@MainActor
@Observable
final class NetworkJoiner {
    enum Step: Hashable {
        /// An invite that opens an account the network keeps (docs/NETWORK.md, Accounts): who invited
        /// you, then a username, a passkey and your picture.
        case invited(Preview)
        case username(Preview)
        case passkey(NetworkModel.JoinResult, Preview)
        case picture(NetworkModel.JoinResult, Preview)
        /// Signing in on a new device to a network that keeps accounts: its address, and what an invite
        /// said of it, when one did.
        case signIn(SignIn)
        /// A way in under way on this host, kept from before a failure or a killed app: it finishes,
        /// with Try Again, and the invite's preview when the flow has one.
        case finishing(String, Preview?)
        /// The same, found on launch, asking first: "Finish opening @ada?" with Continue and Start Over.
        case askFinishing(String)
    }

    /// The network a new device signs in to.
    struct SignIn: Hashable, Sendable {
        let host: String
        var name: String?
        var icon: String?
    }

    /// Which network an invite names, before anything about the device is sent: its name and picture,
    /// and who made it, or why the code can't let anyone in.
    struct Preview: Hashable, Sendable {
        let host: String
        let hasInvite: Bool
        var name: String?
        var icon: String?
        /// Who made the invite, when the network says and it's shaped like a username.
        var invitedBy: String?
        /// Why the invite can't let this account in, when it can't.
        var problem: InviteProblem?
        /// The invite code, and the ticket for asking about names, when it opens an account the network keeps.
        var code: String?
        var ticket: String?

        var opensAccount: Bool { code != nil && ticket != nil }

        enum InviteProblem: Hashable, Sendable {
            case used
            case expired
            case unknown
            /// Made for another account, by its username.
            case forSomeoneElse(String?)

            /// What the address step says, under the address.
            var words: String {
                switch self {
                case .used: "This invite was already used."
                case .expired: "This invite expired."
                case .unknown: "That invite code isn’t valid."
                case .forSomeoneElse(let username): username.map { "This invite is for @\($0)." } ?? "This invite is for someone else."
                }
            }
        }

        /// The name to show, checked as for a network joined, so it can't pass for another.
        static func make(host: String, invite: NetworkInvite?, others: [NetworkMembership]) -> Preview {
            guard let invite else { return Preview(host: host, hasInvite: false) }
            return Preview(host: host, hasInvite: true,
                           name: NetworkMembership.acceptedName(invite.name, host: host, others: others),
                           icon: invite.icon, invitedBy: invite.invitedBy.flatMap(Self.username))
        }

        /// What a code's lookup shows to the account `fid`: the network, or why the code won't let them in.
        static func make(host: String, lookup: InviteLookup, fid: UInt64?, others: [NetworkMembership]) -> Preview {
            switch lookup {
            case .live(let invite):
                if let only = invite.forFid, only != fid {
                    return Preview(host: host, hasInvite: false, problem: .forSomeoneElse(invite.forUsername.flatMap(Self.username)))
                }
                return make(host: host, invite: invite, others: others)
            case .used: return Preview(host: host, hasInvite: false, problem: .used)
            case .expired: return Preview(host: host, hasInvite: false, problem: .expired)
            case .unknown: return Preview(host: host, hasInvite: false, problem: .unknown)
            }
        }

        /// A username the app will show: lowercase letters, digits, hyphens, and dots, so a
        /// network can't put words such as "Apple" where a name goes.
        static func username(_ text: String) -> String? {
            let allowed = Set("abcdefghijklmnopqrstuvwxyz0123456789-.")
            guard (1...64).contains(text.count), text.first != ".", text.first != "-", text.allSatisfy(allowed.contains) else { return nil }
            return text
        }
    }

    var address = ""
    private(set) var joining = false
    /// Reading the invite code's network.
    private(set) var checking = false
    var error: String?

    /// Set once the view that runs the steps appears.
    var model: NetworkModel?
    /// Moves the flow on, and back to the address after a failure there.
    var push: (Step) -> Void = { _ in }
    var backToAddress: () -> Void = {}
    /// Back one step, as from finishing to the username a refusal sends you back to.
    var pop: () -> Void = {}
    /// Ends the flow on a network: in, waiting, or one this device was in already.
    var finish: (NetworkModel.JoinResult) -> Void = { _ in }
    /// Why the network turned down the username just sent, shown under it until it changes.
    var accountRefusal: String?

    var canContinue: Bool { !joining && !checking && !address.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    /// From the address on. With a code, the network is asked what its invite page shows; nothing about
    /// this account or device reaches the network until a username is picked. An address alone signs in
    /// to a network that keeps accounts. A welcome-back link pasted here signs in with it.
    /// The step for a way in found kept on this device: its question first ("Finish signing in as @ada?")
    /// when it wouldn't carry on by itself at launch, since someone else may have left it.
    func pushKept(_ host: String) {
        let asks = model?.pendingEntry(host).map { $0.onLaunch() != .run } ?? false
        push(asks ? .askFinishing(host) : .finishing(host, nil))
    }

    func next() {
        guard canContinue, let model else { return }
        // A way in kept on this device finishes, or starts over, before any other begins: an invite, a
        // pasted link or an address all lead to it first.
        if let kept = model.pendingHosts.first {
            pushKept(kept)
            return
        }
        if let welcomeBack = WelcomeBackLink(address) {
            openWelcomeBack(welcomeBack)
            return
        }
        guard let host = NetworkModel.parse(address).host else {
            error = "Use the format server.example or CODE@server.example."
            return
        }
        // In already: that network shows, and nothing is sent that could replace its membership.
        if let already = model.alreadyIn(host) {
            finish(already)
            return
        }
        let hasCode = NetworkModel.parse(address).invite != nil
        checking = true
        Task {
            defer { checking = false }
            if hasCode {
                guard let preview = await preview() else { return }
                // A way in already under way here finishes rather than starting over.
                if model.pendingEntry(host) != nil {
                    push(.finishing(host, preview.opensAccount ? preview : nil))
                } else if preview.opensAccount {
                    push(.invited(preview))
                } else if let problem = preview.problem {
                    error = "\(problem.words) Ask whoever sent it for a new one."
                } else {
                    // A network whose server is from before accounts: its invites joined Farcaster accounts.
                    error = "\(host) needs a newer server before it can take this invite. Ask whoever runs it."
                }
            } else if model.pendingEntry(host) != nil {
                push(.finishing(host, nil))
            } else {
                switch await model.checkAccounts(host) {
                case true?: push(.signIn(SignIn(host: host)))
                case false?: error = "\(host) needs a newer server before you can sign in. Ask whoever runs it."
                case nil: error = "Couldn’t reach \(host). Check the address, or open the invite link you were sent."
                }
            }
        }
    }

    /// Opens an account with the invite and the username, then the passkey step. An answer that doesn't
    /// come goes to finishing, which resends the same; a refusal comes back here with the network's words.
    func openAccount(_ preview: Preview, username: String) {
        guard !joining, let model, let code = preview.code else { return }
        error = nil
        accountRefusal = nil
        joining = true
        Task {
            defer { joining = false }
            do {
                let result = try await model.openAccount(host: preview.host, invite: code, username: username)
                guard result.status == .approved, !result.alreadyIn else {
                    finish(result)
                    return
                }
                push(.passkey(result, preview))
            } catch NetworkEntryError.refused(let words) {
                accountRefusal = words
            } catch NetworkEntryError.unfinished, NetworkEntryError.notKept {
                push(.finishing(preview.host, preview))
            } catch NetworkEntryError.kept(let host) {
                push(.finishing(host, nil))
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    /// A welcome-back link the admin made: this device signs in as that member, then the picture step
    /// is skipped, since they're someone already.
    private func openWelcomeBack(_ link: WelcomeBackLink) {
        guard let model else { return }
        error = nil
        checking = true
        Task {
            defer { checking = false }
            do {
                finish(try await model.openWelcomeBack(host: link.host, code: link.code))
            } catch NetworkEntryError.unfinished, NetworkEntryError.notKept {
                push(.finishing(link.host, nil))
            } catch NetworkEntryError.kept(let host) {
                push(.finishing(host, nil))
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    /// What the invite step shows for the address, or nil with `error` set.
    private func preview() async -> Preview? {
        guard let model else { return nil }
        let (host, code) = NetworkModel.parse(address)
        guard let host else { return nil }
        guard let code else { return .make(host: host, invite: nil, others: model.memberships) }
        do {
            let lookup = try await NetworkClient.invite(host: host, code: code)
            var preview = Preview.make(host: host, lookup: lookup, fid: nil, others: model.memberships)
            if case .live(let invite) = lookup, invite.opensAccount {
                preview.code = code
                preview.ticket = invite.ticket
            }
            return preview
        } catch {
            self.error = error.localizedDescription
            return nil
        }
    }
}

/// A welcome-back link the admin made (docs/NETWORK.md, Welcome-back links): `https://<host>/b#<code>`,
/// the code after the `#` so no server's log sees it. Pasted where an invite goes.
struct WelcomeBackLink: Equatable, Sendable {
    let host: String
    let code: String

    init?(_ text: String) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let parts = URLComponents(string: trimmed), parts.scheme == "https", parts.path == "/b",
              let code = parts.fragment, InviteLink.isCode(code), let hostName = parts.host,
              let host = NetworkMessages.host(from: parts.port.map { "\(hostName):\($0)" } ?? hostName) else { return nil }
        self.host = host
        self.code = code
    }
}
