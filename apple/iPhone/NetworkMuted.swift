import SwiftUI

/// Settings › Muted: whom you've muted in this network, each with Unmute, as People lists whom you follow
/// with Hide. A row stays until you leave, with Mute in place of Unmute, so a slip is one tap back. Muted
/// is on the network, so it's the same on all your devices.
struct NetworkMutedView: View {
    @Environment(NetworkModel.self) private var model
    /// Who was muted when the screen opened, by username.
    @State private var listed: [UInt64]?
    @State private var changing: Set<UInt64> = []
    @State private var error: String?

    var body: some View {
        Group {
            if let listed, listed.isEmpty {
                empty
            } else {
                ScrollView {
                    LazyVStack(spacing: 0) {
                        CastDivider()
                        if let error {
                            FeedMessage(text: error, color: FatlineStyle.danger)
                            CastDivider()
                        }
                        ForEach(listed ?? [], id: \.self) { fid in
                            row(fid)
                            CastDivider()
                        }
                        Text("They aren’t told. You won’t see their posts, replies, or likes, or replies to them, on any of your devices. A reply that mentions them still shows.")
                            .font(FatlineStyle.meta)
                            .foregroundStyle(FatlineStyle.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, FatlineStyle.gutter)
                            .padding(.vertical, FatlineStyle.rowPadding)
                    }
                }
                .refreshable { await model.refresh() }
            }
        }
        .foregroundStyle(FatlineStyle.ink)
        .background(FatlineStyle.paper.ignoresSafeArea())
        .networkTitle("Muted")
        .onAppear {
            guard listed == nil else { return }
            listed = model.members.filter(\.muted).sorted { $0.handle < $1.handle }.map(\.fid)
        }
    }

    private func row(_ fid: UInt64) -> some View {
        let member = model.members.first { $0.fid == fid }
        let muted = member?.muted ?? false
        let handle = model.handle(for: fid)
        let action = muted ? "Unmute" : "Mute"
        return HStack(alignment: .firstTextBaseline, spacing: FatlineStyle.itemGap) {
            Text(verbatim: handle)
                .font(FatlineStyle.bodyStrong)
                .foregroundStyle(muted ? FatlineStyle.secondary : FatlineStyle.ink)
                .lineLimit(1)
            if let name = member?.displayName, !name.isEmpty {
                Text(verbatim: name)
                    .font(FatlineStyle.meta)
                    .foregroundStyle(FatlineStyle.secondary)
                    .lineLimit(1)
            }
            Spacer(minLength: FatlineStyle.itemGap)
            Button { toggle(fid, to: !muted) } label: {
                Text(action)
                    .font(FatlineStyle.body)
                    .foregroundStyle(muted ? FatlineStyle.ink : FatlineStyle.secondary)
                    .frame(minWidth: FatlineStyle.postPillWidth, minHeight: FatlineStyle.buttonHitHeight, alignment: .trailing)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .disabled(changing.contains(fid))
            .accessibilityLabel("\(action) \(handle)")
        }
        .padding(.horizontal, FatlineStyle.gutter)
        .frame(minHeight: FatlineStyle.listRowHeight)
    }

    /// Nobody muted: what Mute is for, and where it is.
    private var empty: some View {
        VStack(spacing: 0) {
            Image(systemName: "speaker.slash")
                .font(FatlineStyle.bigGlyph)
                .foregroundStyle(FatlineStyle.secondary)
                .accessibilityHidden(true)
            Text("No one muted")
                .font(FatlineStyle.bodyStrong)
                .padding(.top, FatlineStyle.groupGap)
            Text("To mute someone, tap their picture or name, then Mute.")
                .font(FatlineStyle.meta)
                .foregroundStyle(FatlineStyle.secondary)
                .multilineTextAlignment(.center)
                .padding(.top, FatlineStyle.castGap)
        }
        .padding(.horizontal, FatlineStyle.sectionGap)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .accessibilityElement(children: .combine)
    }

    private func toggle(_ fid: UInt64, to muted: Bool) {
        Platform.haptic(.pick)
        changing.insert(fid)
        error = nil
        Task {
            do { try await model.setMuted(fid, muted) } catch { self.error = error.localizedDescription }
            changing.remove(fid)
        }
    }
}
