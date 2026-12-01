import SwiftUI

/// Shown once over a network, the first time this iPhone hears it left Farcaster while in it
/// (`NetworkModel.leftFarcasterDue`; docs/NETWORK.md, Leaving Farcaster). For a member who came with
/// Farcaster: their account is the network's now, a passkey is their way onto a new device, and posts there
/// are checked against the devices the network let in. For one whose account the network always kept, only
/// the last changed: the app now takes the network's word for every member, not just accounts like theirs.
/// Hearing that the network left and showing this go together, so no network stops being checked against
/// Farcaster without its members seeing it. Drawn on the
/// [canvas](https://claude.ai/artifact/U2abSZTt991zDnKcLNfyun) the owner approved on November 29, 2026, on
/// the passkey prompt's layout. Continue, Not Now, or a passkey saved and then Continue spends it.
struct LeftFarcasterScreen: View {
    let membership: NetworkMembership
    @State var hasPasskey: Bool
    let done: () -> Void

    @Environment(NetworkModel.self) private var model
    @State private var saving = false
    @State private var error: String?

    private var title: String { membership.title }
    /// An account the network always kept, with no recovery phrase to stop working.
    private var own: Bool { membership.hasOwnDevice }
    private var checkedLine: String {
        own ? "Posts here are now checked against the devices \(title) let in, for every member, not against Farcaster."
            : "Posts here are now checked against the devices \(title) let in, not against Farcaster."
    }
    /// Only the app's own passkey sheet saves one from here (PasskeySheet).
    private var canSave: Bool { PasskeySheet.canUseOwnSheet(membership.host) }

    var body: some View {
        FirstRunPage(hasBack: false) {
            NetworkMark(name: title, icon: membership.icon, size: FatlineStyle.welcomeMark)
                .padding(.bottom, FatlineStyle.welcomeSection)
            FirstRunTitle(title: "\(title) left Farcaster",
                          detail: own ? "Members who came with Farcaster now have accounts here like yours."
                                      : "Your account here is \(title)’s now. Your name, picture and posts stay.")
            WaysBackIn(note: hasPasskey ? checkedLine : "Without a passkey, a new phone needs \(title)’s admin. \(checkedLine)") {
                WayBackIn(symbol: "key", title: "Passkey", value: hasPasskey ? "Signs you in on a new phone or browser" : "Not saved yet",
                          dimmed: !hasPasskey)
                WayBackInDivider()
                WayBackIn(symbol: "iphone", title: "This iPhone", value: "Signed in")
                if !own {
                    WayBackInDivider()
                    WayBackIn(symbol: "text.alignleft", title: "Recovery phrase", value: "No longer signs you in here", dimmed: true)
                }
            }
        } actions: {
            FirstRunError(text: error)
            if hasPasskey || !canSave {
                Button(action: finish) {
                    Text("Continue").frame(maxWidth: .infinity)
                }
                .buttonStyle(FatlinePrimaryButton())
                .accessibilityIdentifier("left-farcaster-continue")
            } else {
                Button(action: save) {
                    Text(saving ? "Saving…" : "Save a Passkey").frame(maxWidth: .infinity)
                }
                .buttonStyle(FatlinePrimaryButton(isWorking: saving))
                .disabled(saving)
                .accessibilityIdentifier("left-farcaster-save")
                Button("Not Now", action: finish)
                    .buttonStyle(FirstRunQuietButton())
                    .disabled(saving)
                    .accessibilityIdentifier("left-farcaster-not-now")
            }
        }
        .tint(FatlineStyle.action)
    }

    private func finish() {
        model.leftFarcasterSeen(membership.host)
        done()
    }

    private func save() {
        saving = true
        error = nil
        Task {
            defer { saving = false }
            do {
                _ = try await model.makePasskey(on: membership.host, label: PasskeySheet.deviceLabel) { try await PasskeySheet.make($0) }
                Platform.haptic(.done)
                hasPasskey = true
            } catch PasskeySheet.Problem.cancelled {
                return
            } catch {
                Platform.haptic(.problem)
                self.error = error.localizedDescription
            }
        }
    }
}
