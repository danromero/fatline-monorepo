import SwiftUI

// Joining a network on iPhone: getting started, with no network here yet, and Add Network from the
// network menu. `NetworkJoiner` holds their logic.

/// Setup on iPhone with no network on it: the splash, then an invite link or a sign-in to a network
/// you're in (`NoInviteStep`), then the join's own steps.
struct GettingStarted: View {
    private enum Step: Hashable {
        case address
        case join(NetworkJoiner.Step)
    }

    @Environment(NetworkModel.self) private var networks
    @State private var path: [Step] = []
    @State private var joiner = NetworkJoiner()

    var body: some View {
        NavigationStack(path: $path) {
            WelcomeSplash { path = [.address] }
                .navigationDestination(for: Step.self) { step in
                    switch step {
                    case .address:
                        NoInviteStep(joiner: joiner)
                    case .join(let step):
                        NetworkJoinStep(step: step, joiner: joiner, finish: finish)
                    }
                }
        }
        .tint(FatlineStyle.action)
        .onAppear {
            joiner.model = networks
            joiner.push = { path.append(.join($0)) }
            joiner.backToAddress = { path = [.address] }
            joiner.pop = { if !path.isEmpty { path.removeLast() } }
            joiner.finish = finish
        }
    }

    /// In or waiting shows the network, which takes over from setup. Not approved goes back to the address.
    private func finish(_ result: NetworkModel.JoinResult) {
        switch result.status {
        case .approved, .pending:
            networks.select(result.host)
        case .refused:
            networks.forget(result.host)
            path = [.address]
        }
    }
}

/// The first screen: the portal, Fatline, and Continue.
struct WelcomeSplash: View {
    let next: () -> Void

    var body: some View {
        VStack(spacing: 16) { // layout-ok: the splash's mark, name and notice, unchanged since Welcome was approved
            Image("Portal")
                .resizable()
                .frame(width: 128, height: 128) // layout-ok: the splash's mark
                .clipShape(.rect(cornerRadius: 32)) // layout-ok: the splash's mark, a quarter of its side
                .accessibilityHidden(true)
            Text("Fatline")
                .font(FatlineStyle.display)
                .tracking(-0.8)
                .accessibilityAddTraits(.isHeader)
        }
        .padding(.horizontal, FatlineStyle.screenGutter)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .foregroundStyle(FatlineStyle.ink)
        .background(FatlineStyle.paper.ignoresSafeArea())
        .fatlineBottomAction {
            Button {
                Platform.haptic(.tap)
                next()
            } label: {
                Text("Continue").frame(maxWidth: .infinity)
            }
            .buttonStyle(FatlinePrimaryButton())
            .keyboardShortcut(.defaultAction)
            .accessibilityIdentifier("welcome-continue")
        }
        .fatlineStepBar()
        // The splash has nothing to put in the bar, so it doesn't take up the room.
        .toolbar(.hidden, for: .navigationBar)
    }
}

/// Add Network from the Networks sheet: the join steps in a full-screen cover. Back on the address
/// closes it; in or waiting shows the network, and not approved forgets it.
struct AddNetworkFlow: View {
    let close: () -> Void

    @Environment(NetworkModel.self) private var networks
    @State private var path: [NetworkJoiner.Step] = []
    @State private var joiner = NetworkJoiner()

    var body: some View {
        NavigationStack(path: $path) {
            NetworkAddressStep(joiner: joiner, back: close)
                .navigationDestination(for: NetworkJoiner.Step.self) { step in
                    NetworkJoinStep(step: step, joiner: joiner, finish: finish)
                }
        }
        .tint(FatlineStyle.action)
        .onAppear {
            joiner.model = networks
            joiner.push = { path.append($0) }
            joiner.backToAddress = { path.removeAll() }
            joiner.pop = { if !path.isEmpty { path.removeLast() } }
            joiner.finish = finish
            // Opened by a link to a post in a network this iPhone isn't in.
            if joiner.address.isEmpty, let link = networks.linkedPost { joiner.address = link.host }
            takeInvite()
            // A way in that stopped, as when the app was killed mid-join: it finishes rather than starting
            // over, by itself when it's a recent account, and after asking otherwise.
            if path.isEmpty, let kept = networks.keptEntry {
                path = [kept.ask ? .askFinishing(kept.entry.host) : .finishing(kept.entry.host, nil)]
            }
        }
        // An invite's link arrived while Add Network was already open.
        .onChange(of: networks.linkedInvite) { _, invite in
            if invite != nil { takeInvite() }
        }
        .onDisappear(perform: networks.addNetworkClosed)
    }

    /// Opened by an invite's link: the code goes in, and the steps go on to the invite's own, so the
    /// address step is only what Back leads to.
    private func takeInvite() {
        guard let invite = networks.takeLinkedInvite() else { return }
        path.removeAll()
        joiner.address = invite.typed
        joiner.next()
    }

    private func finish(_ result: NetworkModel.JoinResult) {
        switch result.status {
        case .approved, .pending: networks.select(result.host)
        case .refused: networks.forget(result.host)
        }
        close()
    }
}

/// The steps after the address: an account's first run from an invite, or a sign-in.
private struct NetworkJoinStep: View {
    let step: NetworkJoiner.Step
    let joiner: NetworkJoiner
    let finish: (NetworkModel.JoinResult) -> Void

    var body: some View {
        switch step {
        // An account the network keeps (FirstRun): after the picture, the network shows, and its welcome
        // and notifications steps show over its feed.
        case .invited(let preview):
            AccountInviteStep(preview: preview, joiner: joiner)
        case .username(let preview):
            UsernameStep(preview: preview, joiner: joiner)
        case .passkey(let result, let preview):
            PasskeyStep(result: result, preview: preview, joiner: joiner)
        case .picture(let result, let preview):
            PictureStep(result: result, preview: preview, finish: finish)
        case .signIn(let signIn):
            NewDeviceStep(signIn: signIn, joiner: joiner, finish: finish)
        case .finishing(let host, let preview):
            FinishingStep(host: host, preview: preview, joiner: joiner, finish: finish)
        case .askFinishing(let host):
            FinishingStep(host: host, preview: nil, asking: true, joiner: joiner, finish: finish)
        }
    }
}
