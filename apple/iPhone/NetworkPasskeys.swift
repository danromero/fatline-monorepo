import SwiftUI

// Passkeys for members already in a network that takes them (design/relaunch-plan.md, A3): the Passkeys
// row in the network's Settings, and the prompt the network's admin can turn on for members with none
// (`passkeyNudge`; the relaunch canvas, "37 Club: make a passkey" and "done"). A member who came with
// Farcaster banks a passkey: the network refuses a sign-in with it (403 `passkey-not-yet`) until it moves
// off Farcaster, and their recovery phrase signs them in until then.

/// The member's passkeys on the network showing: each with when it was saved and last checked, Remove,
/// Check This Passkey, which has the network verify a real Face ID answer and lets no device in, and Add a
/// Passkey where the app's own sheet can make one.
struct NetworkPasskeysView: View {
    let membership: NetworkMembership

    @Environment(NetworkModel.self) private var model
    @State private var passkeys: [NetworkPasskey]?
    @State private var working = false
    @State private var error: String?
    @State private var removing: NetworkPasskey?
    @State private var checking = false
    /// How the last check came out, shown under the list until the next.
    @State private var checked: PasskeyCheckResult?

    private var canAdd: Bool { PasskeySheet.canUseOwnSheet(membership.host) }
    /// A member who came with Farcaster, whose recovery phrase is their way in for now.
    private var farcaster: Bool { membership.onFarcaster }
    /// When the network left Farcaster, for a member who came with it: the lead says what changed.
    private var left: Date? {
        guard !membership.hasOwnDevice, let left = membership.leftFarcaster else { return nil }
        return Date(timeIntervalSince1970: TimeInterval(left))
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                CastDivider()
                if farcaster {
                    Text(model.leavingDay(membership.host).map { "A passkey will sign you in to \(membership.title) from \($0), when it moves off Farcaster. Until then, your recovery phrase still does." }
                         ?? "A passkey will sign you in to \(membership.title) once it moves off Farcaster. Until then, your recovery phrase still does.")
                        .font(FatlineStyle.body)
                        .foregroundStyle(FatlineStyle.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(FatlineStyle.gutter)
                        .accessibilityIdentifier("passkeys-farcaster-lead")
                    CastDivider()
                } else if let left {
                    Text("\(membership.title) left Farcaster on \(left.formatted(date: .long, time: .omitted)). Your passkey signs you in on a new phone or browser, and posts here are checked against the devices \(membership.title) let in.")
                        .font(FatlineStyle.body)
                        .foregroundStyle(FatlineStyle.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(FatlineStyle.gutter)
                        .accessibilityIdentifier("passkeys-left-lead")
                    CastDivider()
                }
                if let passkeys {
                    if passkeys.isEmpty, !farcaster {
                        Text("No passkey yet. With one, you can sign in to \(membership.title) on a new phone or in a browser.")
                            .font(FatlineStyle.body)
                            .foregroundStyle(FatlineStyle.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(FatlineStyle.gutter)
                    }
                    ForEach(passkeys) { passkey in
                        row(passkey)
                        TextColumnDivider()
                    }
                    if !passkeys.isEmpty, canAdd {
                        checkPart(count: passkeys.count)
                    }
                } else if error == nil {
                    ProgressView().frame(maxWidth: .infinity).padding(FatlineStyle.gutter)
                }
                if let error {
                    Text(verbatim: error)
                        .font(FatlineStyle.meta)
                        .foregroundStyle(FatlineStyle.danger)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(FatlineStyle.gutter)
                }
                if !canAdd {
                    // The seam for the system's web sheet (PasskeySheet).
                    Text("Passkeys for \(membership.host) aren’t in the app yet.")
                        .font(FatlineStyle.meta)
                        .foregroundStyle(FatlineStyle.secondary)
                        .padding(FatlineStyle.gutter)
                }
            }
        }
        .fatlineBottomAction(gutter: FatlineStyle.gutter) {
            if canAdd {
                Button(action: add) {
                    Text(working ? "Saving…" : "Add a Passkey").frame(maxWidth: .infinity)
                }
                .buttonStyle(FatlinePrimaryButton(isWorking: working))
                .disabled(working || (passkeys?.count ?? 0) >= 10)
                .accessibilityIdentifier("passkeys-add")
            }
        }
        .foregroundStyle(FatlineStyle.ink)
        .background(FatlineStyle.paper.ignoresSafeArea())
        .fatlineTitle("Passkeys")
        .task { await load() }
        .confirmationDialog("Remove this passkey?", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
                            titleVisibility: .visible, presenting: removing) { passkey in
            Button("Remove", role: .destructive) { remove(passkey) }
        } message: { _ in
            // The phrase is a Farcaster member's way in, so removing a passkey loses them nothing today.
            Text(farcaster
                 ? "It’s removed from \(membership.title). Your recovery phrase still signs you in. iPhone keeps its copy until you delete it in Passwords."
                 : "It won’t sign you in to \(membership.title) any more. Devices it let in stay signed in. iPhone keeps its copy until you delete it in Passwords.")
        }
    }

    /// One button for the screen, under the list, and the last check's result under it.
    private func checkPart(count: Int) -> some View {
        VStack(alignment: .leading, spacing: FatlineStyle.itemGap) {
            Button(action: check) {
                Text(checking ? "Checking…" : count == 1 ? "Check This Passkey" : "Check a Passkey").frame(maxWidth: .infinity)
            }
            .buttonStyle(FatlineOutlineButton(fills: true))
            .disabled(checking || working)
            .accessibilityIdentifier("passkeys-check")
            if let checked {
                Text(verbatim: checked.words(network: membership.title))
                    .font(FatlineStyle.meta)
                    .foregroundStyle(checked == .works ? FatlineStyle.secondary : FatlineStyle.danger)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("passkeys-check-result")
            }
        }
        .padding(FatlineStyle.gutter)
    }

    private func row(_ passkey: NetworkPasskey) -> some View {
        HStack(spacing: FatlineStyle.avatarGap) {
            Image(systemName: "key")
                .font(FatlineStyle.rowGlyph)
                .frame(width: FatlineStyle.avatarSize, height: FatlineStyle.avatarSize)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 0) {
                Text(verbatim: passkey.label ?? "Passkey").font(FatlineStyle.body)
                Text(verbatim: Self.detail(passkey))
                    .font(FatlineStyle.meta)
                    .foregroundStyle(FatlineStyle.secondary)
            }
            Spacer(minLength: FatlineStyle.itemGap)
            Button("Remove") { removing = passkey }
                .font(FatlineStyle.metaStrong)
                .foregroundStyle(FatlineStyle.danger)
                .frame(minHeight: FatlineStyle.buttonHitHeight)
                .disabled(working)
        }
        .padding(.horizontal, FatlineStyle.gutter)
        .frame(minHeight: FatlineStyle.listRowHeight)
    }

