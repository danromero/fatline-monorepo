import SwiftUI

/// What every drawing of a network's mark shares: its letter and its picture.
enum NetworkMarkImage {
    static func letter(_ name: String) -> String {
        String(name.first.map(String.init) ?? "?").uppercased()
    }

    /// One size for every mark, so they share a cached copy: sharp at 76 points on a Retina screen.
    static let iconPixels = 256
    /// The app switcher's larger mark (SwitcherCover): sharp at 120 points at 3x.
    static let switcherPixels = 384

    /// A network's picture link, if it's one the app will load: HTTPS on a public host.
    static func iconURL(_ link: String?) -> URL? {
        link.flatMap(FeedCast.imageURL)
    }

    /// The picture, if a mark on screen has loaded it already: at `pixels`, or else the usual size.
    @MainActor static func cached(_ icon: String?, pixels: Int = iconPixels) -> CGImage? {
        iconURL(icon).flatMap { url in
            CastImages.cached(url, maxPixels: pixels) ?? CastImages.cached(url, maxPixels: iconPixels)
        }
    }
}

/// A network's mark: its picture, or its first letter on a rounded square until the picture loads or
/// when it has none.
struct NetworkMark: View {
    let name: String
    var icon: String? = nil
    var size = FatlineStyle.avatarSize
    var dot = false
    /// False draws the letter quietly, as for a network that isn't the one showing.
    var filled = true
    /// How large a copy of the picture to draw, for a mark larger than 76 points.
    var pixels = NetworkMarkImage.iconPixels
    /// The picture, already loaded by whoever draws the mark, for a mark that must show it at once.
    var ready: CGImage? = nil

    @State private var loaded: CGImage?

    private var picture: CGImage? {
        loaded ?? ready ?? NetworkMarkImage.cached(icon, pixels: pixels)
    }

    var body: some View {
        Group {
            if let picture {
                // In full color in a toolbar button too, where the system would draw it as a template.
                Image(decorative: picture, scale: 1)
                    .renderingMode(.original)
                    .resizable()
                    .interpolation(.high)
                    .scaledToFill()
                    .frame(width: size, height: size)
                    .clipShape(.rect(cornerRadius: size * FatlineStyle.markRadiusRatio, style: .continuous))
            } else {
                Text(verbatim: NetworkMarkImage.letter(name))
                    .font(.custom("Inter-SemiBold", fixedSize: size * FatlineStyle.markLetterRatio)) // The tile doesn't grow with Dynamic Type, so neither does its letter.
                    .foregroundStyle(filled ? FatlineStyle.actionInk : FatlineStyle.ink)
                    .frame(width: size, height: size)
                    .background(filled ? FatlineStyle.action : FatlineStyle.quiet,
                                in: .rect(cornerRadius: size * FatlineStyle.markRadiusRatio, style: .continuous))
            }
        }
        .unreadDot(dot, inset: -3) // layout-ok: the dot sits over the mark's corner
        .accessibilityHidden(true)
        .task(id: icon) {
            loaded = nil
            guard let url = NetworkMarkImage.iconURL(icon) else { return }
            loaded = await CastImages.load(url, maxPixels: pixels)
            // The switcher's menu draws from the cache, so it has the picture next time it opens.
        }
    }
}

extension View {
    /// The unread dot at the top trailing corner, `inset` in from it: ink for news, or `color`, such as
    /// the mention green for someone in the Lobby.
    func unreadDot(_ shown: Bool, inset: CGFloat, color: Color = FatlineStyle.ink) -> some View {
        overlay(alignment: .topTrailing) {
            if shown {
                Circle()
                    .fill(color)
                    .frame(width: FatlineStyle.unreadDot, height: FatlineStyle.unreadDot)
                    .padding(FatlineStyle.unreadRing / 2)
                    .background(FatlineStyle.paper, in: .circle)
                    .padding(inset)
                    .accessibilityHidden(true)
            }
        }
    }
}
