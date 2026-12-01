import PhotosUI
import SwiftUI

// The first run for a network that keeps its own accounts (design/relaunch-plan.md, A3), from the
// relaunch canvas the owner approved on November 28, 2026: an invite, a username, a passkey, your
// picture, then the network's own welcome and notifications steps. No recovery phrase and no Farcaster
// account. Also the screen for someone with no invite, and signing in on a new device with a passkey.
// The screens share the welcome's layout: the 72 mark, 32 margins, 44 tiles and 44-point controls.

/// A first-run screen: its content from the welcome's top, and its buttons at the bottom.
struct FirstRunPage<Content: View, Actions: View>: View {
    /// Whether the bar shows a back button. Without one it takes no room, so the content starts at the
    /// welcome's own top, and the title sits in the same place either way.
    var hasBack = true
    @ViewBuilder let content: () -> Content
    @ViewBuilder let actions: () -> Actions

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) { content() }
                .padding(.horizontal, FatlineStyle.welcomeMargin)
                .padding(.top, hasBack ? FatlineStyle.firstRunTop : FatlineStyle.welcomeTop)
                .padding(.bottom, FatlineStyle.welcomeSection)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .scrollBounceBehavior(.basedOnSize)
        .scrollDismissesKeyboard(.interactively)
        .fatlineBottomAction(gutter: FatlineStyle.welcomeMargin, bottom: FatlineStyle.welcomeMargin) {
            VStack(spacing: FatlineStyle.groupGap) { actions() }
        }
        .foregroundStyle(FatlineStyle.ink)
        .background(FatlineStyle.paper.ignoresSafeArea())
        .fatlineStepBar()
    }
}

/// The big title, and the line under it.
struct FirstRunTitle: View {
    let title: String
    var detail: String?

