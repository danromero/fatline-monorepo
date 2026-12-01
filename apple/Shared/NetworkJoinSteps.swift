import SwiftUI

// The join step for an address or invite link, and the pieces the first run's steps share.
// `NetworkJoiner` holds their logic.

/// The network's address or invite code. As the first step of Add Network, its Back leaves the flow.
struct NetworkAddressStep: View {
    @Bindable var joiner: NetworkJoiner
    /// Set when this is the flow's first step, so the bar needs a Back of its own.
    var back: (() -> Void)?
    @FocusState private var fieldFocused: Bool
    /// The clipboard holds a link, likely the invite the page's Download copied. Checked without
    /// reading it, so iOS shows no alert; Paste reads it.
    @State private var clipboardHasLink = false
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                // Leads with the link, since that's what an invite is. Opening it again from where it came
                // fills this in; a fresh install from the invite page lands here without it.
                FatlineStepHeader(title: "Add a network", instruction: "Open your invite link, or paste it here.")
                VStack(alignment: .leading, spacing: FatlineStyle.itemGap) {
                    TextField("Invite link or address", text: $joiner.address,
                              prompt: Text("Invite link or address").foregroundStyle(FatlineStyle.secondary))
                        .focused($fieldFocused)
                        .autocorrectionDisabled()
                        .addressKeyboard()
                        .textFieldStyle(.plain)
                        .font(FatlineStyle.body)
                        // The default button doesn't get Return while a text field has focus.
                        .onSubmit(joiner.next)
                        .padding(FatlineStyle.fieldInset)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(FatlineStyle.quiet, in: .rect(cornerRadius: FatlineStyle.fieldRadius, style: .continuous))
                        .accessibilityLabel("Invite link or address")
                    if let error = joiner.error {
                        Text(error)
                            .font(FatlineStyle.meta)
                            .foregroundStyle(FatlineStyle.danger)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .padding(.top, 20) // layout-ok: the setup steps' title-to-field gap
            }
            .padding(.horizontal, FatlineStyle.screenGutter)
            .padding(.top, FatlineStyle.screenTop)
            .frame(maxWidth: FatlineStyle.columnMaxWidth, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .fatlineBottomAction {
            // Until something is typed, Paste is the step's button.
            if offersPaste {
                PasteActionButton(paste: paste)
                    .accessibilityIdentifier("address-paste")
            } else {
                continueButton
            }
        }
        .disabled(joiner.checking)
        .foregroundStyle(FatlineStyle.ink)
        .background(FatlineStyle.paper.ignoresSafeArea())
        .fatlineStepBar()
        .toolbar {
            if let back {
                ToolbarItem(placement: .navigation) {
                    Button(action: back) { Image(systemName: "chevron.left") }
                        .help("Back")
                        .accessibilityLabel("Back")
                        .keyboardShortcut(.cancelAction)
                        .disabled(joiner.checking)
                }
            }
        }
        .navigationBarBackButtonHidden(joiner.checking)
        // There's a keyboard on hand, so the field is ready to paste into. The step replaces or
        // slides over the window's content, so focus waits for that to settle. With Paste on offer, the
        // field waits for a tap, so no keyboard covers Paste.
        .task {
            clipboardHasLink = await PasteActionButton.clipboardHasLink()
            if offersPaste { return }
            try? await Task.sleep(for: .milliseconds(150))
            fieldFocused = true
        }
        // Back from copying the link somewhere else.
        .onChange(of: scenePhase) { _, phase in
            guard phase == .active else { return }
            Task { clipboardHasLink = await PasteActionButton.clipboardHasLink() }
        }
        .onChange(of: joiner.address) { joiner.error = nil }
    }

    private var continueButton: some View {
        Button(action: joiner.next) {
            Text(joiner.checking ? "Checking…" : "Continue").frame(maxWidth: .infinity)
        }
        .buttonStyle(FatlinePrimaryButton(isWorking: joiner.checking))
        .keyboardShortcut(.defaultAction)
        .disabled(!joiner.canContinue)
    }

    private var offersPaste: Bool {
        clipboardHasLink && joiner.address.isEmpty && !joiner.checking
    }

    /// What Paste brought goes in the field and on, as if typed and Continue tapped.
    private func paste(_ text: String) {
        joiner.address = text.trimmingCharacters(in: .whitespacesAndNewlines)
        joiner.next()
    }
}

/// The dashed tile where a network's mark goes, before the network has said anything about itself.
struct NetworkEmptyTile: View {
    var size: CGFloat

    var body: some View {
        RoundedRectangle(cornerRadius: size * FatlineStyle.markRadiusRatio, style: .continuous)
            .strokeBorder(FatlineStyle.outline, style: StrokeStyle(lineWidth: 1.5, dash: [4, 3]))
            .frame(width: size, height: size)
            .accessibilityHidden(true)
    }
}

/// One of a few choices, as a card with a radio mark at its trailing edge: an icon if it has one, a
/// title, and a line under it. The one that's picked has an ink outline.
struct FatlineChoiceCard<Icon: View>: View {
    let title: String
    var detail: String? = nil
    var dimmed = false
    let on: Bool
    let action: () -> Void
    @ViewBuilder var icon: () -> Icon

    private static var radioSize: CGFloat { 20 } // layout-ok: a radio mark beside 16-point text, as on the canvas
    private static var radioCenter: CGFloat { 8 } // layout-ok: the radio's center, as on the canvas

    var body: some View {
        Button(action: action) {
            HStack(spacing: FatlineStyle.groupGap) {
                icon()
                VStack(alignment: .leading, spacing: 0) {
                    Text(verbatim: title)
                        .font(FatlineStyle.bodyStrong)
                        .foregroundStyle(dimmed ? FatlineStyle.secondary : FatlineStyle.ink)
                    if let detail {
                        Text(verbatim: detail)
                            .font(FatlineStyle.meta)
                            .foregroundStyle(FatlineStyle.secondary)
                    }
                }
                // A name or an address wraps at the largest text sizes, so it's whole at any size.
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
                Circle()
                    .strokeBorder(on ? .clear : FatlineStyle.outline, lineWidth: 1.5)
                    .background(on ? FatlineStyle.action : .clear, in: .circle)
                    .overlay {
                        if on {
                            Circle().fill(FatlineStyle.actionInk).frame(width: Self.radioCenter, height: Self.radioCenter)
                        }
                    }
                    .frame(width: Self.radioSize, height: Self.radioSize)
            }
            .padding(FatlineStyle.fieldInset)
            .background(FatlineStyle.quiet, in: .rect(cornerRadius: FatlineStyle.fieldRadius, style: .continuous))
            .overlay {
                if on {
                    RoundedRectangle(cornerRadius: FatlineStyle.fieldRadius, style: .continuous)
                        .strokeBorder(FatlineStyle.ink, lineWidth: 1.5)
                }
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
    }
}

extension FatlineChoiceCard where Icon == EmptyView {
    init(title: String, detail: String? = nil, on: Bool, action: @escaping () -> Void) {
        self.init(title: title, detail: detail, on: on, action: action, icon: { EmptyView() })
    }
}

private extension View {
    /// iPhone's keyboard for an address: no capitals, the URL layout, and Continue on its return key.
    func addressKeyboard() -> some View {
        textInputAutocapitalization(.never)
            .keyboardType(.URL)
            .submitLabel(.continue)
    }
}
