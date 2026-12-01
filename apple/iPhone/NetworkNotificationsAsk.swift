import SwiftUI

/// What a network may send this iPhone, asked full screen before iOS's own alert: once per network on
/// this device, after its welcome, or as Request sent appears for someone waiting on its admin (option
/// A on the [canvas](https://claude.ai/artifact/L25yZBc92jodGVK4hDkUV3), owner, November 27, 2026).
struct NetworkNotificationsAsk: Identifiable, Hashable {
    let host: String
    /// The network's name, or its address while it hasn't let you in: nothing a network says about
    /// itself shows before then.
    let name: String
    let icon: String?
    /// Waiting on the admin, so the first thing to hear is "You’re in."
    let waiting: Bool

    var id: String { host }

    init(membership: NetworkMembership) {
        host = membership.host
        waiting = membership.status != .approved
        name = waiting ? membership.host : membership.title
        icon = waiting ? nil : membership.icon
    }

    init(waitingOn host: String) {
        self.host = host
        name = host
        icon = nil
        waiting = true
    }
}

/// The welcome's layout: the network's mark with a bell on its corner, the three levels as the cards
/// Get started has, twice a day picked, then Turn On Notifications, which brings iOS's alert, and Not
/// Now, which leaves iOS's one alert for Settings › Notifications. Once iOS has answered, as for a
/// second network, there's nothing to turn on: the button is Continue.
struct NetworkNotificationsAskScreen: View {
    let ask: NetworkNotificationsAsk
    let done: () -> Void

    @Environment(NetworkModel.self) private var model
    @State private var level = PushChoices.Level.digest
    @State private var working = false
    @State private var problem: String?

    /// iOS still had its alert to show as this opened, so the buttons stay as they are once it's answered.
    @State private var iOSWillAsk = PushCenter.shared.authorization == .notDetermined

