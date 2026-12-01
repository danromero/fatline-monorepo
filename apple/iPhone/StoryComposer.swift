import PhotosUI
import SwiftUI
import UIKit

/// One picture in a story being written, its own story with its own line.
private struct StoryPicture: Identifiable {
    let id = UUID()
    let image: NetworkImage
    /// The picture at full size, for the sheet: the image's thumbnail is for the strip.
    let preview: UIImage
    var line = ""
}

/// Story mode in the composer's sheet. Always dark, as watching is. No draft is kept.
///
/// With no picture, refined A on the Stories canvas: the story fills the sheet in its one green, a line
/// of up to 140 characters centered and wrapping. ×, Post | Story and Share share the bar's 44 points;
/// Camera, Photo Library and Paste are 44-point circles in one glass capsule that rides just above the
/// keyboard, with "Deletes after 24 hours" on their center line.
///
/// With pictures, A3 on the Composer v2 page, with iOS's own picker (picked November 29, 2026): up to
/// ten at once, in the order picked, each its own story with its own line. The one showing fills the
/// sheet with its line in the viewer's chip; the strip under it shows their order (hold one and drag to
/// move it) and + adds more; Aa in the bar writes the line and the bin under it drops the picture; the
/// bottom names where they go, and for how long, beside Share. While the line is typed, only the chip
/// rides above the keyboard. Camera shows only where iOS says there is one.
struct StoryComposer: View {
    let host: String
    @Binding var mode: ComposerMode