    var body: some View {
        VStack(alignment: .leading, spacing: FatlineStyle.itemGap) {
            Text(verbatim: title)
                .font(FatlineStyle.display)
                .tracking(-0.8)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            if let detail {
                Text(verbatim: detail)
                    .font(FatlineStyle.body)
                    .foregroundStyle(FatlineStyle.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

/// One of the welcome's lines: a symbol in a tile, a title, and a sentence.
struct FirstRunLine: View {
    let symbol: String
    let title: String
    let detail: String
    /// A link after the sentence, such as Start your own's How it works.
    var link: (title: String, url: URL)? = nil

    var body: some View {
        HStack(alignment: .top, spacing: FatlineStyle.welcomeTileGap) {
            Image(systemName: symbol)
                .font(FatlineStyle.rowGlyph)
                .foregroundStyle(FatlineStyle.action)
                .frame(width: FatlineStyle.welcomeTile, height: FatlineStyle.welcomeTile)
                .background(FatlineStyle.quiet, in: .rect(cornerRadius: FatlineStyle.welcomeTileRadius, style: .continuous))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: FatlineStyle.castGap) {
                Text(verbatim: title).font(FatlineStyle.bodyStrong)
                if let link {
                    // The link is the sentence's last words, as on the canvas, and opens in Safari.
                    Text("\(Text(verbatim: detail).foregroundStyle(FatlineStyle.secondary)) \(Text(.init("[\(link.title)](\(link.url.absoluteString))")).font(FatlineStyle.bodyStrong))")
                        .font(FatlineStyle.body)
                        .tint(FatlineStyle.ink)
                } else {
                    Text(verbatim: detail)
                        .font(FatlineStyle.body)
                        .foregroundStyle(FatlineStyle.secondary)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: link == nil ? .combine : .contain)
    }
}

/// The welcome's lines, 24 apart, 32 under what's above them.
struct FirstRunLines<Content: View>: View {
    @ViewBuilder let content: () -> Content

    var body: some View {
        VStack(alignment: .leading, spacing: FatlineStyle.welcomeLines) { content() }
            .padding(.top, FatlineStyle.welcomeSection)
    }
}

/// The 72-point mark with a symbol in it, on `quiet`, or on ink when `filled`.
struct FirstRunSymbolMark: View {
    let symbol: String
    var filled = false

    var body: some View {
        Image(systemName: symbol)
            .font(FatlineStyle.welcomeMarkGlyph)
            .foregroundStyle(filled ? FatlineStyle.actionInk : FatlineStyle.action)
            .frame(width: FatlineStyle.welcomeMark, height: FatlineStyle.welcomeMark)
            .background(filled ? FatlineStyle.action : FatlineStyle.quiet,
                        in: .rect(cornerRadius: FatlineStyle.welcomeMark * FatlineStyle.markRadiusRatio, style: .continuous))
            .accessibilityHidden(true)
    }
}

/// A screen's second button, under the first: words alone, the same 44 points tall.
struct FirstRunQuietButton: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(FatlineStyle.bodyStrong)
            .foregroundStyle(FatlineStyle.ink)
            .frame(maxWidth: .infinity, minHeight: FatlineStyle.regularButtonHeight)
            .contentShape(.capsule)
            .opacity(configuration.isPressed ? 0.6 : 1)
    }
}

/// The small line under a screen's button, with a link in it: "Already a member? Sign in".
struct FirstRunFootnote: View {
    let text: String
    let link: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text("\(Text(verbatim: text).foregroundStyle(FatlineStyle.secondary)) \(Text(verbatim: link).font(FatlineStyle.metaStrong).foregroundStyle(FatlineStyle.ink))")
                .font(FatlineStyle.meta)
                .frame(maxWidth: .infinity, minHeight: FatlineStyle.buttonHitHeight)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }
}

/// An error under a screen's content.
struct FirstRunError: View {
    let text: String?

    var body: some View {
        if let text {
            Text(verbatim: text)
                .font(FatlineStyle.meta)
                .foregroundStyle(FatlineStyle.danger)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity)
                .multilineTextAlignment(.center)
        }
    }
}

// MARK: 1 Invite

/// An invite that opens an account: who invited you to which network, before anything is sent.
struct AccountInviteStep: View {
    let preview: NetworkJoiner.Preview
    let joiner: NetworkJoiner

    private var name: String { preview.name ?? preview.host }

    var body: some View {
        FirstRunPage {
            NetworkMark(name: name, icon: preview.icon, size: FatlineStyle.welcomeMark)
                .padding(.bottom, FatlineStyle.welcomeSection)
            // The network's own name, with its address under it, so a network can't pass for another.
            FirstRunTitle(title: preview.invitedBy.map { "\($0) invited you to \(name)" } ?? "You’re invited to \(name)",
                          detail: "A private network at \(preview.host).")
            FirstRunLines {
                // The invite's answer says nothing of how long posts last or how many members there are,
                // so these lines don't either.
                FirstRunLine(symbol: "lock", title: "Invite only", detail: "Only members can read it.")
                FirstRunLine(symbol: "person", title: "No email, no phone number",
                             detail: "You pick a username. That’s all the network keeps about you.")
            }
        } actions: {
            Button { joiner.push(.username(preview)) } label: {
                Text("Join \(name)").lineLimit(1).frame(maxWidth: .infinity)
            }
            .buttonStyle(FatlinePrimaryButton())
            .accessibilityIdentifier("account-join")
            FirstRunFootnote(text: "Already a member?", link: "Sign in") {
                joiner.push(.signIn(.init(host: preview.host, name: preview.name, icon: preview.icon)))
            }
            .accessibilityIdentifier("account-sign-in")
        }
    }
}

// MARK: 2 Username

/// Pick a username, checked with the network as it's typed.
struct UsernameStep: View {
    let preview: NetworkJoiner.Preview
    @Bindable var joiner: NetworkJoiner

    @State private var typed = ""
    @State private var check: NetworkUsernameCheck?
    @State private var checking = false
    /// The ticket for asking about names: the invite's, then a new one once it runs out.
    @State private var ticket: String?
    @FocusState private var focused: Bool

    private var name: String { preview.name ?? preview.host }
    /// The answer is about what's typed now.
    private var current: NetworkUsernameCheck? {
        check.flatMap { $0.name == NetworkUsername.key(typed) ? $0 : nil }
    }
    private var canContinue: Bool { current?.free == true && !joiner.joining }

    var body: some View {
        FirstRunPage {
            FirstRunTitle(title: "Pick a username", detail: "It’s how people in \(name) see and mention you.")
            VStack(alignment: .leading, spacing: FatlineStyle.itemGap) {
                Text("Username")
                    .font(FatlineStyle.metaStrong)
                    .foregroundStyle(FatlineStyle.secondary)
                HStack(spacing: FatlineStyle.castGap) {
                    Text(verbatim: "@")
                        .font(FatlineStyle.body)
                        .foregroundStyle(FatlineStyle.secondary)
                        .accessibilityHidden(true)
                    TextField("Username", text: $typed)
                        .font(FatlineStyle.body)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .submitLabel(.continue)
                        .focused($focused)
                        .onSubmit(next)
                        .accessibilityIdentifier("account-username")
                    if current?.free == true {
                        Image(systemName: "checkmark")
                            .font(FatlineStyle.bodyStrong)
                            .foregroundStyle(FatlineStyle.action)
                            .accessibilityLabel("Free")
                    } else if checking {
                        ProgressView().controlSize(.small)
                    }
                }
                .padding(.horizontal, FatlineStyle.groupGap)
                .frame(minHeight: FatlineStyle.regularButtonHeight)
                .overlay {
                    RoundedRectangle(cornerRadius: FatlineStyle.welcomeTileRadius, style: .continuous)
                        .strokeBorder(FatlineStyle.outline, lineWidth: 1)
                }
                Text(verbatim: joiner.accountRefusal ?? current.map { NetworkUsername.words(for: $0, network: name) } ?? "Letters, numbers and hyphens, up to 20.")
                    .font(FatlineStyle.meta)
                    .foregroundStyle(joiner.accountRefusal == nil ? FatlineStyle.secondary : FatlineStyle.danger)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("account-username-note")
            }
            .padding(.top, FatlineStyle.welcomeSection)
        } actions: {
            FirstRunError(text: joiner.error)
            Button(action: next) {
                Text(joiner.joining ? "Joining…" : "Continue").frame(maxWidth: .infinity)
            }
            .buttonStyle(FatlinePrimaryButton(isWorking: joiner.joining))
            .disabled(!canContinue)
            .accessibilityIdentifier("account-continue")
        }
        .onAppear { joiner.error = nil }
        .task {
            try? await Task.sleep(for: .milliseconds(150))
            focused = true
        }
        // Asks once typing pauses, so each letter isn't a request.
        .onChange(of: typed) { joiner.accountRefusal = nil }
        .task(id: typed) {
            joiner.error = nil
            let name = NetworkUsername.key(typed)
            guard !name.isEmpty, let start = ticket ?? preview.ticket else { return }
            do { try await Task.sleep(for: .milliseconds(350)) } catch { return }
            checking = true
            defer { checking = false }
            do {
                let answer: NetworkUsernameCheck
                do {
                    answer = try await NetworkClient.checkUsername(name, host: preview.host, ticket: start)
                } catch NetworkError.notSignedIn {
                    // The ticket lasts half an hour: the invite's page gives a new one, and the name is asked once more.
                    guard let fresh = await freshTicket() else { throw NetworkError.notSignedIn }
                    ticket = fresh
                    answer = try await NetworkClient.checkUsername(name, host: preview.host, ticket: fresh)
                }
                if !Task.isCancelled { check = answer }
            } catch is CancellationError {
                return
            } catch NetworkError.notSignedIn {
                if !Task.isCancelled { joiner.error = "This invite can’t check names any more. Open it again." }
            } catch {
                if !Task.isCancelled { joiner.error = error.localizedDescription }
            }
        }
    }

    private func next() {
        guard canContinue else { return }
        Platform.haptic(.tap)
        joiner.openAccount(preview, username: typed)
    }

    /// The invite read again, for a new ticket.
    private func freshTicket() async -> String? {
        guard let code = preview.code, case .live(let invite)? = try? await NetworkClient.invite(host: preview.host, code: code),
              invite.opensAccount else { return nil }
        return invite.ticket
    }
}

// MARK: 3 Passkey

/// Save a passkey for this network, or Not Now. A host the app's own sheet can't serve offers Not Now alone.
struct PasskeyStep: View {
    let result: NetworkModel.JoinResult
    let preview: NetworkJoiner.Preview
    let joiner: NetworkJoiner

    @Environment(NetworkModel.self) private var model
    @State private var saving = false
    @State private var error: String?

    private var canSave: Bool { PasskeySheet.canUseOwnSheet(result.host) }
    private var handle: String { result.username.map { "@\($0)" } ?? "you" }
    /// Who lets you back in without one: whoever sent the invite, by the invite's own word.
    private var wayBack: String { preview.invitedBy ?? "the admin" }

    var body: some View {
        FirstRunPage(hasBack: false) {
            FirstRunSymbolMark(symbol: "key")
                .padding(.bottom, FatlineStyle.welcomeSection)
            if canSave {
                FirstRunTitle(title: "Save a passkey",
                              detail: "It’s how you get back in as \(handle) on a new phone or on the web. No password, and nothing to remember.")
                FirstRunLines {
                    FirstRunLine(symbol: "faceid", title: "Face ID is the key",
                                 detail: "Your iPhone keeps it and syncs it to your other devices.")
                    FirstRunLine(symbol: "person", title: "Without one, \(wayBack) is the way back",
                                 detail: "Lose this phone or delete the app with no passkey, and only the admin can let you in again.")
                }
            } else {
                // A network off fatline.tech: its passkeys need the system's web sheet on the network's own
                // page, which networks don't serve yet (PasskeySheet). Nothing here says otherwise.
                FirstRunTitle(title: "Keep this iPhone",
                              detail: "Passkeys for \(result.host) aren’t in the app yet.")
                FirstRunLines {
                    FirstRunLine(symbol: "person", title: "\(wayBack.prefix(1).uppercased() + wayBack.dropFirst()) is the way back",
                                 detail: "Lose this phone or delete the app, and only the admin can let you in again.")
                }
            }
        } actions: {
            FirstRunError(text: error)
            if canSave {
                Button(action: save) {
                    Text(saving ? "Saving…" : "Save a Passkey").frame(maxWidth: .infinity)
                }
                .buttonStyle(FatlinePrimaryButton(isWorking: saving))
                .disabled(saving)
                .accessibilityIdentifier("passkey-save")
                Button("Not Now", action: notNow)
                    .buttonStyle(FirstRunQuietButton())
                    .disabled(saving)
                    .accessibilityIdentifier("passkey-not-now")
            } else {
                Button("Not Now", action: notNow)
                    .buttonStyle(FatlinePrimaryButton())
                    .accessibilityIdentifier("passkey-not-now")
            }
        }
        // In now: Back would lead to a username that's taken by you.
        .navigationBarBackButtonHidden(true)
    }

    private func save() {
        saving = true
        error = nil
        Task {
            defer { saving = false }
            do {
                _ = try await model.makePasskey(on: result.host, label: PasskeySheet.deviceLabel) { try await PasskeySheet.make($0) }
                Platform.haptic(.done)
                joiner.push(.picture(result, preview))
            } catch PasskeySheet.Problem.cancelled {
                return
            } catch {
                Platform.haptic(.problem)
                self.error = error.localizedDescription
            }
        }
    }

    private func notNow() {
        model.passkeyAsked(result.host)
        joiner.push(.picture(result, preview))
    }
}

// MARK: 4 Picture

/// Your generated picture, as the feed shows it, with Add a Photo.
struct PictureStep: View {
    let result: NetworkModel.JoinResult
    let preview: NetworkJoiner.Preview
    let finish: (NetworkModel.JoinResult) -> Void

    @Environment(NetworkModel.self) private var model
    @State private var picked: PhotosPickerItem?
    @State private var photo: CGImage?
    @State private var uploading = false
    @State private var error: String?
    @State private var gifTooLarge = false

    private var username: String { result.username ?? "" }
    private var name: String { result.name ?? preview.name ?? result.host }
    private var generated: GeneratedPicture { GeneratedPicture(username: result.username, fid: result.fid ?? 0) }

    var body: some View {
        FirstRunPage(hasBack: false) {
            FirstRunTitle(title: username.isEmpty ? "This is you" : "This is you, @\(username)",
                          detail: "Every username gets its own colors. Add a photo now, or any time from your profile.")
            VStack(spacing: FatlineStyle.gutter) {
                face(FatlineStyle.firstRunPicture)
                    .accessibilityLabel(photo == nil ? "\(username)’s generated picture" : "Your photo")
                Text(verbatim: username).font(FatlineStyle.bodyStrong)
            }
            .frame(maxWidth: .infinity)
            .padding(.top, FatlineStyle.firstRunPictureGap)
            VStack(alignment: .leading, spacing: FatlineStyle.itemGap) {
                Text("How it looks in the feed")
                    .font(FatlineStyle.metaStrong)
                    .foregroundStyle(FatlineStyle.secondary)
                HStack(alignment: .top, spacing: FatlineStyle.avatarGap) {
                    face(FatlineStyle.avatarSize).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: FatlineStyle.castGap) {
                        HStack(alignment: .firstTextBaseline, spacing: FatlineStyle.itemGap) {
                            Text(verbatim: username).font(FatlineStyle.bodyStrong)
                            Spacer(minLength: FatlineStyle.itemGap)
                            Text("now").font(FatlineStyle.meta).foregroundStyle(FatlineStyle.secondary)
                        }
                        Text(verbatim: "Hello, \(name).").font(FatlineStyle.body)
                    }
                }
                .padding(FatlineStyle.rowPadding)
                .overlay {
                    RoundedRectangle(cornerRadius: FatlineStyle.cardRadius, style: .continuous)
                        .strokeBorder(FatlineStyle.line, lineWidth: 1)
                }
            }
            .padding(.top, FatlineStyle.firstRunPictureGap)
        } actions: {
            FirstRunError(text: error)
            Button { finish(result) } label: {
                Text("Continue").frame(maxWidth: .infinity)
            }
            .buttonStyle(FatlinePrimaryButton())
            .disabled(uploading)
            .accessibilityIdentifier("picture-continue")
            PhotosPicker(selection: $picked, matching: .images, preferredItemEncoding: .current) {
                Text(uploading ? "Adding…" : photo == nil ? "Add a Photo" : "Choose Another")
            }
            .buttonStyle(FirstRunQuietButton())
            .disabled(uploading)
            .accessibilityIdentifier("picture-add")
        }
        .navigationBarBackButtonHidden(true)
        .alert("That GIF is too large", isPresented: $gifTooLarge) {
            Button("OK", role: .cancel) {}
        } message: {
            Text("A GIF for your picture can be at most 1 MB. Choose a smaller one, or a picture that doesn’t move.")
        }
        .onChange(of: picked) { _, item in
            guard let item else { return }
            picked = nil
            Task { await add(item) }
        }
    }

    @ViewBuilder private func face(_ size: CGFloat) -> some View {
        Group {
            if let photo {
                Image(decorative: photo, scale: 1).resizable().interpolation(.high).scaledToFill()
            } else {
                GeneratedPictureView(picture: generated, size: size)
            }
        }
        .frame(width: size, height: size)
        .clipShape(.circle)
        .overlay { Circle().strokeBorder(FatlineStyle.avatarRing, lineWidth: 1) }
    }

    /// Uploads the photo as this account's picture on the network, with the app's own picker and upload.
    private func add(_ item: PhotosPickerItem) async {
        guard let image = await NetworkComposer.images(from: [item]).first else {
            error = "That isn’t a picture Fatline can read."
            return
        }
        guard image.fitsProfile else {
            gifTooLarge = true
            return
        }
        uploading = true
        error = nil
        let before = photo
        photo = image.thumbnail
        defer { uploading = false }
        do {
            try await model.setAvatar(image, on: result.host)
            Platform.haptic(.done)
        } catch {
            photo = before
            Platform.haptic(.problem)
            self.error = error.localizedDescription
        }
    }
}

// MARK: No invite

/// Someone with no network on this iPhone: what Fatline is, where an invite goes, and Sign In for a
/// network they're in already.
struct NoInviteStep: View {
    @Bindable var joiner: NetworkJoiner
    @FocusState private var focused: Bool
    @State private var hint: String?

