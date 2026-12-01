import PhotosUI
import SwiftUI
import UIKit

/// Writing a post in a network, as a sheet over its feed: up to 280 characters, as many pictures as the
/// network takes (`maxPictures`, 10 on a network that's updated), and a link card. A link in the text
/// becomes a card, which the post carries as its link while there's room, until the card's × takes it
/// off and leaves the link as plain text. The sheet posts to the network it opened on, and names it, so
/// a post can't land in another network by mistake. Its text is kept per network until the post is in.
/// The draft looks like the post it becomes: your picture on the gutter, and the text, pictures, and
/// link card in the feed's column. Typing @ suggests the network's members. A link to a post in this
/// network, pasted or typed, leaves the text and the post shows as its quote's card, with × to drop it:
/// there's no Quote button (design/quote-posts-plan.md).
struct NetworkComposer: View {
    let host: String

    /// `story` opens on Story, as your face in the stories row does with none live.
    init(host: String, story: Bool = false) {
        self.host = host
        _mode = State(initialValue: story && NetworkStories.available ? .story : .post)
    }

    @Environment(NetworkModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    /// The caret, for the @name being typed.
    @State private var selection: TextSelection?
    @State private var images: [NetworkImage] = []
    @State private var removedLinks: Set<URL> = []
    /// The post this one quotes, once its link has left the text. It takes a link's place.
    @State private var quote: NetworkPost?
    /// Posts whose links stay in the text: not on the network, deleted, or the quote's × took them off.
    @State private var unquotable: Set<String> = []
    /// The link card's title and description, with the link they were read for.
    @State private var preview: (link: URL, read: LinkPreview?)?
    @State private var sending = false
    @State private var failure: String?
    @State private var choosing = false
    @State private var picked: [PhotosPickerItem] = []
    /// Picked photos still being made ready, which Post waits for.
    @State private var preparing = 0
    /// The clipboard holds a picture, so Add Image offers Paste Picture. Asking doesn't read it.
    @State private var canPaste = UIPasteboard.general.hasImages
    /// The saved draft has been read, so saving won't write over it.
    @State private var loaded = false
    /// The post is in, so closing doesn't save its text again.
    @State private var posted = false
    @FocusState private var focused: Bool
    /// Post or Story, where the network takes stories (NetworkStories).
    @State private var mode: ComposerMode

    private var destination: NetworkMembership? { model.memberships.first { $0.host == host } }
    private var drafts: DraftStore { NetworkDrafts.store(for: host) }
    private var count: Int { NetworkMessages.characterCount(text) }
    private var over: Bool { count > NetworkMessages.maxCharacters }
    /// How many pictures this network says a post can have. Nil until it says, or if it never will.
    private var networkPictures: Int? { host == model.selectedHost ? model.maxPictures : nil }
    /// The link card shows while there's room for it beside the pictures and the quote. A link to a
    /// post gets none: the page behind it says only "Fatline".
    private var link: URL? {
        guard NetworkMessages.hasRoomForLink(pictures: images.count + (quote == nil ? 0 : 1), network: networkPictures),
              let found = LinkPreview.firstLink(in: text), PostLink(found) == nil else { return nil }
        return removedLinks.contains(found) ? nil : found
    }
    private var roomForImages: Int {
        max(NetworkMessages.pictureLimit(network: networkPictures, link: link != nil || quote != nil) - images.count, 0)
    }
    /// A link in the text to a post in this network, while there's room to quote it. A quote takes a
    /// link's place.
    private var quoteCandidate: (hash: String, range: Range<String.Index>)? {
        guard quote == nil, NetworkMessages.hasRoomForLink(pictures: images.count, network: networkPictures),
              let found = QuoteLinks.first(in: text, host: host), !unquotable.contains(found.link.hash) else { return nil }
        return (found.link.hash, found.range)
    }
    private var canSend: Bool {
        !sending && destination != nil && !over && preparing == 0
            && (!text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !images.isEmpty || quote != nil)
    }
    private var yourHandle: String { model.you?.handle ?? destination.map { model.handle(for: $0.fid) } ?? "" }
    private var yourPicture: URL? { model.you?.avatar.flatMap { FeedCast.networkMediaURL($0, host: host) } }
    /// The @name just before the caret, while the text has focus.
    private var mention: (range: Range<String.Index>, name: String)? {
        guard focused, case .selection(let range)? = selection?.indices, range.isEmpty, range.upperBound <= text.endIndex else { return nil }
        return MentionSuggestions.query(in: text, caret: range.upperBound)
    }
    /// The members it could be. The members are the network's that's showing, which is this one's.
    private var suggestions: [NetworkMember] {
        guard let mention else { return [] }
        return model.mentionSuggestions(matching: mention.name, for: host,
                                        startsPost: MentionSuggestions.startsPost(text, before: mention.range))
    }

    /// Who sees the post and how long it lasts, until your first post here from this device or the ×.
    private var firstPostTip: NetworkFirstPostTip? { model.firstPostTip(for: host) }

    /// Post | Story in the header, where this network's stories show.
    private var offersStories: Bool { host == model.selectedHost && model.showsStories }

    var body: some View {
        if mode == .story && offersStories {
            StoryComposer(host: host, mode: $mode)
        } else {
            postComposer
        }
    }

    private var postComposer: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    CastDivider()
                    HStack(alignment: .top, spacing: FatlineStyle.avatarGap) {
                        CastAvatar(url: yourPicture, handle: yourHandle, generated: GeneratedPicture(handle: yourHandle))
                            .padding(.top, FatlineStyle.avatarTopInset)
                            .accessibilityHidden(true)
                        column
                    }
                    .padding(.horizontal, FatlineStyle.gutter)
                    .padding(.top, FatlineStyle.rowPadding)
                    .padding(.bottom, FatlineStyle.gutter)
                }
            }
            .scrollDismissesKeyboard(.interactively)
            // A tap anywhere under the text goes to the text.
            .background {
                Color.clear
                    .contentShape(.rect)
                    .onTapGesture { focused = true }
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                VStack(spacing: 0) {
                    let members = suggestions
                    if !members.isEmpty {
                        MentionList(members: members, host: host, pick: complete)
                    } else if let tip = firstPostTip {
                        FirstPostTip(tip: tip) { model.firstPostTipDone(host) }
                            .padding(.horizontal, FatlineStyle.gutter)
                            .padding(.bottom, FatlineStyle.gutter)
                            .background(FatlineStyle.paper)
                            .transition(.opacity)
                    }
                    bar
                }
                .animation(.snappy(duration: 0.28), value: firstPostTip)
            }
            .composerHeader(post: sending ? "Posting…" : "Post", canPost: canSend, working: sending, canCancel: !sending,
                            titleBackground: offersStories ? .hidden : .automatic, cancel: cancel, send: send) {
                if offersStories {
                    ComposerModePicker(mode: $mode)
                } else if let destination {
                    ComposerTitle(name: destination.title, label: "Posting to \(destination.label)") {
                        NetworkMark(name: destination.title, icon: destination.icon, size: ComposerTitle<EmptyView>.markSize)
                    }
                }
            }
            .background(FatlineStyle.paper.ignoresSafeArea())
        }
        .foregroundStyle(FatlineStyle.ink)
        .background(FatlineStyle.paper.ignoresSafeArea())
        .interactiveDismissDisabled(sending)
        // The draft is read before the sheet's first frame, so the text is there as it slides up.
        .onAppear {
            if !loaded {
                text = (try? drafts.load()) ?? ""
                loaded = true
            }
        }
        // A post's link in the text becomes its quote once the network has the post. Until then, or if
        // it doesn't, the link stays in the text as typed.
        .task(id: quoteCandidate?.hash) {
            guard let hash = quoteCandidate?.hash else { return }
            guard let found = await model.quotable(hash) else {
                if !Task.isCancelled { unquotable.insert(hash) }
                return
            }
            guard !Task.isCancelled, quote == nil, let current = quoteCandidate, current.hash == hash else { return }
            let removed = QuoteLinks.removing(current.range, from: text)
            let caret = QuoteLinks.caret(removing: current.range, from: text, leaving: removed)
            text = removed
            selection = TextSelection(insertionPoint: caret)
            quote = found
            Platform.haptic(.pick)
        }
        .task(id: text) {
            // A change to the text cancels this wait, so a save happens once typing pauses.
            do { try await Task.sleep(for: .seconds(0.5)) } catch { return }
            saveDraft()
        }
        // Swiping the sheet down keeps the draft, as Cancel does. A post ends the tip once the sheet is
        // gone, so it doesn't leave the sheet as it slides down.
        .onDisappear {
            saveDraft()
            if posted { model.firstPostTipDone(host) }
        }
        // One tick on going over the limit, the moment Post turns off.
        .onChange(of: over) { _, over in
            if over { Platform.haptic(.pick) }
        }
        .photosPicker(isPresented: $choosing, selection: $picked, maxSelectionCount: max(roomForImages, 1),
                      selectionBehavior: .ordered, matching: .images, preferredItemEncoding: .current)
        .onChange(of: picked) { _, items in
            guard !items.isEmpty else { return }
            picked = []
            preparing += items.count
            Task {
                // Each shows as it's ready, so ten don't all wait for the last.
                for item in items {
                    if let image = await Self.image(from: item) { attach([image]) }
                    preparing -= 1
                }
            }
        }
        .clipboardHasPictures($canPaste)
    }

    /// The text, then pictures and the link card, in the feed's column beside your picture.
    private var column: some View {
        VStack(alignment: .leading, spacing: 0) {
            TextField("Post", text: $text, selection: $selection,
                      prompt: Text("Write a post…").foregroundStyle(FatlineStyle.secondary), axis: .vertical)
                .font(FatlineStyle.body)
                .lineSpacing(FatlineStyle.bodyLineSpacing)
                .focused($focused)
                .pastesPictures(focused: focused, canPaste: canPaste, pasted)
                // Focused as it appears, so the keyboard comes up with the sheet, not after it.
                .onAppear {
                    focused = true
                    // A saved draft's caret at its end, once the field has focus: set before, the field put
                    // it after the first letter, so typing went in there.
                    DispatchQueue.main.async { selection = TextSelection(insertionPoint: text.endIndex) }
                }
                .accessibilityIdentifier("network-post-text")
            if !images.isEmpty || link != nil || quote != nil {
                VStack(alignment: .leading, spacing: FatlineStyle.itemGap) {
                    if !images.isEmpty || link != nil { attachments }
                    if let quote {
                        QuoteCard(quote: model.quote(of: quote), mediaHost: host,
                                  trailingRoom: FatlineStyle.buttonHitHeight - FatlineStyle.groupGap)
                            .overlay(alignment: .topTrailing) {
                                RemoveAttachmentButton(label: "Remove quote") {
                                    unquotable.insert(quote.hash.lowercased())
                                    self.quote = nil
                                    failure = nil
                                }
                            }
                    }
                }
                .padding(.top, FatlineStyle.gutter)
            }
            if let failure {
                Text(failure)
                    .font(FatlineStyle.meta)
                    .foregroundStyle(FatlineStyle.danger)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, FatlineStyle.itemGap)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .avatarColumn()
    }

    /// Puts in the member's whole @username and a space, with the caret after it.
    private func complete(_ member: NetworkMember) {
        guard let mention else { return }
        Platform.haptic(.pick)
        let done = MentionSuggestions.complete(text, range: mention.range, with: member.username)
        text = done.text
        selection = TextSelection(insertionPoint: done.caret)
    }

    /// Pictures, then the link card while there's room: a full-width card on its own, or one as tall as
    /// a picture beside it. Two or more pictures swipe sideways in a row, as the feed's do, with the
    /// card under them.
    @ViewBuilder private var attachments: some View {
        if images.count > 1 {
            VStack(alignment: .leading, spacing: FatlineStyle.itemGap) {
                pictureRow
                if let link { linkCard(link, beside: false) }
            }
        } else {
            HStack(alignment: .top, spacing: FatlineStyle.itemGap) {
                ForEach(images) { thumbnail($0) }
                if let link { linkCard(link, beside: !images.isEmpty) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    /// From the text column off the screen's edge, and under your picture once swiped, as the feed's row.
    /// Under a line or less of text, it keeps to the column instead of swiping over your picture.
    private var pictureRow: some View {
        ScrollView(.horizontal) {
            HStack(spacing: FatlineStyle.itemGap) {
                ForEach(images) { thumbnail($0) }
            }
        }
        .scrollIndicators(.hidden)
        .frame(height: FatlineStyle.attachmentSide)
        .pastColumn(FatlineStyle.textColumn, clearingAvatar: true)
    }

    private func thumbnail(_ image: NetworkImage) -> some View {
        Image(decorative: image.thumbnail, scale: 1)
            .resizable()
            .interpolation(.high)
            .scaledToFill()
            .frame(width: FatlineStyle.attachmentSide, height: FatlineStyle.attachmentSide)
            .clipShape(.rect(cornerRadius: FatlineStyle.cardRadius, style: .continuous))
            .accessibilityElement()
            .accessibilityLabel("Picture")
            .overlay(alignment: .topTrailing) {
                RemoveAttachmentButton(label: "Remove picture") {
                    images.removeAll { $0.id == image.id }
                    failure = nil
                }
            }
    }

    private func linkCard(_ link: URL, beside: Bool) -> some View {
        ComposerLinkCard(url: link, preview: preview?.link == link ? preview?.read : nil, beside: beside) {
            removedLinks.insert(link)
        }
        .task(id: link) {
            // Read once for each link, even as the card moves from beside a picture to under the row.
            guard preview?.link != link else { return }
            // Typing changes the link letter by letter, so a page read for an earlier one is dropped.
            let read = await LinkPreview.load(link)
            if !Task.isCancelled { preview = (link, read) }
        }
    }

    /// Add Image on the gutter, and from 250 characters the count on the trailing gutter.
    private var bar: some View {
        VStack(spacing: 0) {
            FatlineDivider()
            HStack(spacing: FatlineStyle.itemGap) {
                // A network deployed without a place to keep pictures takes none, so there's no button.
                if networkPictures != 0 {
                    Menu {
                        Button("Photo Library", systemImage: "photo.on.rectangle") { choosing = true }
                        if canPaste {
                            Button("Paste Picture", systemImage: "doc.on.clipboard", action: paste)
                        }
                    } label: {
                        Image(systemName: "photo")
                            .font(.system(size: FatlineStyle.bodySize)) // layout-ok: a 20-point glyph standing alone, as on the canvas
                            .foregroundStyle(roomForImages > 0 ? FatlineStyle.secondary : FatlineStyle.outline)
                            .frame(width: FatlineStyle.buttonHitHeight, height: FatlineStyle.buttonHitHeight)
                            .contentShape(.rect)
                    }
                    .menuStyle(.button)
                    // Photo Library first, read from the top, wherever the menu opens.
                    .menuOrder(.fixed)
                    .buttonStyle(.plain)

                    .disabled(roomForImages == 0 || sending)
                    .accessibilityLabel(roomForImages > 0 ? "Add Image" : "Add Image. \(NetworkMessages.pictureLimitText(network: networkPictures))")
                    .accessibilityIdentifier("network-add-image")
                }
                Spacer(minLength: FatlineStyle.itemGap)
                if count >= NetworkMessages.maxCharacters - 30 {
                    Text("\(count) / \(NetworkMessages.maxCharacters)")
                        .font(FatlineStyle.meta)
                        .monospacedDigit()
                        .foregroundStyle(over ? FatlineStyle.danger : FatlineStyle.secondary)
                        .accessibilityLabel("\(count) of \(NetworkMessages.maxCharacters) characters")
                }
            }
            // The glyph is 20 wide in its 44-point target, so it sits on the gutter.
            .padding(.leading, FatlineStyle.gutter - FatlineStyle.groupGap)
            .padding(.trailing, FatlineStyle.gutter)
            .frame(minHeight: FatlineStyle.sheetBarHeight)
        }
        .background(FatlineStyle.paper)
    }

    private func paste() {
        Task { pasted(await PastedPictures.fromClipboard()) }
    }

    private func pasted(_ pictures: [NetworkImage]) {
        if pictures.isEmpty {
            failure = "Couldn’t paste the picture."
        } else {
            attach(pictures)
        }
    }

    private func attach(_ added: [NetworkImage]) {
        let room = roomForImages
        let full = NetworkMessages.pictureLimitText(network: networkPictures)
        guard room > 0, !added.isEmpty else {
            if !added.isEmpty { failure = full }
            return
        }
        images.append(contentsOf: added.prefix(room))
        failure = added.count > room ? full : nil
    }

    /// Each picked picture, read as it is and made ready for the network away from the main thread.
    /// Your profile's Change Picture uses it too.
    static func images(from items: [PhotosPickerItem]) async -> [NetworkImage] {
        var found: [NetworkImage] = []
        for item in items {
            if let picture = await Self.image(from: item) { found.append(picture) }
        }
        return found
    }

    /// One picked picture, made ready for the network away from the main thread. Nil if it can't be read.
    static func image(from item: PhotosPickerItem) async -> NetworkImage? {
        guard let data = try? await item.loadTransferable(type: Data.self) else { return nil }
        return await PastedPictures.prepare(data)
    }

    private func cancel() {
        saveDraft()
        dismiss()
    }

    /// A quote is kept as its link at the end of the text, which becomes the quote again when the draft
    /// opens.
    private func saveDraft() {
        guard loaded, !posted else { return }
        let link = quote.flatMap { model.link(for: $0)?.absoluteString }
        try? drafts.save(link.map { text.isEmpty ? $0 : text + " " + $0 } ?? text)
    }

    private func send() {
        guard canSend else { return }
        Platform.haptic(.tap)
        sending = true
        failure = nil
        Task {
            do {
                // A picked @name leaves a space after it, which the post doesn't need.
                try await model.post(to: host, text: text.trimmingCharacters(in: .whitespacesAndNewlines),
                                     link: link?.absoluteString, images: images, quote: quote)
                posted = true
                try? drafts.save("")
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

/// The first-post tip (NetworkFirstPostTip) in the Sent toast's look, with a lock where its check goes, so
/// its text starts on the text column, under the draft's. Its × sits on the title's center line.
private struct FirstPostTip: View {
    let tip: NetworkFirstPostTip
    let close: () -> Void

    var body: some View {
        HStack(alignment: .top, spacing: FatlineStyle.toastGlyphGap) {
            Image(systemName: "lock")
                .font(FatlineStyle.markGlyph)
                .foregroundStyle(FatlineStyle.action)
                .frame(width: FatlineStyle.toastGlyph, height: FatlineStyle.toastGlyph)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: FatlineStyle.castGap) {
                Text(tip.title)
                    .font(FatlineStyle.bodyStrong)
                    .frame(minHeight: FatlineStyle.toastGlyph, alignment: .leading)
                Text(tip.detail)
                    .font(FatlineStyle.meta)
                    .foregroundStyle(FatlineStyle.secondary)
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            // Clear of the ×'s target.
            .padding(.trailing, FatlineStyle.buttonHitHeight - FatlineStyle.toastPadding)
        }
        .padding(FatlineStyle.toastPadding)
        .background(FatlineStyle.quiet, in: .rect(cornerRadius: FatlineStyle.toastRadius, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: FatlineStyle.toastRadius, style: .continuous).strokeBorder(FatlineStyle.line)
        }
        .overlay(alignment: .topTrailing) {
            Button(action: close) {
                Image(systemName: "xmark")
                    .font(FatlineStyle.metaStrong)
                    .foregroundStyle(FatlineStyle.secondary)
                    .frame(width: FatlineStyle.buttonHitHeight, height: FatlineStyle.buttonHitHeight)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Close")
            .accessibilityIdentifier("first-post-tip-close")
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("first-post-tip")
    }
}

/// A link's title, description, and site, with × to keep the link as plain text. Beside a picture it
/// takes the picture's height, with two lines each and the site at the bottom.
private struct ComposerLinkCard: View {
    let url: URL
    let preview: LinkPreview?
    let beside: Bool
    let remove: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 2) { // layout-ok: a title and its line read as one
            Text(verbatim: preview?.title ?? FeedCast.label(for: url))
                .font(FatlineStyle.bodyStrong)
                .lineLimit(beside ? 2 : 1)
            if let description = preview?.description {
                Text(verbatim: description)
                    .font(FatlineStyle.meta)
                    .foregroundStyle(FatlineStyle.secondary)
                    .lineLimit(beside ? 2 : 1)
            }
            if beside { Spacer(minLength: 0) }
            Text(verbatim: url.host() ?? url.absoluteString)
                .font(FatlineStyle.meta)
                .foregroundStyle(FatlineStyle.secondary)
                .lineLimit(1)
                .padding(.top, beside ? 0 : FatlineStyle.castGap)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(FatlineStyle.groupGap)
        // Clears the × in its 44-point target.
        .padding(.trailing, FatlineStyle.buttonHitHeight - FatlineStyle.groupGap)
        .frame(height: beside ? FatlineStyle.attachmentSide : nil)
        .background(FatlineStyle.quiet, in: .rect(cornerRadius: FatlineStyle.cardRadius, style: .continuous))
        .accessibilityElement(children: .combine)
        .overlay(alignment: .topTrailing) { RemoveAttachmentButton(label: "Remove link preview", action: remove) }
    }
}

/// The × on an attachment: a small dark circle in a 44-point target at the corner.
struct RemoveAttachmentButton: View {
    let label: String
    /// The target around the 24-point circle. The reply card's small pictures take a tighter one.
    var target = FatlineStyle.buttonHitHeight
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: "xmark")
                .font(.system(size: 9, weight: .bold)) // layout-ok: the glyph in the 24-point circle, as on the canvas
                .foregroundStyle(FatlineStyle.paper)
                .frame(width: FatlineStyle.removeButtonSize, height: FatlineStyle.removeButtonSize)
                .background(FatlineStyle.ink.opacity(0.72), in: .circle)
                .frame(width: target, height: target)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }
}