    private var push: PushCenter { .shared }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: FatlineStyle.sectionGap) {
                VStack(alignment: .leading, spacing: FatlineStyle.welcomeSection) {
                    mark
                    VStack(alignment: .leading, spacing: FatlineStyle.itemGap) {
                        Text("Notifications")
                            .font(FatlineStyle.display)
                            .tracking(-0.8)
                            .accessibilityAddTraits(.isHeader)
                        Text("Pick what \(ask.name) sends this iPhone. You can change it in Settings.")
                            .font(FatlineStyle.body)
                            .foregroundStyle(FatlineStyle.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                VStack(alignment: .leading, spacing: FatlineStyle.groupGap) {
                    VStack(spacing: FatlineStyle.itemGap) {
                        ForEach(Self.levels, id: \.self) { choice in
                            FatlineChoiceCard(title: choice.title, detail: Self.detail(choice), on: level == choice) {
                                guard level != choice else { return }
                                Platform.haptic(.pick)
                                level = choice
                            }
                            .accessibilityIdentifier("notifications-ask-\(choice.rawValue)")
                        }
                    }
                    Text(ask.waiting
                         ? "You’ll hear when you’re in. Every choice sends replies and mentions right away. Never likes, or anyone you muted."
                         : "Every choice sends replies and mentions right away. Never likes, or anyone you muted.")
                        .font(FatlineStyle.meta)
                        .foregroundStyle(FatlineStyle.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, FatlineStyle.welcomeMargin)
            .padding(.top, FatlineStyle.welcomeTop)
            .padding(.bottom, FatlineStyle.sectionGap)
        }
        .scrollBounceBehavior(.basedOnSize)
        .safeAreaInset(edge: .bottom, spacing: 0) { buttons }
        .foregroundStyle(FatlineStyle.ink)
        .background(FatlineStyle.paper.ignoresSafeArea())
        .tint(FatlineStyle.action)
        .disabled(working)
        .interactiveDismissDisabled()
        .alert("Couldn’t change notifications", isPresented: Binding(get: { problem != nil }, set: { if !$0 { problem = nil } })) {
            // The network keeps twice a day, the least of the three, and Settings can change it.
            Button("OK", role: .cancel, action: done)
        } message: {
            Text(problem ?? "")
        }
    }

    /// The network's mark, or the dashed tile of one that hasn't let you in, with Activity's badge.
    private var mark: some View {
        Group {
            if ask.waiting {
                NetworkEmptyTile(size: FatlineStyle.welcomeMark)
            } else {
                NetworkMark(name: ask.name, icon: ask.icon, size: FatlineStyle.welcomeMark)
            }
        }
        .overlay(alignment: .bottomTrailing) { CastBadge(symbol: "bell.fill") }
        .accessibilityHidden(true)
    }

    private var buttons: some View {
        VStack(spacing: FatlineStyle.itemGap) {
            Button(action: turnOn) {
                Text(iOSWillAsk ? "Turn On Notifications" : "Continue")
                    .font(FatlineStyle.bodyStrong)
                    .foregroundStyle(FatlineStyle.actionInk)
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.glassProminent)
            .controlSize(.large)
            .accessibilityIdentifier("notifications-ask-continue")
            if iOSWillAsk {
                Button(action: done) {
                    Text("Not Now")
                        .font(FatlineStyle.body)
                        .foregroundStyle(FatlineStyle.secondary)
                        .frame(maxWidth: .infinity, minHeight: FatlineStyle.regularButtonHeight)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("notifications-ask-not-now")
            }
        }
        .padding(.horizontal, FatlineStyle.welcomeMargin)
        .padding(.top, FatlineStyle.groupGap)
        .padding(.bottom, FatlineStyle.welcomeMargin)
        .background(FatlineStyle.paper)
    }

    /// Off isn't offered here: Not Now is the way to hear nothing yet, and Settings has Off.
    private static let levels: [PushChoices.Level] = [.digest, .all, .replies]

    private static func detail(_ level: PushChoices.Level) -> String {
        switch level {
        case .digest: "Two summaries, at 9 a.m. and 9 p.m."
        case .all: "Every new post, grouped by the hour"
        case .replies, .off: "Nothing about new posts"
        }
    }

    /// Keeps the pick with the network first, so the device's first handle goes with it, then lets iOS
    /// ask. A pick the network can't be told is said, and the step still ends.
    private func turnOn() {
        working = true
        Task {
            var choices = model.pushChoices(for: ask.host)
            choices.level = level
            do {
                try await model.setPushChoices(choices, for: ask.host)
            } catch {
                Platform.haptic(.problem)
                problem = error.localizedDescription
                working = false
                return
            }
            // iOS's answer closes the step. Telling the networks, which takes a few seconds, goes on behind.
            await push.answer()
            let host = ask.host
            Task { await PushCenter.shared.ask(for: host) }
            working = false
            done()
        }
    }
}

/// Request sent: what the network may send is asked once on this device, so this request hears
/// "You’re in." Where iOS has answered already, the join just goes again with a handle.
private struct WaitingNotificationsAsk: ViewModifier {
    let host: String
    let active: Bool

    @Environment(NetworkModel.self) private var model
    @State private var asking: NetworkNotificationsAsk?

    /// How long Request sent shows before the step covers it.
    private static let readFirst = Duration.seconds(1)

    func body(content: Content) -> some View {
        content
            .task(id: active) {
                guard active else { return }
                let push = PushCenter.shared
                await push.refreshAuthorization()
                guard push.authorization == .notDetermined, !model.notificationsAsked(host) else { return await push.ask(for: host) }
                // Request sent is read first.
                do { try await Task.sleep(for: Self.readFirst) } catch { return }
                asking = NetworkNotificationsAsk(waitingOn: host)
            }
            .fullScreenCover(item: $asking) { ask in
                NetworkNotificationsAskScreen(ask: ask) {
                    model.askedNotifications(ask.host)
                    asking = nil
                }
            }
    }
}

extension View {
    func asksNotificationsWhileWaiting(on host: String, active: Bool = true) -> some View {
        modifier(WaitingNotificationsAsk(host: host, active: active))
    }
}