    var body: some View {
        FirstRunPage {
            Image("FatlineIcon")
                .resizable()
                .frame(width: FatlineStyle.welcomeMark, height: FatlineStyle.welcomeMark)
                .clipShape(.rect(cornerRadius: FatlineStyle.welcomeMark * FatlineStyle.markRadiusRatio, style: .continuous))
                .accessibilityHidden(true)
                .padding(.bottom, FatlineStyle.welcomeSection)
            FirstRunTitle(title: "Fatline is invite only",
                          detail: "Every network here is private. To join one, open the invite link someone sent you.")
            VStack(alignment: .leading, spacing: FatlineStyle.itemGap) {
                Text("Invite link or code")
                    .font(FatlineStyle.metaStrong)
                    .foregroundStyle(FatlineStyle.secondary)
                HStack(spacing: FatlineStyle.itemGap) {
                    TextField("Invite link or code", text: $joiner.address,
                              prompt: Text(verbatim: "https://… or CODE@address").foregroundStyle(FatlineStyle.secondary))
                        .font(FatlineStyle.body)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)
                        .submitLabel(.continue)
                        .focused($focused)
                        .onSubmit(joiner.next)
                        .accessibilityIdentifier("no-invite-field")
                    if joiner.address.isEmpty {
                        PasteButton(payloadType: String.self) { strings in
                            guard let text = strings.first else { return }
                            joiner.address = text.trimmingCharacters(in: .whitespacesAndNewlines)
                            joiner.next()
                        }
                        .labelStyle(.titleOnly)
                        .buttonBorderShape(.capsule)
                        .controlSize(.small)
                        .tint(FatlineStyle.action)
                    }
                }
                .padding(.leading, FatlineStyle.groupGap)
                .padding(.trailing, FatlineStyle.itemGap)
                .frame(minHeight: FatlineStyle.regularButtonHeight)
                .overlay {
                    RoundedRectangle(cornerRadius: FatlineStyle.welcomeTileRadius, style: .continuous)
                        .strokeBorder(FatlineStyle.outline, lineWidth: 1)
                }
                if let words = joiner.error ?? hint {
                    Text(verbatim: words)
                        .font(FatlineStyle.meta)
                        .foregroundStyle(joiner.error == nil ? FatlineStyle.secondary : FatlineStyle.danger)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(.top, FatlineStyle.welcomeSection)
            FirstRunLines {
                FirstRunLine(symbol: "qrcode.viewfinder", title: "Have a code on a screen?", detail: "Point your iPhone’s Camera at it.")
                FirstRunLine(symbol: "plus", title: "Start your own", detail: "A network for your people takes about two minutes.",
                             link: ("How it works", URL(string: "https://fatline.tech/run-a-network")!))
            }
        } actions: {
            Button(action: joiner.next) {
                Text(joiner.checking ? "Checking…" : "Continue").frame(maxWidth: .infinity)
            }
            .buttonStyle(FatlinePrimaryButton(isWorking: joiner.checking))
            .disabled(!joiner.canContinue)
            .accessibilityIdentifier("no-invite-continue")
            FirstRunFootnote(text: "Already a member somewhere?", link: "Sign in", action: signIn)
                .accessibilityIdentifier("no-invite-sign-in")
        }
        .disabled(joiner.checking)
        .onChange(of: joiner.address) {
            joiner.error = nil
            hint = nil
        }
    }

    /// Signing in needs the network's address: the one typed, or a word about where to type it.
    private func signIn() {
        // A way in kept on this device finishes, or starts over, first.
        if let kept = joiner.model?.pendingHosts.first {
            joiner.pushKept(kept)
            return
        }
        let host = NetworkModel.parse(joiner.address).host
        guard let host else {
            hint = "Type your network’s address above, such as demo.fatline.tech, then tap Sign in."
            focused = true
            return
        }
        joiner.push(.signIn(.init(host: host)))
    }
}

// MARK: Sign in on a new device

/// Signing in to a network that keeps accounts, on a new device: with a passkey, or a welcome-back link
/// from whoever runs it. Approving from a signed-in device isn't here: the iPhone has no screen that
/// shows a code for another device to scan.
struct NewDeviceStep: View {
    let signIn: NetworkJoiner.SignIn
    let joiner: NetworkJoiner
    let finish: (NetworkModel.JoinResult) -> Void

