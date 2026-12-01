import SwiftUI

/// What to watch: people from the row, snapshotted so the order holds while you watch, and where to
/// start. `hash` opens one story, as a like in Activity does.
struct StoryWatch: Identifiable {
    let id = UUID()
    let people: [NetworkStoryPerson]
    let start: UInt64
    var hash: String? = nil
}

/// Watching stories full screen, always dark like the picture viewer, zooming out of the ring tapped
/// (the Stories canvas's Viewer, ViewerText, and ViewerYours). Each story shows for 5 seconds, a
/// picture's once it's loaded; tap the right two thirds for the next, the left third for the one
/// before, hold to pause, and swipe down to close. It plays on through the row. Yours shows who's
/// seen it, and More deletes it; on someone else's, More reports it, as a post's Report does, and a
/// Reply field beside Like answers it with a post in the feed (the Replies to Stories canvas, A).
struct StoryViewer: View {
    let people: [NetworkStoryPerson]
    let host: String
    /// The person showing, which the row zooms back into on close.
    @Binding var current: UInt64

    @Environment(NetworkModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var person: Int
    @State private var index: Int
    @State private var progress: Double = 0
    @State private var holding = false
    @State private var pressStarted: Date?
    @State private var picture: CGImage?
    @State private var pictureFailed = false
    /// Your stories deleted while watching, which leave at once.
    @State private var deleted: Set<String> = []
    /// Likes shown before the network has them, by story.
    @State private var liked: [String: Bool] = [:]
    @State private var confirmingDelete = false
    @State private var showingMore = false
    @State private var reporting = false
    @State private var reportNote = ""
    @State private var showingViewers = false
    @State private var views: NetworkStoryViews?
    @State private var problem: Problem?
    /// Writing a reply: the story waits, dimmed, under the reply card.
    @State private var replying = false
    @State private var replyText = ""
    @State private var sending = false
    @State private var replyFailure: String?
    @FocusState private var replyFocused: Bool

    private struct Problem {
        var title = "Something went wrong"
        let message: String
    }

    init(people: [NetworkStoryPerson], host: String, current: Binding<UInt64>, hash: String? = nil) {
        self.people = people
        self.host = host
        _current = current
        let start = people.firstIndex { $0.fid == current.wrappedValue } ?? 0
        _person = State(initialValue: start)
        let stories = people.indices.contains(start) ? people[start] : nil
        let opened = hash.flatMap { hash in stories?.stories.firstIndex { $0.hash.lowercased() == hash.lowercased() } }
        _index = State(initialValue: opened ?? stories.map(NetworkStories.start) ?? 0)
    }

    private func stories(_ at: Int) -> [NetworkPost] {
        people.indices.contains(at) ? people[at].stories.filter { !deleted.contains($0.hash.lowercased()) } : []
    }

    private var story: NetworkPost? {
        let shown = stories(person)
        return shown.indices.contains(index) ? shown[index] : nil
    }

    private var isYours: Bool { story?.fid == model.ownFID }
    private var paused: Bool { holding || confirmingDelete || showingMore || reporting || showingViewers || replying || problem != nil }

    var body: some View {
        GeometryReader { geometry in
            ZStack {
                if let story { content(story, size: geometry.size) }
                // Tap left for back, right for next; hold anywhere to pause.
                Color.clear
                    .contentShape(.rect)
                    .onLongPressGesture(minimumDuration: 0.2, maximumDistance: FatlineStyle.groupGap, perform: {}) { pressing in
                        if pressing { pressStarted = .now }
                        holding = pressing
                    }
                    .simultaneousGesture(SpatialTapGesture().onEnded { tap in
                        if replying { return }
                        // A hold that ended isn't a tap.
                        if let pressStarted, Date.now.timeIntervalSince(pressStarted) > 0.3 { return }
                        if tap.location.x < geometry.size.width / 3 { back() } else { advance() }
                    })
                    .accessibilityHidden(true)
                // While writing a reply, the story dims, and a tap on it puts the reply away.
                if replying {
                    Color.black.opacity(0.4)
                        .contentShape(.rect)
                        .onTapGesture { cancelReply() }
                        .accessibilityHidden(true)
                }
            }
        }
        .ignoresSafeArea()
        .overlay(alignment: .top) { header }
        .overlay(alignment: .bottom) { controls }
        .background(story?.embeds.isEmpty == false ? FatlineStyle.paper : FatlineStyle.storyPaper)
        .environment(\.colorScheme, .dark)
        // The bars take the status bar's place, whose dark text wouldn't read over a picture.
        .statusBarHidden()
        .accessibilityAction(.escape) { dismiss() }
        .accessibilityAction(named: "Next story") { advance() }
        .accessibilityAction(named: "Previous story") { back() }
        .task(id: story?.hash) { await play() }
        .onChange(of: story?.hash) { replyText = "" }
        .task(id: isYours ? story?.hash : nil) { await loadViews() }
        .onChange(of: person) { _, person in
            if people.indices.contains(person) { current = people[person].fid }
        }
        .confirmationDialog("Delete this story?", isPresented: $confirmingDelete, titleVisibility: .visible) {
            Button("Delete Story", role: .destructive, action: delete)
        } message: {
            Text("It’s gone for everyone.")
        }
        .sheet(isPresented: $showingViewers) {
            if let story { StoryViewersSheet(story: story, views: views, host: host) }
        }
        .alert("Report this story?", isPresented: $reporting) {
            TextField("Note", text: $reportNote, prompt: Text("Optional note"))
            Button("Cancel", role: .cancel) {}
            Button("Report", action: report)
        } message: {
            Text("The admin of \(model.selected?.title ?? "this network") will see it.")
        }
        .alert(problem?.title ?? "", isPresented: Binding(get: { problem != nil }, set: { if !$0 { problem = nil } }), presenting: problem) { _ in
            Button("OK", role: .cancel) {}
        } message: { problem in
            Text(problem.message)
        }
    }

    // MARK: What shows

    @ViewBuilder private func content(_ story: NetworkPost, size: CGSize) -> some View {
        if let url = pictureURL(story) {
            ZStack {
                if let picture {
                    Image(decorative: picture, scale: 1)
                        .resizable()
                        .scaledToFill()
                        .frame(width: size.width, height: size.height)
                        .clipped()
                        .accessibilityLabel("Picture")
                } else if pictureFailed {
                    Text("Picture unavailable")
                        .font(FatlineStyle.body)
                        .foregroundStyle(FatlineStyle.secondary)
                } else {
                    ProgressView()
                }
            }
            .frame(width: size.width, height: size.height)
            .id(url)
            .overlay(alignment: .bottom) {
                if !story.text.isEmpty {
                    Text(verbatim: story.text)
                        .font(FatlineStyle.body)
                        .foregroundStyle(FatlineStyle.storyText)
                        .multilineTextAlignment(.center)
                        .padding(.vertical, FatlineStyle.itemGap)
                        .padding(.horizontal, FatlineStyle.groupGap)
                        .background(FatlineStyle.storyCaption, in: .rect(cornerRadius: FatlineStyle.cardRadius, style: .continuous))
                        .padding(.horizontal, 2 * FatlineStyle.gutter)
                        // Above the like and Seen by, clear of them.
                        .padding(.bottom, FatlineStyle.tabBarInset + FatlineStyle.tabBarHeight + 2 * FatlineStyle.sectionGap)
                }
            }
        } else {
            Text(verbatim: story.text)
                .font(FatlineStyle.display)
                .foregroundStyle(FatlineStyle.storyText)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 2 * FatlineStyle.gutter)
                .frame(width: size.width, height: size.height)
                .background(FatlineStyle.storyPaper)
        }
    }

