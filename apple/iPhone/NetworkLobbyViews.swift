import SwiftUI

/// The Lobby's glass circle in Home's top bar, beside Members (the Lobby refinements canvas, A, picked
/// November 30, 2026), with a green dot while someone has the room open. It reads the room every 30
/// seconds while it shows, without counting you there. Only with Labs' Lobby on, on a network that has
/// one (`NetworkModel.showsLobby`).
struct NetworkLobbyButton: View {
    let open: () -> Void

    @Environment(NetworkModel.self) private var model

    var body: some View {
        let here = model.lobby.here.count
        Button(action: open) {
            // Small, as Members' person.2 beside it is, so the two glyphs weigh the same.
            Image(systemName: "bubble.left")
                .imageScale(.small)
                .frame(width: FatlineStyle.toolbarMark, height: FatlineStyle.toolbarMark)
                .unreadDot(here > 0, inset: -3, color: FatlineStyle.mention) // layout-ok: the dot sits over the glyph's corner, as on a network's mark
        }
        .accessibilityLabel(here > 0 ? "Lobby, \(here) here" : "Lobby")
        .accessibilityIdentifier("network-lobby")
        .task(id: model.selectedHost) {
            while !Task.isCancelled {
                await model.refreshLobby(here: false)
                try? await Task.sleep(for: NetworkLobby.barPoll)
            }
        }
    }
}

/// A member's face in the Lobby, from the picture link the room sent, or their generated picture.
private struct LobbyFace: View {
    let person: NetworkLobbyPerson
    var size = FatlineStyle.activityAvatarSize

    @Environment(NetworkModel.self) private var model

    var body: some View {
        let url = model.selectedHost.flatMap { host in person.avatar.flatMap { FeedCast.networkMediaURL($0, host: host) } }
        CastAvatar(url: url, handle: person.username, size: size, generated: GeneratedPicture(username: person.username, fid: person.fid))
            .frame(width: size, height: size)
    }
}

/// The Lobby (the Lobby refinements canvas, B and C): "Lobby" with who's here under it, their faces in
/// a glass capsule that opens Here now, the last six hours' lines as bubbles, and a glass field. Others'
/// lines sit on the left under their name, a run of them sharing one name and face; yours sit on the
/// right in ink. A line you say shows at once, faded while it goes. Lines fade in their last 15 minutes
/// and go at their end. The room stays fresh while it shows (`NetworkModel.keepLobbyFresh`), which
/// counts you there.
struct NetworkLobbyView: View {
    @Environment(NetworkModel.self) private var model
    @Environment(\.scenePhase) private var scenePhase
    @State private var draft = ""
    @State private var position = ScrollPosition(edge: .bottom)
    @State private var showingHere = false
    @FocusState private var focused: Bool

    private var count: Int { NetworkMessages.characterCount(draft) }
    private var canSend: Bool {
        !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && count <= NetworkLobby.maxCharacters
    }

