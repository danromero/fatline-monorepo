import SwiftUI

/// What a screenshot of a network that leaves its posts out shows in their place: the network's mark,
/// "No screenshots", and a line. It sits behind the network's screens, which cover it on screen, so only
/// a screenshot, a recording, or the app switcher shows it. A on the "Fatline screenshot protection"
/// canvas.
struct ScreenshotCard: View {
    let membership: NetworkMembership

    var body: some View {
        VStack(spacing: 0) {
            NetworkMark(name: membership.title, icon: membership.icon, size: FatlineStyle.welcomeMark)
            Text("No screenshots")
                .fatlineScreenTitle()
                .padding(.top, FatlineStyle.sectionGap)
            Text("What’s posted in \(membership.title) stays in \(membership.title).")
                .font(FatlineStyle.body)
                .foregroundStyle(FatlineStyle.secondary)
                .multilineTextAlignment(.center)
                .padding(.top, FatlineStyle.castGap)
        }
        .foregroundStyle(FatlineStyle.ink)
        .padding(.horizontal, FatlineStyle.welcomeMargin)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(FatlineStyle.paper.ignoresSafeArea())
        .accessibilityHidden(true)
    }
}