    @Environment(NetworkModel.self) private var model
    @State private var working = false
    @State private var error: String?

    private var name: String { signIn.name ?? signIn.host }
    private var canUsePasskey: Bool { PasskeySheet.canUseOwnSheet(signIn.host) }

    var body: some View {
        FirstRunPage {
            Group {
                if signIn.name != nil || signIn.icon != nil {
                    NetworkMark(name: name, icon: signIn.icon, size: FatlineStyle.welcomeMark)
                } else {
                    NetworkEmptyTile(size: FatlineStyle.welcomeMark)
                }
            }
            .padding(.bottom, FatlineStyle.welcomeSection)
            FirstRunTitle(title: "Sign in to \(name)", detail: signIn.name == nil ? nil : signIn.host)
            VStack(spacing: FatlineStyle.groupGap) {
                if canUsePasskey {
                    Button(action: usePasskey) {
                        Text(working ? "Signing In…" : "Use Your Passkey").frame(maxWidth: .infinity)
                    }
                    .buttonStyle(FatlinePrimaryButton(isWorking: working))
                    .disabled(working)
                    .accessibilityIdentifier("sign-in-passkey")
                }
                FirstRunError(text: error)
            }
            .padding(.top, FatlineStyle.welcomeSection)
            FirstRunLines {
                if !canUsePasskey {
                    // The seam for the system's web sheet (PasskeySheet): nothing promised until it's there.
                    FirstRunLine(symbol: "key", title: "No passkey sheet here yet",
                                 detail: "Passkey sign-in for this network isn’t in this build yet.")
                }
                FirstRunLine(symbol: "link", title: canUsePasskey ? "No passkey?" : "Signed out?",
                             detail: "Ask whoever runs \(name) for a welcome-back link, and paste it where an invite goes.")
            }
        } actions: {
            FirstRunFootnote(text: "New here?", link: "Open an invite") { joiner.backToAddress() }
        }
    }