    /// One bar a story over a face, name, and time, with More and Close.
    private var header: some View {
        VStack(spacing: FatlineStyle.castGap) {
            HStack(spacing: FatlineStyle.castGap) {
                ForEach(Array(stories(person).enumerated()), id: \.element.hash) { at, _ in
                    bar(at < index ? 1 : at == index ? progress : 0)
                }
            }
            .padding(.horizontal, FatlineStyle.gutter)
            .accessibilityElement()
            .accessibilityLabel("Story \(index + 1) of \(stories(person).count)")
            HStack(spacing: FatlineStyle.itemGap) {
                if people.indices.contains(person), let story {
                    let who = people[person]
                    let handle = model.handle(for: who.fid, named: who.username)
                    CastAvatar(url: avatar(who), handle: handle, size: FatlineStyle.activityAvatarSize, generated: GeneratedPicture(handle: handle))
                        .accessibilityHidden(true)
                    Text(verbatim: isYours ? "You" : handle)
                        .font(FatlineStyle.bodyStrong)
                        .lineLimit(1)
                    TimelineView(.everyMinute) { context in
                        Text(verbatim: FeedCast.shortAge(of: Date(timeIntervalSince1970: TimeInterval(story.time)), at: context.date))
                            .font(FatlineStyle.body)
                            .opacity(0.72)
                    }
                    Spacer(minLength: 0)
                    // Yours: Delete, which asks first. Someone else's: Report.
                    Button { if isYours { confirmingDelete = true } else { showingMore = true } } label: {
                        Image(systemName: "ellipsis")
                            .font(FatlineStyle.bigGlyph)
                            .frame(width: FatlineStyle.buttonHitHeight, height: FatlineStyle.buttonHitHeight)
                            .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("More")
                    .accessibilityIdentifier("story-more")
                    // A dialog rather than a Menu, so the story can stay paused while it's up.
                    .confirmationDialog("More", isPresented: $showingMore, titleVisibility: .hidden) {
                        Button("Report…", action: startReport)
                    }
                }
                Button { dismiss() } label: {
                    Image(systemName: "xmark")
                        .font(FatlineStyle.bigGlyph)
                        .frame(width: FatlineStyle.buttonHitHeight, height: FatlineStyle.buttonHitHeight)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Close")
                .accessibilityIdentifier("story-close")
            }
            .frame(height: FatlineStyle.buttonHitHeight)
            .padding(.leading, FatlineStyle.gutter)
            // Close's glyph on the gutter, inside its 44-point target.
            .padding(.trailing, FatlineStyle.gutter - FatlineStyle.groupGap)
        }
        .foregroundStyle(FatlineStyle.storyText)
        .padding(.top, FatlineStyle.itemGap)
        // A fade behind the bars and name, so they read over a bright picture.
        .background {
            if let story, pictureURL(story) != nil {
                LinearGradient(colors: [PictureViewer.glassTint, .clear], startPoint: .top, endPoint: .bottom)
                    .padding(.bottom, -FatlineStyle.sectionGap)
                    .ignoresSafeArea(edges: .top)
                    .allowsHitTesting(false)
            }
        }
    }

    private func bar(_ filled: Double) -> some View {
        Capsule()
            .fill(FatlineStyle.storyText.opacity(0.4))
            .overlay(alignment: .leading) {
                GeometryReader { geometry in
                    Capsule()
                        .fill(FatlineStyle.storyText)
                        .frame(width: geometry.size.width * filled)
                }
            }
            .frame(height: FatlineStyle.storyBar)
    }

    /// Like at the bottom right, where Compose sits, with Reply filling the rest of the row; on yours,
    /// the eye at the bottom left instead. Writing a reply, its card rides above the keyboard.
    @ViewBuilder private var controls: some View {
        if let story {
            if replying {
                replyCard(story)
            } else {
                HStack(alignment: .bottom, spacing: FatlineStyle.itemGap) {
                    if isYours {
                        seenBy(story)
                        Spacer(minLength: 0)
                    } else {
                        replyField(story)
                        likeButton(story)
                    }
                }
                .padding(.horizontal, FatlineStyle.tabBarInset)
                .padding(.bottom, FatlineStyle.tabBarInset)
                .ignoresSafeArea(.container, edges: .bottom)
            }
        }
    }

    /// "Reply to devon", a glass capsule as tall as Like and on its center line, as the reply capsule
    /// under an opened post is. Tapping it pauses the story and opens the card.
    private func replyField(_ story: NetworkPost) -> some View {
        let who = model.handle(for: story.fid)
        return Button { startReply() } label: {
            Text(verbatim: "Reply to \(who)")
                .font(FatlineStyle.body)
                .foregroundStyle(FatlineStyle.secondary)
                .lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, FatlineStyle.sectionGap)
                .frame(height: FatlineStyle.tabBarHeight)
                .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .glassEffect(.regular.tint(PictureViewer.glassTint).interactive(), in: .capsule)
        .accessibilityLabel("Reply to \(who)’s story")
        .accessibilityIdentifier("story-reply-field")
    }

    /// The reply card: whose story, the reply, and Post, which says where it goes. Its corners and Post's
    /// are concentric, as the opened post's reply card is.
    private func replyCard(_ story: NetworkPost) -> some View {
        let who = model.handle(for: story.fid)
        let count = NetworkMessages.characterCount(replyText)
        let empty = replyText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        return VStack(alignment: .leading, spacing: FatlineStyle.itemGap) {
            Text("Replying to \(Text(verbatim: who).font(FatlineStyle.metaStrong))’s story")
                .font(FatlineStyle.meta)
                .foregroundStyle(FatlineStyle.secondary)
                .lineLimit(1)
            if let replyFailure {
                Text(replyFailure)
                    .font(FatlineStyle.meta)
                    .foregroundStyle(FatlineStyle.danger)
                    .fixedSize(horizontal: false, vertical: true)
            }
            TextField("Reply", text: $replyText, prompt: Text("Your reply").foregroundStyle(FatlineStyle.secondary), axis: .vertical)
                .font(FatlineStyle.body)
                .lineSpacing(FatlineStyle.bodyLineSpacing)
                .lineLimit(1...5)
                .foregroundStyle(FatlineStyle.storyText)
                .focused($replyFocused)
                .accessibilityIdentifier("story-reply-text")
            HStack(spacing: FatlineStyle.itemGap) {
                // A reply goes when the story does (the owner, November 30, 2026).
                Text(verbatim: "In \(model.selected?.title ?? "this network")’s feed until the story ends")
                    .font(FatlineStyle.meta)
                    .foregroundStyle(FatlineStyle.secondary)
                    .lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if count >= NetworkMessages.maxCharacters - 30 {
                    Text("\(count) / \(NetworkMessages.maxCharacters)")
                        .font(FatlineStyle.meta)
                        .monospacedDigit()
                        .foregroundStyle(count > NetworkMessages.maxCharacters ? FatlineStyle.danger : FatlineStyle.secondary)
                }
                Button(sending ? "Posting…" : "Post", action: sendReply)
                    .buttonStyle(FatlinePrimaryButton(compact: true, minWidth: FatlineStyle.postPillWidth))
                    .disabled(empty || count > NetworkMessages.maxCharacters || sending)
                    .accessibilityIdentifier("story-reply-post")
            }
            .padding(.top, FatlineStyle.castGap)
        }
        .padding(FatlineStyle.groupGap)
        .glassEffect(.regular.tint(PictureViewer.glassTint), in: RoundedRectangle(cornerRadius: FatlineStyle.glassCardRadius, style: .continuous))
        .padding(.horizontal, FatlineStyle.gutter)
        .padding(.bottom, FatlineStyle.itemGap)
    }

    private func likeButton(_ story: NetworkPost) -> some View {
        let on = liked[story.hash.lowercased()] ?? story.liked
        return Button { like(story) } label: {
            Image(systemName: on ? "heart.fill" : "heart")
                .font(FatlineStyle.composeGlyph)
                .foregroundStyle(on ? FatlineStyle.storyLiked : FatlineStyle.storyText)
                .frame(width: FatlineStyle.tabBarHeight, height: FatlineStyle.tabBarHeight)
                .contentShape(.circle)
        }
        .buttonStyle(.plain)
        .glassEffect(.regular.tint(PictureViewer.glassTint).interactive(), in: .circle)
        .accessibilityLabel(on ? "Unlike" : "Like")
        .accessibilityIdentifier("story-like")
    }

    /// An eye and how many watched, then a pink heart and how many liked it once someone has (option D on
    /// the Seen by canvas's refine row, picked November 25, 2026), which opens the list with who and who
    /// liked it. With no views yet, the eye alone, a circle the size of Like's.
    private func seenBy(_ story: NetworkPost) -> some View {
        let count = views?.count ?? story.views ?? 0
        return Button { showingViewers = true } label: {
            HStack(spacing: FatlineStyle.groupGap) {
                HStack(spacing: FatlineStyle.itemGap) {
                    Image(systemName: "eye")
                        .font(FatlineStyle.composeGlyph)
                        .frame(width: FatlineStyle.glassGlyphBox, height: FatlineStyle.glassGlyphBox)
                    if count > 0 {
                        Text(verbatim: "\(count)")
                            .font(FatlineStyle.bodyStrong)
                            .monospacedDigit()
                    }
                }
                if story.likes > 0 {
                    HStack(spacing: FatlineStyle.itemGap) {
                        Image(systemName: "heart.fill")
                            .font(FatlineStyle.composeGlyph)
                            .foregroundStyle(FatlineStyle.storyLiked)
                            .frame(width: FatlineStyle.glassGlyphBox, height: FatlineStyle.glassGlyphBox)
                        Text(verbatim: "\(story.likes)")
                            .font(FatlineStyle.bodyStrong)
                            .monospacedDigit()
                    }
                }
            }
            .foregroundStyle(FatlineStyle.storyText)
            .padding(.horizontal, FatlineStyle.glassGlyphInset)
            .frame(height: FatlineStyle.tabBarHeight)
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .glassEffect(.regular.tint(PictureViewer.glassTint).interactive(), in: .capsule)
        .accessibilityLabel(count == 0 ? "No views yet" : "Seen by \(count)\(story.likes > 0 ? ", \(story.likes) liked it" : ""). Opens the list")
        .accessibilityIdentifier("story-seen-by")
    }

    // MARK: Playing

    private func play() async {
        guard let story else { return }
        progress = 0
        picture = nil
        pictureFailed = false
        model.markSeen(story)
        if let url = pictureURL(story) {
            var loaded = CastImages.cached(url, maxPixels: CastImages.feedPicturePixels)
            if loaded == nil { loaded = await CastImages.load(url, maxPixels: CastImages.feedPicturePixels) }
            // Checked before it shows: a story tapped past while its picture loaded would otherwise put
            // that picture over the one showing now.
            if Task.isCancelled { return }
            picture = loaded
            pictureFailed = loaded == nil
        }
        preloadNext()
        let step = 0.05
        while !Task.isCancelled {
            try? await Task.sleep(for: .seconds(step))
            if Task.isCancelled { return }
            if paused { continue }
            progress = min(progress + step / NetworkStories.showSeconds, 1)
            if progress >= 1 {
                advance()
                return
            }
        }
    }

    /// The next story's picture loads while this one shows.
    private func preloadNext() {
        let next = index + 1 < stories(person).count ? stories(person)[index + 1] : stories(person + 1).first
        guard let next, let url = pictureURL(next) else { return }
        Task { _ = await CastImages.load(url, maxPixels: CastImages.feedPicturePixels) }
    }

    private func advance() {
        if index + 1 < stories(person).count {
            index += 1
        } else if person + 1 < people.count, !stories(person + 1).isEmpty {
            person += 1
            index = NetworkStories.start(of: people[person])
        } else {
            dismiss()
        }
    }

    private func back() {
        if index > 0 {
            index -= 1
        } else if person > 0 {
            // Back to the last story of the person before, where you left them (members' feedback, November 30,
            // 2026: it went to their first).
            person -= 1
            index = max(stories(person).count - 1, 0)
        } else {
            progress = 0
        }
    }

    private func loadViews() async {
        guard let story, isYours else { return }
        views = nil
        views = try? await model.storyViews(story)
    }

    private func like(_ story: NetworkPost) {
        let key = story.hash.lowercased()
        let was = liked[key] ?? story.liked
        liked[key] = !was
        Platform.haptic(.pick)
        Task { await model.toggleLike(story, liked: was) }
    }

    private func delete() {
        guard let story else { return }
        Task {
            do {
                try await model.deleteStory(story)
                Platform.haptic(.done)
                deleted.insert(story.hash.lowercased())
                if stories(person).isEmpty {
                    dismiss()
                } else {
                    index = min(index, stories(person).count - 1)
                    progress = 0
                }
            } catch {
                Platform.haptic(.problem)
                problem = Problem(message: error.localizedDescription)
            }
        }
    }

    private func startReply() {
        replyFailure = nil
        replying = true
        replyFocused = true
    }

    /// Puts the reply away, keeping what was typed for this story, and the story plays on.
    private func cancelReply() {
        replyFocused = false
        replying = false
    }

    /// Posts the reply. It closes once the network has it, and the story plays on; if it couldn't go,
    /// the card says why and keeps it.
    private func sendReply() {
        guard let story, !sending else { return }
        let text = replyText.trimmingCharacters(in: .whitespacesAndNewlines)
        sending = true
        replyFailure = nil
        Task {
            do {
                try await model.replyToStory(story, text: text)
                Platform.haptic(.done)
                replyText = ""
                cancelReply()
            } catch {
                Platform.haptic(.problem)
                replyFailure = error.localizedDescription
            }
            sending = false
        }
    }

    private func startReport() {
        reportNote = ""
        reporting = true
    }

    /// As a post's Report: the network has it, or the alert says why not. The Reported toast shows under
    /// the viewer, so a tap says it went.
    private func report() {
        guard let story else { return }
        let note = String(reportNote.trimmingCharacters(in: .whitespacesAndNewlines).prefix(NetworkMessages.maxCharacters))
        Task {
            do {
                try await model.report(story, note: note)
                Platform.haptic(.done)
            } catch {
                Platform.haptic(.problem)
                problem = Problem(title: "Couldn’t report the story", message: error.localizedDescription)
            }
        }
    }

    private func pictureURL(_ story: NetworkPost) -> URL? {
        model.cast(for: story).pictures.first?.url
    }

    private func avatar(_ person: NetworkStoryPerson) -> URL? {
        let link = person.avatar ?? model.member(fid: person.fid)?.avatar
        return link.flatMap { FeedCast.networkMediaURL($0, host: host) }
    }
}

/// Who watched your story, newest first, likers marked with a heart.
private struct StoryViewersSheet: View {
    let story: NetworkPost
    let views: NetworkStoryViews?
    let host: String

    @Environment(NetworkModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var loaded: NetworkStoryViews?

    var body: some View {
        let shown = loaded ?? views
        NavigationStack {
            ScrollView {
                LazyVStack(spacing: 0) {
                    if let shown, shown.viewers.isEmpty {
                        Text("Nobody has seen it yet.")
                            .font(FatlineStyle.body)
                            .foregroundStyle(FatlineStyle.secondary)
                            .padding(FatlineStyle.sectionGap)
                    }
                    ForEach(shown?.viewers ?? []) { viewer in
                        if viewer.id != shown?.viewers.first?.id { FatlineDivider(inset: FatlineStyle.gutter).padding(.leading, FatlineStyle.avatarSize + FatlineStyle.avatarGap) }
                        row(viewer)
                    }
                }
            }
            .overlay {
                if shown == nil { ProgressView() }
            }
            .fatlineTitle(shown.map { "Seen by \($0.count)" } ?? "Seen by")
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done", systemImage: "checkmark") { dismiss() }
                }
            }
            .background(FatlineStyle.paper.ignoresSafeArea())
        }
        .presentationDetents([.medium, .large])
        // Dark, as the viewer under it is.
        .environment(\.colorScheme, .dark)
        .task { loaded = try? await model.storyViews(story) }
    }

    private func row(_ viewer: NetworkStoryViews.Viewer) -> some View {
        let name = model.handle(for: viewer.fid, named: viewer.username)
        return HStack(spacing: FatlineStyle.avatarGap) {
            CastAvatar(url: viewer.avatar.flatMap { FeedCast.networkMediaURL($0, host: host) }, handle: name,
                       generated: GeneratedPicture(handle: name))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 0) {
                Text(verbatim: name)
                    .font(FatlineStyle.bodyStrong)
                    .lineLimit(1)
                Text(verbatim: FeedCast.shortAge(of: Date(timeIntervalSince1970: TimeInterval(viewer.time)), at: .now))
                    .font(FatlineStyle.meta)
                    .foregroundStyle(FatlineStyle.secondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if viewer.liked {
                Image(systemName: "heart.fill")
                    .font(FatlineStyle.body)
                    .foregroundStyle(FatlineStyle.storyLiked)
                    .accessibilityLabel("Liked it")
            }
        }
        .foregroundStyle(FatlineStyle.ink)
        .padding(.horizontal, FatlineStyle.gutter)
        .frame(minHeight: FatlineStyle.listRowHeight)
        .accessibilityElement(children: .combine)
    }
}
