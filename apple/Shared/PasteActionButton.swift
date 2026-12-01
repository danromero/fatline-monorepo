import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// iOS's own Paste button as a step's main button: full width, capsule, in the action colors. A tap
/// pastes without iOS's "Allow Paste?" alert, because the person chose to. Its word, icon and font are
/// Apple's; the color and shape are the app's. Add Network shows it after an install from the invite
/// page, whose Download copied the invite's link. design/network-invites-plan.md.
struct PasteActionButton: UIViewRepresentable {
    let paste: (String) -> Void

    func makeUIView(context: Context) -> Host { Host(paste: paste) }

    func updateUIView(_ host: Host, context: Context) { host.paste = paste }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: Host, context: Context) -> CGSize? {
        CGSize(width: proposal.width ?? uiView.intrinsicContentSize.width, height: FatlineStyle.regularButtonHeight)
    }

    /// Holds the control and takes what it pastes: text, or a link with no text beside it.
    final class Host: UIView {
        var paste: (String) -> Void

        init(paste: @escaping (String) -> Void) {
            self.paste = paste
            super.init(frame: .zero)
            // By type identifier: the class forms want Objective-C classes, and Swift's URL crashes them.
            pasteConfiguration = UIPasteConfiguration(acceptableTypeIdentifiers: [UTType.plainText.identifier, UTType.url.identifier])
            let configuration = UIPasteControl.Configuration()
            configuration.displayMode = .iconAndLabel
            configuration.cornerStyle = .capsule
            configuration.baseBackgroundColor = UIColor(FatlineStyle.action)
            configuration.baseForegroundColor = UIColor(FatlineStyle.actionInk)
            let control = UIPasteControl(configuration: configuration)
            control.target = self
            control.translatesAutoresizingMaskIntoConstraints = false
            addSubview(control)
            NSLayoutConstraint.activate([
                control.leadingAnchor.constraint(equalTo: leadingAnchor),
                control.trailingAnchor.constraint(equalTo: trailingAnchor),
                control.topAnchor.constraint(equalTo: topAnchor),
                control.bottomAnchor.constraint(equalTo: bottomAnchor),
            ])
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

        override func paste(itemProviders: [NSItemProvider]) {
            guard let provider = itemProviders.first else { return }
            Task { @MainActor [weak self] in
                guard let text = await Self.text(from: provider) else { return }
                self?.paste(text)
            }
        }

        private static func text(from provider: NSItemProvider) async -> String? {
            if provider.canLoadObject(ofClass: String.self), let text = await load(String.self, from: provider) {
                return text
            }
            return await load(URL.self, from: provider)?.absoluteString
        }

        private static func load<T: Transferable & Sendable>(_ type: T.Type, from provider: NSItemProvider) async -> T? {
            await withCheckedContinuation { continuation in
                _ = provider.loadTransferable(type: type) { result in
                    continuation.resume(returning: try? result.get())
                }
            }
        }
    }

    /// Whether the clipboard holds a link, asked in the ways iOS answers without telling the person or
    /// reading what's there: so a screen can offer Paste, which then reads it.
    @MainActor static func clipboardHasLink() async -> Bool {
        let board = UIPasteboard.general
        if board.hasURLs { return true }
        guard board.hasStrings else { return false }
        let found = try? await board.detectedPatterns(for: [\.probableWebURL])
        return found?.contains(\.probableWebURL) ?? false
    }
}
