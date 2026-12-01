import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// Pictures pasted into a post or a reply. The text's own Paste (hold the text, or ⌘V on a keyboard)
/// attaches a picture on the clipboard, and iOS doesn't ask first, since Paste was chosen. Paste Picture
/// in the photo menu reads the clipboard itself, so iOS asks before the first paste from another app.
/// Each picture is read in its own format where it has one, so a moving GIF keeps its frames.
enum PastedPictures {
    /// The formats read first, in this order.
    static let types: [UTType] = [.gif, .png, .jpeg, .heic, .webP, .tiff]

    /// The pictures on the clipboard. Nothing comes back when they can't be read, or when Don't Allow
    /// answered iOS's question.
    static func fromClipboard() async -> [NetworkImage] {
        let identifiers = types.map(\.identifier)
        var found: [NetworkImage] = []
        for item in UIPasteboard.general.items.prefix(NetworkMessages.maxPictures) {
            let data = identifiers.lazy.compactMap { type -> Data? in
                switch item[type] {
                case let data as Data: data
                case let image as UIImage: image.pngData()
                default: nil
                }
            }.first ?? item.values.lazy.compactMap { ($0 as? UIImage)?.pngData() }.first
            if let data, let image = await prepare(data) { found.append(image) }
        }
        return found
    }

    /// A pasted picture's bytes, in its own format where it has one.
    @MainActor static func data(from provider: NSItemProvider) async -> Data? {
        let registered = provider.registeredContentTypes
        let type = types.lazy.compactMap { wanted in registered.first { $0.conforms(to: wanted) } }.first
            ?? registered.first { $0.conforms(to: .image) }
        if let type, let data = await withCheckedContinuation({ (done: CheckedContinuation<Data?, Never>) in
            _ = provider.loadDataRepresentation(for: type) { data, _ in done.resume(returning: data) }
        }) {
            return data
        }
        guard provider.canLoadObject(ofClass: UIImage.self) else { return nil }
        return await withCheckedContinuation { (done: CheckedContinuation<Data?, Never>) in
            _ = provider.loadObject(ofClass: UIImage.self) { image, _ in done.resume(returning: (image as? UIImage)?.pngData()) }
        }
    }

    /// Pasted text without its styles.
    @MainActor static func text(from provider: NSItemProvider) async -> String? {
        guard provider.canLoadObject(ofClass: NSString.self) else { return nil }
        return await withCheckedContinuation { (done: CheckedContinuation<String?, Never>) in
            _ = provider.loadObject(ofClass: NSString.self) { text, _ in done.resume(returning: text as? String) }
        }
    }

    /// A picture's bytes made ready for the network, away from the main thread. Nil if it isn't one.
    @concurrent static func prepare(_ data: Data) async -> NetworkImage? {
        NetworkImage(data: data)
    }
}

extension View {
    /// The text's Paste (hold the text, or ⌘V) attaches the pictures on the clipboard, and text on it
    /// still pastes as text. SwiftUI's text field has no say over its Paste, so each time the text
    /// takes focus this reaches the text view iOS gives it to, and gives that a paste delegate.
    /// `canPaste` is whether the clipboard holds a picture, from `clipboardHasPictures`.
    func pastesPictures(focused: Bool, canPaste: Bool, _ attach: @escaping ([NetworkImage]) -> Void) -> some View {
        modifier(PicturePaste(focused: focused, canPaste: canPaste, attach: attach))
    }
}

private struct PicturePaste: ViewModifier {
    let focused: Bool
    let canPaste: Bool
    let attach: ([NetworkImage]) -> Void
    @State private var paster = PicturePaster()

    func body(content: Content) -> some View {
        content
            .onChange(of: focused, initial: true) { _, focused in
                guard focused else { return }
                paster.attach = attach
                // The text view has focus once this turn of the run loop is done.
                DispatchQueue.main.async { paster.adopt(UIResponder.first) }
            }
            // The paster keeps the latest answer, so an answer that lands before the text view is
            // adopted still counts: the thread's reply asks the clipboard as the text takes focus.
            .onChange(of: canPaste, initial: true) { _, canPaste in paster.takesPictures(canPaste) }
    }
}

/// The text view's paste delegate: a picture becomes an attachment, and anything else pastes as plain
/// text, as it would have.
@MainActor private final class PicturePaster: NSObject, UITextPasteDelegate {
    var attach: ([NetworkImage]) -> Void = { _ in }
    private weak var field: UITextView?
    private weak var previous: UITextPasteDelegate?
    /// The latest `canPaste`, whether or not a text view is adopted yet.
    private var canPaste = false

    func adopt(_ responder: UIResponder?) {
        guard let field = responder as? UITextView else { return }
        if field.pasteDelegate !== self {
            previous = field.pasteDelegate
            field.pasteDelegate = self
        }
        self.field = field
        field.allowsEditingTextAttributes = canPaste
    }

    /// A text view offers Paste for a picture only while it takes styled text, which also adds Format
    /// to its menu, so it does only while the clipboard holds a picture.
    func takesPictures(_ canPaste: Bool) {
        self.canPaste = canPaste
        field?.allowsEditingTextAttributes = canPaste
    }

    func textPasteConfigurationSupporting(_ field: any UITextPasteConfigurationSupporting, transform item: any UITextPasteItem) {
        let provider = item.itemProvider
        if provider.registeredContentTypes.contains(where: { $0.conforms(to: .image) }) {
            item.setNoResult()
            let attach = attach
            Task {
                var pictures: [NetworkImage] = []
                if let data = await PastedPictures.data(from: provider), let picture = await PastedPictures.prepare(data) {
                    pictures.append(picture)
                }
                attach(pictures)
            }
        } else if (field as? UITextView)?.allowsEditingTextAttributes == true {
            // Styled text pastes plain, as it does while the clipboard holds no picture.
            Task {
                if let text = await PastedPictures.text(from: provider) {
                    item.setResult(string: text)
                } else {
                    item.setDefaultResult()
                }
            }
        } else if let previous, previous.responds(to: #selector(textPasteConfigurationSupporting(_:transform:))) {
            previous.textPasteConfigurationSupporting?(field, transform: item)
        } else {
            item.setDefaultResult()
        }
    }
}

private extension UIResponder {
    @MainActor private static weak var found: UIResponder?

    /// What has focus now, asked of the responder chain.
    @MainActor static var first: UIResponder? {
        found = nil
        UIApplication.shared.sendAction(#selector(fatlineFindFirst(_:)), to: nil, from: nil, for: nil)
        return found
    }

    @objc private func fatlineFindFirst(_ sender: Any?) {
        UIResponder.found = self
    }
}

extension View {
    /// Keeps `canPaste` true while the clipboard holds a picture, as copying here or in another app
    /// changes it. Asking doesn't read the clipboard, so iOS doesn't ask.
    func clipboardHasPictures(_ canPaste: Binding<Bool>) -> some View {
        modifier(ClipboardPictures(canPaste: canPaste))
    }
}

private struct ClipboardPictures: ViewModifier {
    @Binding var canPaste: Bool
    @Environment(\.scenePhase) private var scenePhase

    func body(content: Content) -> some View {
        content
            .onAppear { canPaste = UIPasteboard.general.hasImages }
            .onReceive(NotificationCenter.default.publisher(for: UIPasteboard.changedNotification)) { _ in
                canPaste = UIPasteboard.general.hasImages
            }
            .onChange(of: scenePhase) { _, phase in
                if phase == .active { canPaste = UIPasteboard.general.hasImages }
            }
    }
}