    /// "Saved today · Checked today", or "Saved November 29 · Not checked yet". `used` is when the passkey
    /// last answered the network: a check, or a sign-in.
    static func detail(_ passkey: NetworkPasskey, now: Date = .now) -> String {
        let saved = "Saved \(day(passkey.added, now: now))"
        guard let used = passkey.used else { return "\(saved) · Not checked yet" }
        return "\(saved) · Checked \(day(used, now: now))"
    }

    private static func day(_ time: Int64, now: Date) -> String {
        let date = Date(timeIntervalSince1970: TimeInterval(time))
        if Calendar.current.isDate(date, inSameDayAs: now) { return "today" }
        return date.formatted(.dateTime.month(.wide).day())
    }

    /// Options, the sheet, then the network verifies the answer. A cancel says nothing; the row that
    /// answered shows it was checked, with no reload.
    private func check() {
        checking = true
        checked = nil
        Task {
            defer { checking = false }
            do {
                let answer = try await model.checkPasskey(on: membership.host, hasPasskeys: !(passkeys ?? []).isEmpty) {
                    try await PasskeySheet.use($0)
                }
                Platform.haptic(.done)
                checked = .works
                if let index = passkeys?.firstIndex(where: { $0.id == answer.id }) { passkeys?[index].used = answer.used }
            } catch PasskeySheet.Problem.cancelled {
                return
            } catch let failure as PasskeyCheckFailure {
                Platform.haptic(.problem)
                checked = failure.result
            } catch {
                Platform.haptic(.problem)
                checked = .failed(error.localizedDescription)
            }
        }
    }