    private func usePasskey() {
        working = true
        error = nil
        Task {
            defer { working = false }
            do {
                let result = try await model.signInWithPasskey(host: signIn.host) { try await PasskeySheet.use($0) }
                // A passkey was used: no need to ask for one on this device.
                model.passkeyAsked(signIn.host)
                Platform.haptic(.done)
                finish(result)
            } catch PasskeySheet.Problem.cancelled {
                return
            } catch NetworkEntryError.unfinished, NetworkEntryError.notKept {
                // The passkey let this device in; the join finishes from what's kept, with no second Face ID.
                joiner.push(.finishing(signIn.host, nil))
            } catch NetworkEntryError.kept(let host) {
                joiner.push(.finishing(host, nil))
            } catch {
                Platform.haptic(.problem)
                self.error = error.localizedDescription
            }
        }
    }
}

// MARK: Finishing

/// A way in that stopped partway, kept from before a failure or a killed app: it finishes with what was
/// kept, the same key and name, and nothing to edit. Try Again resends; too many requests waits and
/// tries by itself. A refusal that means nothing was opened goes back to the form with the network's words.
/// Start Over drops it, asking first when an account may already be open. Found on launch when it
/// shouldn't run by itself (`NetworkPendingEntry.onLaunch`), it asks "Finish opening @ada?" first.
struct FinishingStep: View {
    let host: String
    let preview: NetworkJoiner.Preview?
    var asking = false
    let joiner: NetworkJoiner
    let finish: (NetworkModel.JoinResult) -> Void

