import SwiftUI

/// A network's welcome, full screen, once on this device (option "full screen" on the
/// [canvas](https://claude.ai/artifact/KSqiMgbm3c3iBXaAT5ZArK), owner, November 24, 2026). Glazier's
/// welcome pattern, in the app's type and colors, without its Not Now: there's nothing to put off.
struct NetworkWelcomeScreen: View {
    let welcome: NetworkWelcome
    let done: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: FatlineStyle.welcomeSection) {
            NetworkMark(name: welcome.name, icon: welcome.icon, size: FatlineStyle.welcomeMark)
            Text("Welcome to \(welcome.name)")
                .font(FatlineStyle.display)
                .tracking(-0.8)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            VStack(alignment: .leading, spacing: FatlineStyle.welcomeLines) {
                line(welcome.ownAccount ? "Private" : "Not on Farcaster", detail: welcome.server, symbol: "lock")
                line("Invite only", detail: welcome.invited, symbol: "person.2")
                line("Text and pictures", detail: "No profiles, DMs, videos or nonsense.", symbol: "photo")
            }
            Spacer(minLength: 0)
            Button(action: done) {
                Text("Continue")
                    .font(FatlineStyle.bodyStrong)
                    .foregroundStyle(FatlineStyle.actionInk)
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.glassProminent)
            .controlSize(.large)
            .accessibilityIdentifier("network-welcome-continue")
        }
        .padding(.horizontal, FatlineStyle.welcomeMargin)
        .padding(.top, FatlineStyle.welcomeTop)
        .padding(.bottom, FatlineStyle.welcomeMargin)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .foregroundStyle(FatlineStyle.ink)
        .background(FatlineStyle.paper.ignoresSafeArea())
        .tint(FatlineStyle.action)
    }

    private func line(_ title: String, detail: String, symbol: String) -> some View {
        HStack(alignment: .top, spacing: FatlineStyle.welcomeTileGap) {
            Image(systemName: symbol)
                .font(FatlineStyle.rowGlyph)
                .foregroundStyle(FatlineStyle.action)
                .frame(width: FatlineStyle.welcomeTile, height: FatlineStyle.welcomeTile)
                .background(FatlineStyle.quiet, in: .rect(cornerRadius: FatlineStyle.welcomeTileRadius, style: .continuous))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 0) {
                Text(title)
                    .font(FatlineStyle.bodyStrong)
                Text(detail)
                    .font(FatlineStyle.body)
                    .foregroundStyle(FatlineStyle.secondary)
            }
            .fixedSize(horizontal: false, vertical: true)
        }
    }
}
