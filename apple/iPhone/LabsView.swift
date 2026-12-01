import SwiftUI

/// Labs, from a network's Settings: features still being built, each with its own switch, all off to
/// start. Stories was the first, until it was for everyone (November 29, 2026); the Lobby is next (the
/// owner, November 30: "lobby is a labs feature for now"). A switch is for this iPhone, on every network
/// that has the feature; off, the feature isn't there at all.
struct LabsView: View {
    @Environment(NetworkModel.self) private var model

    var body: some View {
        @Bindable var model = model
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                CastDivider()
                LabsRow(symbol: "bubble.left.and.bubble.right", title: "Lobby", detail: "A chat that forgets after 6 hours", isOn: $model.labsLobby)
                    .accessibilityIdentifier("labs-lobby")
                CastDivider()
                Text("Early features. They may change or go away.")
                    .font(FatlineStyle.meta)
                    .foregroundStyle(FatlineStyle.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.leading, FatlineStyle.textColumn)
                    .padding(.trailing, FatlineStyle.gutter)
                    .padding(.top, FatlineStyle.itemGap)
            }
        }
        .scrollBounceBehavior(.basedOnSize)
        .foregroundStyle(FatlineStyle.ink)
        .background(FatlineStyle.paper.ignoresSafeArea())
        .networkTitle("Labs")
    }
}

/// One feature: its glyph where avatars sit, its name and a line on the text column, and the system's
/// switch on the trailing gutter.
private struct LabsRow: View {
    let symbol: String
    let title: String
    let detail: String
    @Binding var isOn: Bool

    var body: some View {
        HStack(spacing: FatlineStyle.avatarGap) {
            Image(systemName: symbol)
                .font(FatlineStyle.rowGlyph)
                .frame(width: FatlineStyle.avatarSize, height: FatlineStyle.avatarSize)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 0) {
                Text(title)
                    .font(FatlineStyle.body)
                Text(detail)
                    .font(FatlineStyle.meta)
                    .foregroundStyle(FatlineStyle.secondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Toggle(title, isOn: $isOn)
                .labelsHidden()
                .tint(FatlineStyle.action)
        }
        .padding(.horizontal, FatlineStyle.gutter)
        .padding(.vertical, FatlineStyle.rowPadding)
        .accessibilityElement(children: .combine)
    }
}