    var body: some View {
        let room = model.lobby
        let you = model.ownFID
        let faces = Array(NetworkLobby.othersFirst(room.here, you: you).prefix(3))
        ScrollView {
            VStack(spacing: FatlineStyle.groupGap) {
                pill
                if room.loaded && room.lines.isEmpty && room.outgoing.isEmpty {
                    Text("Nobody’s said anything yet.")
                        .font(FatlineStyle.meta)
                        .foregroundStyle(FatlineStyle.secondary)
                }
                TimelineView(.periodic(from: .now, by: 30)) { context in
                    let now = Int64(context.date.timeIntervalSince1970)
                    let runs = NetworkLobby.runs(room.lines.filter { $0.ends > now })
                    // Lines still going join your last run when it's the newest, as more of the same run.
                    let joining = !room.outgoing.isEmpty && runs.last?.first.fid == you
                    VStack(spacing: FatlineStyle.groupGap) {
                        ForEach(runs) { run in
                            if run.first.fid == you {
                                let joined = joining && run.id == runs.last?.id
                                VStack(spacing: FatlineStyle.castGap) {
                                    LobbyYourRun(run: run, now: now, ends: !joined)
                                    if joined { outgoing(room.outgoing) }
                                }
                            } else {
                                LobbyTheirRun(run: run, now: now)
                            }
                        }
                        if !room.outgoing.isEmpty && !joining {
                            outgoing(room.outgoing)
                        }
                    }
                }
            }
            .padding(.horizontal, FatlineStyle.gutter)
            .padding(.vertical, FatlineStyle.groupGap)
        }
        .scrollPosition($position)
        .defaultScrollAnchor(.bottom)
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom, spacing: 0) { field }
        .foregroundStyle(FatlineStyle.ink)
        .background(FatlineStyle.paper.ignoresSafeArea())
        .networkTitle("Lobby", subtitle: NetworkLobby.hereLine(room.here, you: you), live: !room.here.isEmpty)
        .toolbar {
            if !faces.isEmpty {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { showingHere = true } label: {
                        HStack(spacing: -FatlineStyle.itemGap) {
                            ForEach(faces) { person in
                                LobbyFace(person: person, size: FatlineStyle.toolbarMark)
                                    .overlay { Circle().strokeBorder(FatlineStyle.paper, lineWidth: FatlineStyle.storyRing) }
                            }
                        }
                    }
                    .accessibilityLabel("\(room.here.count) here. Show everyone")
                    .accessibilityIdentifier("network-lobby-here")
                }
            }
        }
        .sheet(isPresented: $showingHere) { NetworkLobbyHereSheet() }
        .task(id: scenePhase == .active) {
            guard scenePhase == .active else { return }
            await model.keepLobbyFresh()
        }
    }

    /// What the room is: a quiet capsule over the lines.
    private var pill: some View {
        HStack(spacing: FatlineStyle.castGap) {
            Image(systemName: "timer")
                .accessibilityHidden(true)
            Text("Messages delete after 6 hours")
        }
        .font(FatlineStyle.meta)
        .foregroundStyle(FatlineStyle.secondary)
        .padding(.horizontal, FatlineStyle.groupGap)
        .padding(.vertical, FatlineStyle.castGap)
        .background(FatlineStyle.quiet, in: .capsule)
    }

    /// Lines said here that the network hasn't answered for, on your side: faded while they go, then
    /// "Sending" under them; one that didn't go has a red mark and a tap to try again.
    private func outgoing(_ lines: [NetworkLobbyOutgoing]) -> some View {
        VStack(alignment: .trailing, spacing: FatlineStyle.castGap) {
            ForEach(lines) { said in
                if case .failed = said.state {
                    Button { model.retryInLobby(said.id) } label: {
                        VStack(alignment: .trailing, spacing: FatlineStyle.castGap) {
                            HStack(spacing: FatlineStyle.itemGap) {
                                Image(systemName: "exclamationmark.circle.fill")
                                    .font(FatlineStyle.bigGlyph)
                                    .foregroundStyle(FatlineStyle.danger)
                                LobbyBubble(text: said.text, yours: true, tail: said.id == lines.last?.id)
                            }
                            Text("Not sent. Tap to try again.")
                                .font(FatlineStyle.meta)
                                .foregroundStyle(FatlineStyle.danger)
                        }
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .contextMenu {
                        Button("Try Again", systemImage: "arrow.clockwise") { model.retryInLobby(said.id) }
                        Button("Delete", systemImage: "trash", role: .destructive) { model.lobby.discard(said.id) }
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("network-lobby-failed")
                } else {
                    LobbyBubble(text: said.text, yours: true, tail: said.id == lines.last?.id)
                        .opacity(0.5)
                        .accessibilityIdentifier("network-lobby-sending")
                }
            }
            if lines.contains(where: { if case .failed = $0.state { false } else { true } }) {
                HStack(spacing: FatlineStyle.castGap) {
                    Image(systemName: "clock")
                    Text("Sending")
                }
                .font(FatlineStyle.meta)
                .foregroundStyle(FatlineStyle.secondary)
            }
        }
        .padding(.leading, FatlineStyle.lobbyBubbleInset)
        .frame(maxWidth: .infinity, alignment: .trailing)
    }

    /// A glass capsule riding the keyboard: the line, then Send in its corner, 8 in all round, so the
    /// two capsules' corners are concentric.
    private var field: some View {
        HStack(spacing: FatlineStyle.itemGap) {
            TextField("Message", text: $draft, prompt: Text("Message").foregroundStyle(FatlineStyle.secondary))
                .font(FatlineStyle.body)
                .focused($focused)
                .submitLabel(.send)
                .onSubmit(send)
                .accessibilityIdentifier("network-lobby-text")
            if count >= NetworkLobby.maxCharacters - 30 {
                Text("\(count)")
                    .font(FatlineStyle.meta)
                    .monospacedDigit()
                    .foregroundStyle(count > NetworkLobby.maxCharacters ? FatlineStyle.danger : FatlineStyle.secondary)
            }
            Button(action: send) {
                Image(systemName: "arrow.up")
                    .font(FatlineStyle.bodyStrong)
                    .foregroundStyle(FatlineStyle.actionInk)
                    .frame(width: FatlineStyle.compactButtonHeight, height: FatlineStyle.compactButtonHeight)
                    .background(FatlineStyle.action, in: .circle)
                    .opacity(canSend ? 1 : 0.4)
            }
            .buttonStyle(.plain)
            .disabled(!canSend)
            .accessibilityLabel("Send")
            .accessibilityIdentifier("network-lobby-send")
        }
        .padding(.leading, FatlineStyle.gutter)
        .padding(.trailing, FatlineStyle.itemGap)
        .frame(minHeight: FatlineStyle.compactButtonHeight + 2 * FatlineStyle.itemGap)
        .glassEffect(.regular, in: .capsule)
        .padding(.horizontal, FatlineStyle.gutter)
        .padding(.bottom, FatlineStyle.itemGap)
    }

    /// The line shows at once and the field is ready for the next, keyboard and all, as a chat's is; the
    /// network gets them in order.
    private func send() {
        guard canSend else { return }
        model.sayInLobby(draft.trimmingCharacters(in: .whitespacesAndNewlines))
        draft = ""
        focused = true
        Platform.haptic(.done)
        withAnimation { position.scrollTo(edge: .bottom) }
    }
}

/// Someone else's run: their name and how old it is (or how long it has left), the bubbles, and their
/// face by the last bubble.
private struct LobbyTheirRun: View {
    let run: NetworkLobbyRun
    let now: Int64

    var body: some View {
        HStack(alignment: .bottom, spacing: FatlineStyle.avatarGap) {
            LobbyFace(person: run.person, size: FatlineStyle.toolbarMark)
                .opacity(NetworkLobby.opacity(run.lines[run.lines.count - 1], now: now))
            VStack(alignment: .leading, spacing: FatlineStyle.castGap) {
                HStack(alignment: .firstTextBaseline, spacing: FatlineStyle.itemGap) {
                    Text(verbatim: run.first.username)
                        .font(FatlineStyle.metaStrong)
                    Text(NetworkLobby.age(run.first, now: now))
                        .font(FatlineStyle.meta)
                        .foregroundStyle(FatlineStyle.secondary)
                }
                .padding(.leading, FatlineStyle.groupGap)
                .opacity(NetworkLobby.opacity(run.first, now: now))
                ForEach(run.lines) { line in
                    LobbyBubble(text: line.text, yours: false, tail: line.id == run.lines.last?.id)
                        .opacity(NetworkLobby.opacity(line, now: now))
                }
            }
            Spacer(minLength: FatlineStyle.lobbyBubbleInset)
        }
        .accessibilityElement(children: .combine)
    }
}

/// Your run, on the right, with no name or face. `ends` is false while lines still going follow it.
private struct LobbyYourRun: View {
    let run: NetworkLobbyRun
    let now: Int64
    var ends = true

    var body: some View {
        VStack(alignment: .trailing, spacing: FatlineStyle.castGap) {
            ForEach(run.lines) { line in
                LobbyBubble(text: line.text, yours: true, tail: ends && line.id == run.lines.last?.id)
                    .opacity(NetworkLobby.opacity(line, now: now))
            }
        }
        .padding(.leading, FatlineStyle.lobbyBubbleInset)
        .frame(maxWidth: .infinity, alignment: .trailing)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("You: " + run.lines.map(\.text).joined(separator: ". "))
    }
}

/// One line as a bubble: quiet for others, ink for yours, the corner by the face (or your edge) nearly
/// square on a run's last.
private struct LobbyBubble: View {
    let text: String
    let yours: Bool
    var tail = false

    var body: some View {
        let round = FatlineStyle.lobbyBubbleRadius
        let corner = tail ? FatlineStyle.lobbyBubbleTail : round
        Text(verbatim: text)
            .font(FatlineStyle.post)
            .lineSpacing(FatlineStyle.bodyLineSpacing)
            .foregroundStyle(yours ? FatlineStyle.actionInk : FatlineStyle.ink)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, FatlineStyle.groupGap)
            .padding(.vertical, FatlineStyle.itemGap)
            .background(yours ? FatlineStyle.action : FatlineStyle.quiet,
                        in: UnevenRoundedRectangle(topLeadingRadius: round, bottomLeadingRadius: yours ? round : corner,
                                                   bottomTrailingRadius: yours ? corner : round, topTrailingRadius: round,
                                                   style: .continuous))
    }
}