    @Environment(NetworkModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    /// A text story's line. Its first picture takes it, and gives it back if it's removed.
    @State private var text = ""
    @State private var pictures: [StoryPicture] = []
    /// The picture showing, by its id; the first when it's gone.
    @State private var showing: UUID?
    @State private var picked: [PhotosPickerItem] = []
    @State private var choosing = false
    @State private var shooting = false
    @State private var preparing = false
    @State private var sending = false
    @State private var failure: String?
    @State private var canPaste = UIPasteboard.general.hasImages
    @FocusState private var focused: Bool

    private var destination: NetworkMembership? { model.memberships.first { $0.host == host } }
    /// False on a network deployed without a place to keep pictures, which says it takes none.
    private var takesPictures: Bool { host != model.selectedHost || model.maxPictures != 0 }
    private var hasCamera: Bool { UIImagePickerController.isSourceTypeAvailable(.camera) }
    private var current: Int? { pictures.firstIndex { $0.id == showing } ?? (pictures.isEmpty ? nil : 0) }
    /// How many more pictures fit: ten at once, and no more than the network keeps live for you.
    private var room: Int {
        let live = host == model.selectedHost ? model.yourStories?.stories.count ?? 0 : 0
        return max(0, min(NetworkStories.picksAtOnce, NetworkStories.maxLive - live) - pictures.count)
    }
    /// The line being written: the showing picture's, or a text story's.
    private var typed: String { current.map { pictures[$0].line } ?? text }
    private var line: Binding<String> {
        Binding(get: { typed }, set: { new in
            // One line, and no more than a story takes. Return is Done.
            if new.contains(where: \.isNewline) { focused = false }
            let one = new.trimmingCharacters(in: .newlines).components(separatedBy: .newlines).joined(separator: " ")
            let kept = one.count > NetworkStories.maxCharacters ? String(one.prefix(NetworkStories.maxCharacters)) : one
            if let index = current { pictures[index].line = kept } else { text = kept }
        })
    }
    private var canShare: Bool {
        guard !sending, !preparing, destination != nil else { return false }
        if !pictures.isEmpty { return pictures.allSatisfy { NetworkStories.text($0.line) != nil } }
        return !(NetworkStories.text(text) ?? "").isEmpty
    }
    private var shareTitle: String {
        if sending { return "Sharing…" }
        return pictures.count > 1 ? "Share \(pictures.count)" : "Share"
    }

    var body: some View {
        NavigationStack {
            ZStack {
                canvas
                    .ignoresSafeArea()
                if pictures.isEmpty {
                    field(caption: false)
                        .padding(.horizontal, 2 * FatlineStyle.gutter)
                }
                if preparing { ProgressView() }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            // A tap anywhere on the story goes to the line.
            .contentShape(.rect)
            .onTapGesture { focused = true }
            .overlay(alignment: .topTrailing) {
                if !pictures.isEmpty && !focused {
                    removeButton
                        .padding(.top, FatlineStyle.itemGap)
                        .padding(.trailing, FatlineStyle.gutter)
                }
            }
            // Just above the keyboard while typing, and above the home bar without it.
            .safeAreaInset(edge: .bottom, spacing: 0) { bottom }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { bar }
        }
        .foregroundStyle(FatlineStyle.storyText)
        .environment(\.colorScheme, .dark)
        .interactiveDismissDisabled(sending)
        .photosPicker(isPresented: $choosing, selection: $picked, maxSelectionCount: max(room, 1),
                      selectionBehavior: .ordered, matching: .images, preferredItemEncoding: .current)
        .onChange(of: picked) { _, items in
            guard !items.isEmpty else { return }
            picked = []
            preparing = true
            Task {
                var unread = 0
                var first: UUID?
                for item in items.prefix(room) {
                    if let found = await NetworkComposer.image(from: item), let added = add(found) {
                        first = first ?? added
                    } else {
                        unread += 1
                    }
                }
                // The first of those picked, as the strip reads left to right.
                if let first { showing = first }
                failure = unread == 0 ? nil : unread == 1 ? "Couldn’t read one picture." : "Couldn’t read \(unread) pictures."
                preparing = false
            }
        }
        .fullScreenCover(isPresented: $shooting) {
            CameraPicker { photo in
                shooting = false
                if let photo { shoot(photo) }
            }
            .ignoresSafeArea()
        }
        .onReceive(NotificationCenter.default.publisher(for: UIPasteboard.changedNotification)) { _ in
            canPaste = UIPasteboard.general.hasImages
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { canPaste = UIPasteboard.general.hasImages }
        }
    }

    /// × and Post | Story, then Share for a text story, or Aa for a picture's line, whose Share is at
    /// the bottom beside where it goes.
    @ToolbarContentBuilder private var bar: some ToolbarContent {
        ToolbarItem(placement: .cancellationAction) {
            Button("Cancel", systemImage: "xmark") { dismiss() }
                .disabled(sending)
                .accessibilityIdentifier("composer-cancel")
        }
        ToolbarItem(placement: .principal) {
            ComposerModePicker(mode: $mode)
        }
        .sharedBackgroundVisibility(.hidden)
        if pictures.isEmpty {
            ToolbarItem(placement: .confirmationAction) {
                Button(action: share) {
                    Text(shareTitle)
                        .foregroundStyle(canShare ? FatlineStyle.actionInk : FatlineStyle.secondary)
                }
                .buttonStyle(.glassProminent)
                .tint(FatlineStyle.action)
                .disabled(!canShare)
                .opacity(sending ? 0.6 : 1) // layout-ok: dimmed while posting, as composerHeader does
                .accessibilityIdentifier("network-post")
            }
        } else {
            // Plain glass, as × is: the prominent one is Share, at the bottom.
            ToolbarItem(placement: .topBarTrailing) {
                Button { focused = true } label: {
                    Text(verbatim: "Aa")
                        .font(FatlineStyle.bodyStrong)
                        .foregroundStyle(FatlineStyle.storyText)
                }
                .accessibilityLabel("Write a Line")
                .accessibilityIdentifier("story-line")
            }
        }
    }

    /// The story's ground, to the sheet's edges: the picture showing, with a fade behind the bar so it
    /// reads over it, or the one green.
    @ViewBuilder private var canvas: some View {
        if let index = current {
            Color.clear
                .overlay {
                    Image(uiImage: pictures[index].preview)
                        .resizable()
                        .scaledToFill()
                }
                .clipped()
                .overlay(alignment: .top) { fade(from: .top) }
                .accessibilityElement()
                .accessibilityLabel(pictures.count > 1 ? "Picture \(index + 1) of \(pictures.count)" : "Picture")
        } else {
            FatlineStyle.storyPaper
        }
    }

    private func fade(from edge: UnitPoint) -> some View {
        LinearGradient(colors: [PictureViewer.glassTint, .clear], startPoint: edge, endPoint: edge == .top ? .bottom : .top)
            .frame(height: FatlineStyle.storyFade)
            .allowsHitTesting(false)
    }

    /// The line on its own: big, centered, and wrapping as the viewer shows it.
    private func field(caption: Bool) -> some View {
        // A line break isn't taken (above).
        TextField("Story", text: line,
                  prompt: Text(caption ? "Add a line" : "Say something").foregroundStyle(FatlineStyle.storyText.opacity(0.6)), // layout-ok: the prompt's tint, not a size
                  axis: .vertical)
            .font(caption ? FatlineStyle.body : FatlineStyle.display)
            .foregroundStyle(FatlineStyle.storyText)
            .multilineTextAlignment(.center)
            .tint(FatlineStyle.action)
            .submitLabel(.done)
            .focused($focused)
            .onAppear { if pictures.isEmpty { focused = true } }
            .accessibilityIdentifier("story-text")
    }

    /// Over a picture, its line in the viewer's chip, as wide as its words. A hidden copy of the words
    /// sizes the chip, and the field fills it.
    private var caption: some View {
        Text(verbatim: (typed.isEmpty ? "Add a line" : typed) + " ")
            .font(FatlineStyle.body)
            .multilineTextAlignment(.center)
            .hidden()
            .overlay { field(caption: true) }
            .padding(.vertical, FatlineStyle.itemGap)
            .padding(.horizontal, FatlineStyle.groupGap)
            .background(FatlineStyle.storyCaption, in: .rect(cornerRadius: FatlineStyle.cardRadius, style: .continuous))
            .fixedSize(horizontal: false, vertical: true)
    }

    /// Under the story: a text story's tools, or a picture's line, the strip, and where it goes.
    @ViewBuilder private var bottom: some View {
        if pictures.isEmpty {
            tools
                .padding(.horizontal, FatlineStyle.gutter)
                .padding(.bottom, FatlineStyle.itemGap)
        } else {
            VStack(spacing: 0) {
                caption
                    .padding(.horizontal, 2 * FatlineStyle.gutter)
                if let failure {
                    Text(failure)
                        .font(FatlineStyle.meta)
                        .foregroundStyle(FatlineStyle.danger)
                        .padding(.horizontal, FatlineStyle.gutter)
                        .padding(.top, FatlineStyle.itemGap)
                }
                if !focused {
                    strip
                        .padding(.top, FatlineStyle.sectionGap)
                    destinationBar
                        .padding(.horizontal, FatlineStyle.gutter)
                        .padding(.top, FatlineStyle.groupGap)
                }
            }
            .frame(maxWidth: .infinity)
            .padding(.bottom, FatlineStyle.itemGap)
            // A fade that rides with all of it, so the chip and the strip read over any picture.
            .background(alignment: .bottom) {
                LinearGradient(colors: [.clear, PictureViewer.glassTint], startPoint: .top, endPoint: .bottom)
                    .padding(.top, -FatlineStyle.sectionGap)
                    .ignoresSafeArea(.container, edges: .bottom)
                    .allowsHitTesting(false)
            }
        }
    }

    /// Camera, Photo Library and Paste in one glass capsule, then how long the story lasts, or what went
    /// wrong.
    private var tools: some View {
        HStack(spacing: FatlineStyle.groupGap) {
            if takesPictures {
                HStack(spacing: 0) {
                    if hasCamera {
                        Button { shooting = true } label: { StoryTool(systemImage: "camera") }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Take Picture")
                            .accessibilityIdentifier("story-camera")
                    }
                    Button { choosing = true } label: { StoryTool(systemImage: "photo") }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Photo Library")
                        .accessibilityIdentifier("story-photo")
                    if canPaste {
                        Button(action: paste) { StoryTool(systemImage: "doc.on.clipboard") }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Paste Picture")
                            .accessibilityIdentifier("story-paste")
                    }
                }
                .glassEffect(.regular.interactive(), in: .capsule)
                .disabled(sending || preparing || room == 0)
            }
            VStack(alignment: .leading, spacing: 0) {
                Text("Deletes after 24 hours")
                    .foregroundStyle(FatlineStyle.storyText.opacity(0.72)) // layout-ok: the viewer's quiet text, not a size
                if let failure {
                    Text(failure)
                        .foregroundStyle(FatlineStyle.danger)
                }
            }
            .font(FatlineStyle.meta)
            .frame(maxWidth: .infinity, alignment: .leading)
            if text.count >= NetworkStories.maxCharacters - 20 {
                Text("\(text.count) / \(NetworkStories.maxCharacters)")
                    .font(FatlineStyle.meta)
                    .monospacedDigit()
                    .foregroundStyle(FatlineStyle.storyText.opacity(0.72)) // layout-ok: the viewer's quiet text, not a size
                    .accessibilityLabel("\(text.count) of \(NetworkStories.maxCharacters) characters")
            }
        }
        .frame(height: FatlineStyle.buttonHitHeight)
    }

    /// The bin under Aa: drops the picture showing.
    private var removeButton: some View {
        Button(action: removeShowing) {
            StoryTool(systemImage: "trash")
                .glassEffect(.regular.interactive(), in: .circle)
        }
        .buttonStyle(.plain)
        .disabled(sending)
        .accessibilityLabel("Remove This Picture")
        .accessibilityIdentifier("story-remove")
    }

    /// Each picture in order, the one showing ringed, then + for more. Hold one and drag it onto another
    /// to move it there.
    private var strip: some View {
        ScrollView(.horizontal) {
            HStack(spacing: FatlineStyle.itemGap) {
                ForEach(Array(pictures.enumerated()), id: \.element.id) { index, picture in
                    thumb(picture, index: index)
                }
                if room > 0 && takesPictures { addMenu }
            }
            .padding(.horizontal, FatlineStyle.gutter)
            // Room for the ring, which sits outside the picture.
            .padding(.vertical, FatlineStyle.storyThumbRing)
        }
        .scrollIndicators(.hidden)
        .padding(.vertical, -FatlineStyle.storyThumbRing)
        .disabled(sending)
    }

    private func thumb(_ picture: StoryPicture, index: Int) -> some View {
        let selected = picture.id == pictures[current ?? 0].id
        return Button { showing = picture.id } label: {
            Image(decorative: picture.image.thumbnail, scale: 1)
                .resizable()
                .scaledToFill()
                .frame(width: FatlineStyle.storyThumbWidth, height: FatlineStyle.storyThumbHeight)
                .clipShape(.rect(cornerRadius: FatlineStyle.storyThumbRadius, style: .continuous))
                .overlay {
                    if selected {
                        RoundedRectangle(cornerRadius: FatlineStyle.storyThumbRadius + FatlineStyle.storyThumbRing, style: .continuous)
                            .strokeBorder(FatlineStyle.storyText, lineWidth: FatlineStyle.storyThumbRing)
                            .padding(-FatlineStyle.storyThumbRing)
                    }
                }
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .draggable(picture.id.uuidString) {
            Image(decorative: picture.image.thumbnail, scale: 1)
                .resizable()
                .scaledToFill()
                .frame(width: FatlineStyle.storyThumbWidth, height: FatlineStyle.storyThumbHeight)
                .clipShape(.rect(cornerRadius: FatlineStyle.storyThumbRadius, style: .continuous))
        }
        .dropDestination(for: String.self) { ids, _ in move(ids.first, to: picture.id) }
        .accessibilityLabel("Story \(index + 1) of \(pictures.count)")
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityActions {
            if index > 0 { Button("Move Earlier") { pictures.swapAt(index, index - 1) } }
            if index < pictures.count - 1 { Button("Move Later") { pictures.swapAt(index, index + 1) } }
        }
    }

    /// + at the end of the strip: more from Photos, the camera, or the clipboard.
    private var addMenu: some View {
        Menu {
            Button("Photo Library", systemImage: "photo") { choosing = true }
            if hasCamera { Button("Take Picture", systemImage: "camera") { shooting = true } }
            if canPaste { Button("Paste Picture", systemImage: "doc.on.clipboard", action: paste) }
        } label: {
            Image(systemName: "plus")
                .font(FatlineStyle.bigGlyph)
                .foregroundStyle(FatlineStyle.storyText)
                .frame(width: FatlineStyle.storyThumbWidth, height: FatlineStyle.storyThumbHeight)
                .glassEffect(.regular.interactive(), in: .rect(cornerRadius: FatlineStyle.storyThumbRadius, style: .continuous))
        }
        .disabled(preparing)
        .accessibilityLabel("Add Pictures")
        .accessibilityIdentifier("story-add-more")
    }

    /// Where the stories go and for how long, beside Share.
    private var destinationBar: some View {
        HStack(spacing: FatlineStyle.itemGap) {
            if let destination {
                HStack(spacing: FatlineStyle.itemGap) {
                    NetworkMark(name: destination.title, icon: destination.icon, size: FatlineStyle.toolbarMark)
                    Text(verbatim: destination.title)
                        .font(FatlineStyle.bodyStrong)
                        .lineLimit(1)
                    Text("24 hours")
                        .font(FatlineStyle.body)
                        .foregroundStyle(FatlineStyle.storyText.opacity(0.72)) // layout-ok: the viewer's quiet text, not a size
                        .lineLimit(1)
                }
                // The mark's corner concentric with the capsule's: (44 - 28) / 2 = 8 around it.
                .padding(.leading, FatlineStyle.itemGap)
                .padding(.trailing, FatlineStyle.gutter)
                .frame(height: FatlineStyle.buttonHitHeight)
                .glassEffect(.regular, in: .capsule)
                .accessibilityElement(children: .combine)
                .accessibilityLabel("To \(destination.title), for 24 hours")
            }
            Spacer(minLength: 0)
            Button(action: share) {
                Text(shareTitle)
                    .font(FatlineStyle.bodyStrong)
                    .foregroundStyle(canShare ? FatlineStyle.actionInk : FatlineStyle.secondary)
                    .padding(.horizontal, FatlineStyle.gutter)
                    .frame(height: FatlineStyle.buttonHitHeight)
                    .background(canShare ? FatlineStyle.action : FatlineStyle.quiet, in: .capsule)
                    .opacity(sending ? 0.6 : 1) // layout-ok: dimmed while posting, as composerHeader does
            }
            .buttonStyle(.plain)
            .disabled(!canShare)
            .accessibilityIdentifier("network-post")
        }
    }

    /// Adds a picture after the others and shows it, and says which it is. The first takes a text
    /// story's line.
    @discardableResult private func add(_ found: NetworkImage) -> UUID? {
        guard room > 0, let preview = UIImage(data: found.data) else { return nil }
        var picture = StoryPicture(image: found, preview: preview)
        if pictures.isEmpty {
            picture.line = text
            text = ""
        }
        pictures.append(picture)
        showing = picture.id
        return picture.id
    }

    private func removeShowing() {
        guard let index = current else { return }
        let gone = pictures.remove(at: index)
        failure = nil
        if pictures.isEmpty {
            text = gone.line
            showing = nil
        } else {
            showing = pictures[min(index, pictures.count - 1)].id
        }
    }

    /// Moves the dragged picture to where `target` is, and shows it.
    private func move(_ id: String?, to target: UUID) -> Bool {
        guard let id, let from = pictures.firstIndex(where: { $0.id.uuidString == id }),
              let to = pictures.firstIndex(where: { $0.id == target }), from != to else { return false }
        let picture = pictures.remove(at: from)
        pictures.insert(picture, at: to)
        showing = picture.id
        return true
    }

    private func paste() {
        Task {
            let pasted = await PastedPictures.fromClipboard()
            if pasted.isEmpty {
                failure = "Couldn’t paste the picture."
            } else {
                failure = nil
                for picture in pasted.prefix(room) { add(picture) }
            }
        }
    }

    /// A picture from the camera, made ready away from the main thread as a picked one is.
    private func shoot(_ photo: UIImage) {
        preparing = true
        Task {
            if let found = await CameraPicker.prepare(photo) {
                add(found)
                failure = nil
            } else {
                failure = "Couldn’t read that picture."
            }
            preparing = false
        }
    }

    /// Shares the text story, or each picture as its own story in the strip's order. Each one shared
    /// leaves the strip, so after a failure Share sends only the rest.
    private func share() {
        guard canShare else { return }
        Platform.haptic(.tap)
        sending = true
        failure = nil
        focused = false
        Task {
            do {
                if pictures.isEmpty {
                    try await model.postStory(text: NetworkStories.text(text) ?? "", image: nil)
                } else {
                    // A second apart, the last now, so they show in this order.
                    let first = Date.now.addingTimeInterval(-TimeInterval(pictures.count - 1))
                    var index = 0
                    while let next = pictures.first {
                        try await model.postStory(text: NetworkStories.text(next.line) ?? "", image: next.image,
                                                  date: first.addingTimeInterval(TimeInterval(index)), last: pictures.count == 1)
                        pictures.removeFirst()
                        index += 1
                    }
                }
                Platform.haptic(.done)
                dismiss()
            } catch {
                Platform.haptic(.problem)
                failure = error.localizedDescription
                model.reportShown(error)
            }
            sending = false
        }
    }
}

/// One of the story's tools: a 20-point glyph in a 44-point circle, as the bar's buttons are.
private struct StoryTool: View {
    let systemImage: String

    var body: some View {
        Image(systemName: systemImage)
            .font(FatlineStyle.bigGlyph)
            .foregroundStyle(FatlineStyle.storyText)
            .frame(width: FatlineStyle.buttonHitHeight, height: FatlineStyle.buttonHitHeight)
            .contentShape(.circle)
    }
}

/// The system camera, for one picture. `done` gets the picture, or nil after Cancel.
private struct CameraPicker: UIViewControllerRepresentable {
    let done: (UIImage?) -> Void

    /// The picture as the network takes it, through the same path a picked or pasted one takes:
    /// upright, no larger than the network's longest side, and with its location and other details
    /// stripped. Encoded at full quality first, since the network's copy is encoded again.
    @concurrent static func prepare(_ photo: UIImage) async -> NetworkImage? {
        guard let data = photo.jpegData(compressionQuality: 1) else { return nil }
        return await PastedPictures.prepare(data)
    }

    func makeCoordinator() -> Coordinator { Coordinator(done: done) }

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ picker: UIImagePickerController, context: Context) {
        context.coordinator.done = done
    }

    @MainActor final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        var done: (UIImage?) -> Void

        init(done: @escaping (UIImage?) -> Void) {
            self.done = done
        }

        func imagePickerController(_ picker: UIImagePickerController,
                                   didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            done(info[.originalImage] as? UIImage)
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
            done(nil)
        }
    }
}