    @Environment(NetworkModel.self) private var model
    @State private var working = false
    @State private var problem: String?
    @State private var entry: NetworkPendingEntry?
    @State private var waiting: Bool?
    @State private var confirmingStartOver = false

    /// How long to wait after "too many requests" before trying again by itself.
    static let rateLimitPause: Duration = .seconds(20)

    private var kind: NetworkPendingEntry.Kind? { entry?.kind }
    /// Still asking whether to go on, as found on launch.
    private var isAsking: Bool { waiting ?? asking }

    var body: some View {
        FirstRunPage(hasBack: false) {
            FirstRunSymbolMark(symbol: kind == .account ? "person.crop.circle.badge.checkmark" : "key")
                .padding(.bottom, FatlineStyle.welcomeSection)
            FirstRunTitle(title: isAsking ? (entry?.finishQuestion ?? "Finish signing in?")
                                          : kind == .account ? "Finishing your account…" : "Finishing signing in…",
                          detail: problem ?? (preview?.name ?? host))
        } actions: {
            Button(action: { waiting = false; Task { await run() } }) {
                Text(isAsking ? "Continue" : working ? "Finishing…" : "Try Again").frame(maxWidth: .infinity)
            }
            .buttonStyle(FatlinePrimaryButton(isWorking: working))
            .disabled(working)
            .accessibilityIdentifier("finishing-try-again")
            Button("Start Over") {
                if entry?.startOverQuestion != nil { confirmingStartOver = true } else { startOver() }
            }
            .buttonStyle(FirstRunQuietButton())
            .disabled(working)
            .accessibilityIdentifier("finishing-start-over")
        }
        .navigationBarBackButtonHidden(true)
        .confirmationDialog(entry?.startOverQuestion ?? NetworkPendingEntry.startOverWarning, isPresented: $confirmingStartOver, titleVisibility: .visible) {
            Button("Start Over Anyway", role: .destructive, action: startOver)
        }
        .task {
            entry = model.pendingEntry(host)
            if !isAsking { await run() }
        }
    }

    private func startOver() {
        model.startOver(host)
        joiner.error = nil
        joiner.backToAddress()
    }

    private func run() async {
        guard !working else { return }
        entry = model.pendingEntry(host) ?? entry
        working = true
        problem = nil
        defer { working = false }
        do {
            let result = try await model.resumeEntry(host)
            Platform.haptic(.done)
            if kind == .account, !result.alreadyIn, result.status == .approved {
                joiner.push(.passkey(result, preview ?? NetworkJoiner.Preview(host: host, hasInvite: true, name: result.name, icon: result.icon)))
            } else {
                finish(result)
            }
        } catch NetworkEntryError.unfinished(let words, let rateLimited) {
            problem = words
            guard rateLimited else { return }
            working = false
            try? await Task.sleep(for: Self.rateLimitPause)
            if !Task.isCancelled { await run() }
        } catch NetworkEntryError.refused(let words) {
            Platform.haptic(.problem)
            // Nothing was opened: back to the name, with why, or to the address when the flow has no form.
            if kind == .account, preview != nil {
                joiner.accountRefusal = words
                joiner.error = words
                joiner.pop()
            } else {
                joiner.error = words
                joiner.backToAddress()
            }
        } catch {
            problem = error.localizedDescription
        }
    }
}
