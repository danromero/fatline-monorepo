import SwiftUI

/// The passkey banner (`PasskeyBanner`) under Home's title. One tap on Save shows the passkey sheet to save
/// one with Face ID, then the sheet again to have the network check it, and the banner says Saved and
/// checked for a moment and goes. A cancel or failure stays on the banner with its button, and a passkey
/// saved but never checked asks only for the check.
///
/// A Debug build opened with `-FatlinePasskeyBanner save` (or `saving`, `checking`, `done`, `check`,
/// `notSaved`, `notChecked`) shows that step on any network's Home, for looking at it in the Simulator.
struct PasskeyBannerView: View {
    let membership: NetworkMembership
    /// Home is in front with nothing over it. Each time it becomes true the list is read again, so a passkey
    /// saved or checked elsewhere (the prompt, Settings, another device) shows here.
    let active: Bool

    @Environment(NetworkModel.self) private var model
    @State private var step: PasskeyBanner.Step?
    /// One of the member's passkeys has answered the network: nothing more to ask this launch.
    @State private var finished = false

    private var host: String { membership.host }

    var body: some View {
        // A stack, not a Group: an empty Group is no view at all, and its task would never run.
        VStack(spacing: 0) {
            if let step {
                banner(step)
                    .transition(.opacity)
            }
        }
        .task(id: active) {
            if active { await load() }
        }
    }

    private func banner(_ step: PasskeyBanner.Step) -> some View {
        let words = PasskeyBanner.words(step, day: day, shortDay: shortDay)
        return VStack(spacing: 0) {
            HStack(spacing: FatlineStyle.avatarGap) {
                Image(systemName: words.done ? "checkmark" : "key")
                    .font(FatlineStyle.markGlyph)
                    .foregroundStyle(FatlineStyle.actionInk)
                    .frame(width: FatlineStyle.avatarSize, height: FatlineStyle.avatarSize)
                    .background(FatlineStyle.action, in: .circle)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: FatlineStyle.castGap) {
                    Text(verbatim: words.title)
                        .font(FatlineStyle.bodyStrong)
                        .foregroundStyle(FatlineStyle.ink)
                    Text(verbatim: words.line)
                        .font(FatlineStyle.meta)
                        .foregroundStyle(FatlineStyle.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .combine)
                if let button = words.button {
                    Button(button, action: tap)
                        .buttonStyle(FatlinePrimaryButton(isWorking: words.working))
                        .disabled(words.working)
                        .accessibilityIdentifier("passkey-banner-button")
                }
            }
            .padding(.horizontal, FatlineStyle.gutter)
            .padding(.vertical, FatlineStyle.rowPadding)
            // Under the title bar, not up behind it, as the canvas draws it.
            .background(FatlineStyle.quiet, ignoresSafeAreaEdges: [])
            FatlineDivider()
        }
        .accessibilityIdentifier("passkey-banner")
    }

    // MARK: Days

    private var day: String? {
        #if DEBUG
        if Self.forced != nil { return model.leavingDay(host) ?? "December 6" }
        #endif
        return model.leavingDay(host)
    }

    private var shortDay: String? {
        #if DEBUG
        if Self.forced != nil { return model.leavingDay(host, abbreviated: true) ?? "Dec 6" }
        #endif
        return model.leavingDay(host, abbreviated: true)
    }

    // MARK: Reading and acting

    /// Reads whether the network takes passkeys and the member's list, and sets the step from it. A step
    /// mid-sheet or showing its result stays, and so does a failure's words until the list moves on.
    private func load() async {
        #if DEBUG
        if let forced = Self.forced {
            step = forced
            return
        }
        #endif
        guard !PasskeyBanner.isBusy(step) else { return }
        guard !finished, PasskeyBanner.applies(onFarcaster: membership.onFarcaster, leavingDay: day, host: host) else {
            step = nil
            return
        }
        guard await model.checkPasskeys(host) == true, !Task.isCancelled,
              let passkeys = try? await model.passkeys(on: host), !Task.isCancelled,
              !PasskeyBanner.isBusy(step) else { return }
        let next = PasskeyBanner.step(for: passkeys)
        if next == nil { finished = true }
        if case .notSaved = step, next == .save { return }
        if case .notChecked = step, next == .check { return }
        withAnimation { step = next }
    }

    private func tap() {
        guard let step else { return }
        switch PasskeyBanner.tap(step) {
        case .save: Task { await save() }
        case .check: Task { await check() }
        case .nothing: break
        }
    }

    /// The save sheet, then straight on to the check.
    private func save() async {
        step = .saving
        do {
            _ = try await model.makePasskey(on: host, label: PasskeySheet.deviceLabel) { try await PasskeySheet.make($0) }
        } catch PasskeySheet.Problem.cancelled {
            step = .notSaved("Face ID was cancelled")
            return
        } catch {
            Platform.haptic(.problem)
            step = .notSaved(error.localizedDescription)
            return
        }
        // The save sheet goes away before the check's comes up.
        try? await Task.sleep(for: PasskeyBanner.sheetPause)
        await check()
    }

    /// The check sheet, and the network verifies the answer. No device is let in.
    private func check() async {
        step = .checking
        do {
            _ = try await model.checkPasskey(on: host, hasPasskeys: true) { try await PasskeySheet.use($0) }
        } catch PasskeySheet.Problem.cancelled {
            step = .check
            return
        } catch let failure as PasskeyCheckFailure {
            Platform.haptic(.problem)
            step = .notChecked(failure.result.words(network: membership.title))
            return
        } catch {
            Platform.haptic(.problem)
            step = .notChecked(error.localizedDescription)
            return
        }
        Platform.haptic(.done)
        finished = true
        step = .done
        try? await Task.sleep(for: .seconds(FatlineStyle.toastSeconds))
        withAnimation { step = nil }
    }

    #if DEBUG
    private static var forced: PasskeyBanner.Step? {
        switch UserDefaults.standard.string(forKey: "FatlinePasskeyBanner") {
        case "save": .save
        case "saving": .saving
        case "checking": .checking
        case "done": .done
        case "check": .check
        case "notSaved": .notSaved("Face ID was cancelled")
        case "notChecked": .notChecked(PasskeyCheckResult.refused.words(network: "37 Club"))
        default: nil
        }
    }
    #endif
}