    private func load() async {
        do {
            passkeys = try await model.passkeys(on: membership.host)
            error = nil
        } catch is CancellationError {
            return
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func add() {
        working = true
        error = nil
        Task {
            defer { working = false }
            do {
                _ = try await model.makePasskey(on: membership.host, label: PasskeySheet.deviceLabel) { try await PasskeySheet.make($0) }
                Platform.haptic(.done)
                model.toast = "Passkey saved"
                await load()
            } catch PasskeySheet.Problem.cancelled {
                return
            } catch {
                Platform.haptic(.problem)
                self.error = error.localizedDescription
            }
        }
    }

    private func remove(_ passkey: NetworkPasskey) {
        working = true
        error = nil
        Task {
            defer { working = false }
            do {
                try await model.removePasskey(passkey.id, on: membership.host)
                model.toast = "Passkey removed"
                await load()
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}

/// Over Home, once each time the network's admin turns it on (`passkeyNudge`), for a member with no
/// passkey there: save one, or Not Now. A member who came with Farcaster hears what's true today: the
/// network is moving off Farcaster, the passkey signs them in once it does, and the phrase works until
/// then. One the network keeps, with no phrase, hears the first run's words.
struct MakePasskeyScreen: View {
    let membership: NetworkMembership
    /// The network's `passkeyNudge` this prompt is for: spent as the screen appears, and given back if
    /// the only outcome was a failed sheet and Not Now (`PasskeyNudge.spends`).
    var nudge: Int64? = nil
    /// The day the network plans to leave Farcaster, as words (`NetworkModel.leavingDay`), or nil to say
    /// only that it's moving.
    var day: String? = nil
    let done: () -> Void

    @Environment(NetworkModel.self) private var model
    @State private var saved = false
    @State private var saving = false
    @State private var error: String?
    @State private var outcome = PasskeyNudge.Outcome()

    private var handle: String { model.you?.handle ?? membership.username ?? model.handle(for: membership.fid) }
    private var farcaster: Bool { membership.onFarcaster }
    /// When the passkey starts signing in, and how long the recovery phrase lasts: the day, or the move.
    private var passkeyFrom: String { day.map { "Face ID, from \($0)" } ?? "Face ID, once \(membership.title) moves" }
    private var phraseUntil: String { day.map { "Works until \($0)" } ?? "Works until \(membership.title) moves" }

    var body: some View {
        NavigationStack {
            if saved { savedPage } else { askPage }
        }
        .tint(FatlineStyle.action)
        .onAppear { record { $0.appeared = true } }
    }

    /// Notes what happened, and keeps the network's value spent or not to match.
    private func record(_ change: (inout PasskeyNudge.Outcome) -> Void) {
        change(&outcome)
        model.passkeyNudgeOutcome(membership.host, nudge: nudge, spent: PasskeyNudge.spends(outcome))
    }

    private var askPage: some View {
        FirstRunPage(hasBack: false) {
            NetworkMark(name: membership.title, icon: membership.icon, size: FatlineStyle.welcomeMark)
                .padding(.bottom, FatlineStyle.welcomeSection)
            if farcaster {
                FirstRunTitle(title: day.map { "\(membership.title) is moving off Farcaster on \($0)" } ?? "\(membership.title) is moving off Farcaster",
                              detail: "Save a passkey now, and you’ll sign in with Face ID when it does. Until then your recovery phrase still works.")
                waysIn {
                    wayIn("key", "Passkey", passkeyFrom)
                    FatlineDivider(inset: 0).padding(.leading, FatlineStyle.welcomeTile)
                    wayIn("text.alignleft", "Recovery phrase", phraseUntil)
                }
            } else {
                FirstRunTitle(title: "Save a passkey",
                              detail: "It’s how you get back in as @\(handle) on a new phone or on the web. No password, and nothing to remember.")
                FirstRunLines {
                    FirstRunLine(symbol: "faceid", title: "Face ID is the key",
                                 detail: "Your iPhone keeps it and syncs it to your other devices.")
                    FirstRunLine(symbol: "checkmark", title: "This iPhone stays signed in",
                                 detail: "Skip it and nothing breaks today. You’d need the admin if you lost this phone.")
                }
            }
        } actions: {
            FirstRunError(text: error)
            Button(action: save) {
                Text(saving ? "Saving…" : "Save a Passkey").frame(maxWidth: .infinity)
            }
            .buttonStyle(FatlinePrimaryButton(isWorking: saving))
            .disabled(saving)
            .accessibilityIdentifier("make-passkey-save")
            Button("Not Now") {
                model.passkeyAsked(membership.host)
                record { $0.notNow = true }
                done()
            }
            .buttonStyle(FirstRunQuietButton())
            .disabled(saving)
            .accessibilityIdentifier("make-passkey-not-now")
        }
    }

    private var savedPage: some View {
        FirstRunPage(hasBack: false) {
            FirstRunSymbolMark(symbol: "checkmark", filled: true)
                .padding(.bottom, FatlineStyle.welcomeSection)
            FirstRunTitle(title: "You’re set, @\(handle)",
                          detail: farcaster
                            ? (day.map { "Your passkey for \(membership.title) is saved. You’ll sign in with it from \($0), when \(membership.title) moves off Farcaster." }
                               ?? "Your passkey for \(membership.title) is saved. You’ll sign in with it once \(membership.title) moves off Farcaster.")
                            : "Your passkey for \(membership.title) is saved. Use it to sign in on a new phone, or at \(membership.host) in a browser.")
            waysIn {
                wayIn("key", "Passkey", "Saved today")
                FatlineDivider(inset: 0).padding(.leading, FatlineStyle.welcomeTile)
                wayIn("iphone", "This iPhone", "Signed in")
                if farcaster {
                    FatlineDivider(inset: 0).padding(.leading, FatlineStyle.welcomeTile)
                    wayIn("text.alignleft", "Recovery phrase", phraseUntil)
                }
            }
        } actions: {
            Button(action: done) {
                Text("Done").frame(maxWidth: .infinity)
            }
            .buttonStyle(FatlinePrimaryButton())
            .accessibilityIdentifier("passkey-done")
        }
    }

    /// "Ways back in": the rows in a card, and where the list lives.
    private func waysIn<Rows: View>(@ViewBuilder _ rows: () -> Rows) -> some View {
        WaysBackIn(note: "Your passkeys are in this network’s Settings, under Passkeys.", rows: rows)
    }

    private func wayIn(_ symbol: String, _ title: String, _ value: String, dimmed: Bool = false) -> some View {
        WayBackIn(symbol: symbol, title: title, value: value, dimmed: dimmed)
    }

    private func save() {
        saving = true
        error = nil
        Task {
            defer { saving = false }
            do {
                _ = try await model.makePasskey(on: membership.host, label: PasskeySheet.deviceLabel) { try await PasskeySheet.make($0) }
                Platform.haptic(.done)
                record { $0.saved = true }
                saved = true
            } catch PasskeySheet.Problem.cancelled {
                return
            } catch {
                Platform.haptic(.problem)
                record { $0.failed = true }
                self.error = error.localizedDescription
            }
        }
    }
}

/// "Ways back in": a label, the rows in a card, and a line under it (MakePasskeyScreen, LeftFarcasterScreen).
struct WaysBackIn<Rows: View>: View {
    let note: String
    let rows: Rows

    init(note: String, @ViewBuilder rows: () -> Rows) {
        self.note = note
        self.rows = rows()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: FatlineStyle.itemGap) {
            Text("Ways back in")
                .font(FatlineStyle.metaStrong)
                .foregroundStyle(FatlineStyle.secondary)
            VStack(spacing: 0) { rows }
                .overlay {
                    RoundedRectangle(cornerRadius: FatlineStyle.cardRadius, style: .continuous)
                        .strokeBorder(FatlineStyle.line, lineWidth: 1)
                }
            Text(verbatim: note)
                .font(FatlineStyle.meta)
                .foregroundStyle(FatlineStyle.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.top, FatlineStyle.welcomeSection)
    }
}

/// One way back in: its symbol, its name, and under the name what it is now, so a long one wraps under its
/// own name rather than beside it. Dimmed for one that doesn't work.
struct WayBackIn: View {
    let symbol: String
    let title: String
    let value: String
    var dimmed = false

    var body: some View {
        HStack(spacing: FatlineStyle.groupGap) {
            Image(systemName: symbol)
                .font(FatlineStyle.rowGlyph)
                .foregroundStyle(dimmed ? FatlineStyle.secondary : FatlineStyle.ink)
                .frame(width: FatlineStyle.toastGlyph)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 0) {
                Text(verbatim: title)
                    .font(FatlineStyle.body)
                    .foregroundStyle(dimmed ? FatlineStyle.secondary : FatlineStyle.ink)
                Text(verbatim: value)
                    .font(FatlineStyle.meta)
                    .foregroundStyle(FatlineStyle.secondary)
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, FatlineStyle.groupGap)
        .padding(.vertical, FatlineStyle.itemGap)
        .frame(minHeight: FatlineStyle.listRowHeight)
        .accessibilityElement(children: .combine)
    }
}

/// The hairline between ways back in, from the names' edge.
struct WayBackInDivider: View {
    var body: some View {
        FatlineDivider(inset: 0).padding(.leading, FatlineStyle.welcomeTile)
    }
}