/// Here now: everyone with the Lobby open in the last minute, others first and you last, from the faces
/// in the room's title bar.
struct NetworkLobbyHereSheet: View {
    @Environment(NetworkModel.self) private var model
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        let you = model.ownFID
        let people = NetworkLobby.othersFirst(model.lobby.here, you: you)
        NavigationStack {
            ScrollView {
                LazyVStack(spacing: 0) {
                    Text("Had the Lobby open in the last minute")
                        .font(FatlineStyle.meta)
                        .foregroundStyle(FatlineStyle.secondary)
                        .frame(maxWidth: .infinity)
                        .padding(.horizontal, FatlineStyle.gutter)
                        .padding(.bottom, FatlineStyle.itemGap)
                    ForEach(people) { person in
                        if person.id != people.first?.id {
                            FatlineDivider(inset: FatlineStyle.gutter)
                                .padding(.leading, FatlineStyle.activityAvatarSize + FatlineStyle.groupGap)
                        }
                        HStack(spacing: FatlineStyle.groupGap) {
                            LobbyFace(person: person)
                                .accessibilityHidden(true)
                            Text(verbatim: person.username)
                                .font(FatlineStyle.body)
                                .lineLimit(1)
                                .frame(maxWidth: .infinity, alignment: .leading)
                            if person.fid == you {
                                Text("You")
                                    .font(FatlineStyle.meta)
                                    .foregroundStyle(FatlineStyle.secondary)
                            }
                        }
                        .padding(.horizontal, FatlineStyle.gutter)
                        .frame(minHeight: FatlineStyle.listRowHeight)
                        .accessibilityElement(children: .combine)
                    }
                }
            }
            .fatlineTitle("Here now")
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done", systemImage: "checkmark") { dismiss() }
                }
            }
            .background(FatlineStyle.paper.ignoresSafeArea())
        }
        .presentationDetents([.medium, .large])
    }
}
