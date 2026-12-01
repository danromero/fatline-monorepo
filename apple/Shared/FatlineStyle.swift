import SwiftUI

enum FatlineStyle {
    static let paper = adaptive(light: 0xFDFBF7, dark: 0x121B16)
    static let ink = adaptive(light: 0x0A2F1D, dark: 0xF0F1E9)
    static let secondary = adaptive(light: 0x54635A, dark: 0xAAB8AF)
    static let action = adaptive(light: 0x0A2F1D, dark: 0xC0D8C7)
    static let actionInk = adaptive(light: 0xFDFBF7, dark: 0x0A2F1D)
    /// An @mention in a post: a green of its own, so it stands apart from the text in light mode too, where
    /// `action` is ink (members' feedback, November 30, 2026; option B). 5.1:1 on paper, 10:1 on dark paper.
    static let mention = adaptive(light: 0x1F7A4D, dark: 0x8FD3A8)
    static let quiet = adaptive(light: 0xECEFE8, dark: 0x25342B)
    static let line = adaptive(light: 0xDFE4DC, dark: 0x3A493F)
    static let outline = adaptive(light: 0xC5CEC6, dark: 0x506256)
    static let danger = Color(uiColor: .systemRed)

    /// A hairline just inside every avatar, so a white picture doesn't melt into the paper.
    /// Ink at low alpha, so it darkens a light picture's edge and lightens a dark one's in dark mode:
    /// 18% in light, where 10% left a white picture's edge nearly gone (members' feedback, option B, picked
    /// November 25, 2026), and still 10% in dark.
    static let avatarRing = adaptiveInk(light: 0.18, dark: 0.1)
    /// Feedback's speech bubble, as a share of its circle: the Feedback mockups' 22 pt glyph box in a 40 pt
    /// face draws the bubble about 18 pt wide, which SF Symbols' text.bubble matches at 0.42 of the face.
    static let feedbackGlyphShare: CGFloat = 0.42
    /// A generated picture's letter (`GeneratedPicture`): paper's light color, on its gradient in light and dark alike.
    static let pictureInk = Color(.sRGB, red: 253 / 255, green: 251 / 255, blue: 247 / 255)

    /// The top of the Mac's plus, which is lit from above and ends in `action`.
    static let actionLit = adaptive(light: 0x164631, dark: 0xD6E7DB)

    enum Weight: String {
        case regular = "Regular"
        case semibold = "SemiBold"
    }

    // Type scale: 34, 24, 16, 15, and 13 only. The titles at the top of Home, Activity, and Settings are
    // the system's large titles, in the system font.
    static let bodySize: CGFloat = 16
    /// Posts: a feed's rows, an opened post, and a quoted one, names and times too. 15 since November 29,
    /// 2026, from 16 (the Feed Density canvas's B): Inter at 15 sets as wide as X's 16, with the same
    /// x-height, so a post wraps where it would on X. Everything else stays at `bodySize`.
    static let postSize: CGFloat = 15
    static let post = font(postSize)
    static let postStrong = font(postSize, .semibold)
    static let display = font(34, .semibold, relativeTo: .largeTitle)
    static let screenTitle = font(24, .semibold, relativeTo: .title2)
    static let body = font(bodySize)
    static let bodyStrong = font(bodySize, .semibold)
    static let meta = font(13, relativeTo: .footnote)
    static let metaStrong = font(13, .semibold, relativeTo: .footnote)
    static let bodyLineSpacing: CGFloat = 2
    /// The glyph at the start of a row in Settings, in the avatar's column.
    static let rowGlyph = Font.system(size: 20, weight: .regular)

    /// 44 since November 25, 2026, from 40 (members' feedback).
    static let avatarSize: CGFloat = 44
    /// 8 since November 29, 2026, from 12 (Feed Density B), in every row, so the text column stays one
    /// keyline: 68, where X's is 65.
    static let avatarGap: CGFloat = 8
    static let avatarTopInset: CGFloat = 4 // Puts the avatar's top just above the username's letters.
    static let rowPadding: CGFloat = 12
    /// Above a post's name in a feed or under a post: 8, so the avatar's top sits 12 under the rule above,
    /// as on X (Feed Density B). An opened post keeps `rowPadding`.
    static let postTop: CGFloat = 8
    static let headerHeight: CGFloat = 44
    static let headerGap: CGFloat = 10
    static let compactButtonHeight: CGFloat = 32
    static let regularButtonHeight: CGFloat = 44
    static let buttonHitHeight: CGFloat = 44
    static let outlineButtonHeight: CGFloat = 44
    static let columnMaxWidth: CGFloat = .infinity
    static let screenGutter: CGFloat = 16
    static let screenTop: CGFloat = 12
    static let screenBottom: CGFloat = 12
    /// The network's mark inside the round glass button at the leading edge of a feed's top bar:
    /// 8 in from the system's 44-point button on each side.
    static let toolbarMark: CGFloat = 28
    /// The system's tab bar as measured in Photos on iOS 27: 62 tall, 21 in from the screen's sides and
    /// bottom. Compose matches it at the bottom right, so the two share a height and a bottom edge.
    static let tabBarHeight: CGFloat = 62 // layout-ok: the system's tab bar, which the app doesn't set
    static let tabBarInset: CGFloat = 21 // layout-ok: the system's tab bar inset, which the app doesn't set
    static let composeGlyph = Font.system(size: 20, weight: .medium)
    /// A 20-point glyph's box in a 62 glass control. A capsule keeps it this far in from its end, right
    /// where it sits centered in the 62 circle, as your story's eye sits where Like's heart does.
    static let glassGlyphBox: CGFloat = 24
    static let glassGlyphInset = (tabBarHeight - glassGlyphBox) / 2
    /// The badge on an Activity row's avatar, and how far it hangs past the avatar's corner.
    static let badgeSize: CGFloat = 20
    static let badgeOverhang: CGFloat = 4
    static let badgeGlyph = Font.system(size: 10, weight: .bold)
    /// How small a toast starts as it fades in, and how long a confirmation such as Sent stays up.
    static let toastScale: CGFloat = 0.96
    static let toastSeconds = 2.5
    /// Link cards, pictures in posts, and the quoted post in Activity.
    static let cardRadius: CGFloat = 12
    // Network marks: a rounded square with the network's first letter. 12 at 40 points.
    static let markRadiusRatio: CGFloat = 0.3
    static let actionIconGap: CGFloat = 8
    /// The bar along the bottom of a sheet, such as the composer's.
    static let sheetBarHeight: CGFloat = 52
    /// Inside a sheet only as tall as what's in it, such as "Sign in on the web?": the room on every side.
    /// iOS lays such a sheet out at the screen's width and shows it at 96%, 8 in from the sides and the
    /// bottom, with bottom corners that follow the screen's. This far in, a 44-point capsule's round ends
    /// sit about where the sheet's corners curve (the canvas's option A, as built November 25, 2026).
    static let fittedSheetInset: CGFloat = 32
    /// Pictures in the composer are squares this size, and a link card beside one matches its height.
    static let attachmentSide: CGFloat = 140
    /// The × on an attachment: a circle this size in a 44-point target.
    static let removeButtonSize: CGFloat = 24
    /// Post pills are at least this wide, so Posting… doesn't move them.
    static let postPillWidth: CGFloat = 72
    /// Rows in Settings and lists like Members: a 44-point target with room above and below.
    static let listRowHeight: CGFloat = 56
    /// The picture on Your profile.
    static let profilePictureSize: CGFloat = 64
    /// Two or more pictures in a post: one row this tall, which swipes sideways from the text column
    /// off the screen's edge, as on X.
    static let pictureRowHeight: CGFloat = 256
    /// A picture in that row keeps its shape between these, width over height. Past them it's cropped.
    static let pictureRowTallest: CGFloat = 3 / 4
    static let pictureRowWidest: CGFloat = 1
    /// One picture in a post shows whole at its own shape, as on X: the column's width, or narrower so
    /// it's no taller than this. The web's `--single-picture`.
    static let singlePictureHeight: CGFloat = 512
    /// The tallest that one picture's shape gets, width over height. Past it, it's cropped.
    static let singlePictureTallest: CGFloat = 1 / 2
    /// Activity, as on X: the people's pictures, overlapping a little, and your post's picture at the
    /// trailing edge.
    static let activityAvatarSize: CGFloat = 32
    /// The Lobby's bubbles (the Lobby refinements canvas, C, picked November 30, 2026): 18 round, the
    /// corner by the face 4 on a run's last bubble, and at least 48 kept clear on the far side.
    static let lobbyBubbleRadius: CGFloat = 18
    static let lobbyBubbleTail: CGFloat = 4
    static let lobbyBubbleInset: CGFloat = 48
    static let activityAvatarOverlap: CGFloat = 4
    static let activityPictureSize: CGFloat = 64
    /// The app's icon in Activity's Fatline row, where avatars sit: a network mark's corner at that size
    /// (the Inbox and Ship canvas's App3Activity, November 30, 2026). It was 8, at the pictures' 32.
    static let appIconRadius = avatarSize * markRadiusRatio
    /// 20-point glyphs: an opened post's Reply, Like, and Share, as on X, the reply card's Photo, and a
    /// toast's check.
    static let bigGlyph = Font.system(size: 20, weight: .regular)
    /// The reply card's glass. The Reply pill sits 12 in from its corner, so 28 keeps the two
    /// concentric: 28 − 12 is the pill's 16.
    static let glassCardRadius: CGFloat = 28
    /// A picture in the reply card: a small square, with the attachment's × on its corner.
    static let replyAttachmentSide: CGFloat = 64
    /// A feed stack's line, down the avatar column from one post to the next (docs/FEED-THREADING.md):
    /// its width, and the room it leaves above and below each avatar. Dotted through "Show more".
    static let threadLineWidth: CGFloat = 2
    static let threadLineGap: CGFloat = 4
    /// "Show more" in a stack: a row a finger can hit.
    static let showMoreHeight: CGFloat = 44
    /// A network's welcome, Glazier's welcome pattern (glazierui.com/l/welcome/wide-cover-tint): the
    /// network's mark, each line's symbol tile and its corner, the tile to its text, the screen's sides
    /// and bottom, its top, between the mark, title, lines and button, and between the lines.
    static let welcomeMark: CGFloat = 72
    /// The network's mark alone, which the app switcher shows of a network that leaves its posts out
    /// (SwitcherCover): the launch splash's mark size.
    static let switcherMark: CGFloat = 120
    /// How long it takes to fade once the app is back.
    static let switcherCoverFade = 0.2
    static let welcomeTile: CGFloat = 44
    static let welcomeTileRadius: CGFloat = 12
    static let welcomeTileGap: CGFloat = 16
    static let welcomeMargin: CGFloat = 32
    static let welcomeTop: CGFloat = 64
    static let welcomeSection: CGFloat = 32
    static let welcomeLines: CGFloat = 24
    /// The first run's screens in a navigation stack, which has a bar: the welcome's top, less the bar,
    /// so a title sits where it does on the welcome, which has none.
    static let firstRunTop: CGFloat = welcomeTop - headerHeight
    /// The first run's picture step (the relaunch canvas, 4 Picture): your generated picture, and the
    /// room around it and the feed row under it.
    static let firstRunPicture: CGFloat = 96
    static let firstRunPictureGap: CGFloat = 48
    /// A symbol alone in the welcome's 72-point mark, such as the passkey step's key.
    static let welcomeMarkGlyph = Font.system(size: 32, weight: .regular)
    /// Stories (row A on the Stories canvas): each ring is `profilePictureSize` across, a story you
    /// haven't seen drawn this wide in `action`, with this gap to the face inside; one you've seen is a
    /// hairline in `outline`, and the face stays the same size.
    static let storyRing: CGFloat = 2
    static let storyRingGap: CGFloat = 2
    static let storyFace = profilePictureSize - 2 * (storyRing + storyRingGap)
    /// A text story's one green, the canvas's, with paper text, whatever the app's appearance. A
    /// caption sits on the darker green over a picture.
    static let storyPaper = Color(uiColor: rgb(0x17462F))
    static let storyText = Color(uiColor: rgb(0xFDFBF7))
    static let storyCaption = Color(uiColor: rgb(0x0A2F1D)).opacity(0.72)
    /// A story you liked, and a liker in Seen by: pink, so it stands out on the viewer's dark glass, where
    /// the app's green disappears (members' feedback, November 25, 2026).
    static let storyLiked = Color(uiColor: .systemPink)
    /// A viewer's progress bars, one per story: their height and the gap between them.
    static let storyBar: CGFloat = 2
    /// The fade behind a story's header and tools over a picture, from the sheet's edge (the canvas's
    /// refined A: 16 to the bar, its 44, and room for its shadow).
    static let storyFade: CGFloat = 124 // layout-ok: the canvas's fade, measured from the sheet's edge, not a gap
    /// Post | Story in the composer's bar: two segments this wide in a 44-point glass capsule.
    static let modeSegmentWidth: CGFloat = 80
    /// A picture in the story composer's strip (Composer v2, A3): 3:4, with a small corner and, on the
    /// one showing, a ring this wide outside it.
    static let storyThumbWidth: CGFloat = 36
    static let storyThumbHeight: CGFloat = 48
    static let storyThumbRadius: CGFloat = 8
    static let storyThumbRing: CGFloat = 2

    // Grid: content runs from the gutter to the mirrored right gutter. Text in lists starts at textColumn.
    static let gutter: CGFloat = 16
    static let textColumn = gutter + avatarSize + avatarGap
    /// A toast, and the composer's first-post tip, which shares its look: the corner, the room inside,
    /// and the glyph, whose gap puts the text on the text column when the card sits on the gutter.
    static let toastRadius: CGFloat = 14
    static let toastPadding: CGFloat = 12
    static let toastGlyph: CGFloat = 20
    static let toastGlyphGap = textColumn - gutter - toastPadding - toastGlyph

    // Inside a post: name to text, and text to whatever is under it.
    static let castGap: CGFloat = 4
    // Reply and like. Each has a slot of its own width, so the heart stays put with a count or without.
    static let actionSlotWidth: CGFloat = 64
    static let actionSlotHeight: CGFloat = 20
    /// Below reply and like, so the icons end 11 above the divider like text does.
    static let actionsBottom: CGFloat = 8
    // Gaps in rows of controls and between a field and the controls under it.
    static let itemGap: CGFloat = 8
    static let groupGap: CGFloat = 12
    /// Above a label that starts another group on the same screen, such as Your networks.
    static let sectionGap: CGFloat = 24
    /// Bars at the bottom of a window, above and below their controls.
    static let barPadding: CGFloat = 12
    static let fieldInset: CGFloat = 14
    static let fieldRadius: CGFloat = 18
    static let markLetterRatio: CGFloat = 0.55
    /// The unread dot on a mark or the Activity button, with a paper ring so it reads on anything.
    static let unreadDot: CGFloat = 7
    static let unreadRing: CGFloat = 2
    /// A quoted post in a network, option A on the canvas's Quote posts page: the author's picture on
    /// the name's line, the text cut at six lines, and its first picture to the card's edges at 16:9.
    static let quoteAvatarSize: CGFloat = 20
    static let quoteLines = 6
    static let quotePictureRatio: CGFloat = 16 / 9
    /// The bar in a hidden name's place, in a screenshot of a network that leaves names out
    /// (ScreenshotHiding), centered on the name's line.
    static let hiddenNameHeight: CGFloat = 16
    /// The eye in a hidden picture's place, as a share of the picture's circle.
    static let hiddenPictureGlyphShare: CGFloat = 0.5

    // A symbol next to text takes that text's font. These are the exceptions: the glyphs that stand
    // alone as a control, and body-size marks in a fixed frame, which can't grow with Dynamic Type.
    static let markGlyph = Font.system(size: bodySize, weight: .semibold)

    private static func font(_ size: CGFloat, _ weight: Weight = .regular, relativeTo textStyle: Font.TextStyle = .body) -> Font {
        .custom("Inter-\(weight.rawValue)", size: size, relativeTo: textStyle)
    }

    /// A generated picture's letter, at the size its circle gives it (`GeneratedPicture.letterSize`). Fixed,
    /// since the circle doesn't grow with Dynamic Type.
    static func pictureLetter(size: CGFloat) -> Font {
        .custom("Inter-\(Weight.semibold.rawValue)", fixedSize: size)
    }

    private static func adaptive(light: UInt32, dark: UInt32) -> Color {
        Color(uiColor: UIColor { rgb($0.userInterfaceStyle == .dark ? dark : light) })
    }

    /// `ink` at one alpha in light and another in dark.
    private static func adaptiveInk(light: CGFloat, dark: CGFloat) -> Color {
        Color(uiColor: UIColor {
            $0.userInterfaceStyle == .dark ? rgb(0xF0F1E9).withAlphaComponent(dark) : rgb(0x0A2F1D).withAlphaComponent(light)
        })
    }

    private static func rgb(_ value: UInt32) -> UIColor {
        UIColor(red: CGFloat((value >> 16) & 255) / 255,
                green: CGFloat((value >> 8) & 255) / 255,
                blue: CGFloat(value & 255) / 255, alpha: 1)
    }
}

/// A one-pixel rule. A 0.5-point line alternates between one and two pixels on 3x screens.
struct FatlineDivider: View {
    @Environment(\.displayScale) private var displayScale
    var inset: CGFloat = 0

    var body: some View {
        Rectangle()
            .fill(FatlineStyle.line)
            .frame(height: 1 / displayScale)
            .padding(.horizontal, inset)
    }
}

extension View {
    func fatlineTitle(_ text: String) -> some View {
        // Small and centered in the system font, as in Messages, in the app's green. The system's title
        // can't take a color without changing the bar's appearance, so the bar's middle holds our own,
        // and `navigationTitle` stays for the back button and VoiceOver.
        navigationTitle(text)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    Text(verbatim: text)
                        .font(.headline)
                        .foregroundStyle(FatlineStyle.ink)
                        .lineLimit(1)
                        .accessibilityAddTraits(.isHeader)
                }
            }
    }
}

extension View {
    /// For a step whose title is in the content, so the bar only holds the back button.
    func fatlineStepBar() -> some View {
        navigationBarTitleDisplayMode(.inline)
            .toolbarBackgroundVisibility(.hidden, for: .navigationBar)
    }

    /// Keeps a step's main button in the same place from screen to screen.
    func fatlineBottomAction<Action: View>(
        gutter: CGFloat = FatlineStyle.screenGutter, bottom: CGFloat = FatlineStyle.screenBottom, @ViewBuilder _ action: () -> Action
    ) -> some View {
        safeAreaInset(edge: .bottom, spacing: 0) {
            action()
                .padding(.horizontal, gutter)
                .padding(.top, 12)
                .padding(.bottom, bottom)
                .frame(maxWidth: FatlineStyle.columnMaxWidth)
                .frame(maxWidth: .infinity)
                .background(FatlineStyle.paper)
        }
    }
}

extension Text {
    func fatlineScreenTitle() -> some View {
        font(FatlineStyle.screenTitle)
            .tracking(-0.4)
            .accessibilityAddTraits(.isHeader)
    }
}

/// The short title and single instruction at the top of every step after the splash.
struct FatlineStepHeader: View {
    let title: String
    let instruction: String

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).fatlineScreenTitle()
            Text(instruction)
                .font(FatlineStyle.body)
                .foregroundStyle(FatlineStyle.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

/// A secondary action beside a field. It has an outline because the field and a turned-off primary
/// button are already filled with `quiet`.
struct FatlineOutlineButton: ButtonStyle {
    @ScaledMetric(relativeTo: .footnote) private var height = FatlineStyle.outlineButtonHeight

    var fills = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(FatlineStyle.metaStrong)
            .foregroundStyle(FatlineStyle.ink)
            .lineLimit(1)
            .padding(.horizontal, fills ? 8 : 14)
            .frame(maxWidth: fills ? .infinity : nil, minHeight: height)
            .overlay { Capsule().strokeBorder(FatlineStyle.outline, lineWidth: 1) }
            .contentShape(.capsule)
            .opacity(configuration.isPressed ? 0.78 : 1)
    }
}

struct FatlinePrimaryButton: ButtonStyle {
    @Environment(\.isEnabled) private var enabled
    @ScaledMetric(relativeTo: .subheadline) private var compactHeight = FatlineStyle.compactButtonHeight
    @ScaledMetric(relativeTo: .subheadline) private var regularHeight = FatlineStyle.regularButtonHeight

    let compact: Bool
    let minWidth: CGFloat
    let isWorking: Bool

    init(compact: Bool = false, minWidth: CGFloat = 80, isWorking: Bool = false) {
        self.compact = compact
        self.minWidth = minWidth
        self.isWorking = isWorking
    }

    func makeBody(configuration: Configuration) -> some View {
        let filled = enabled || isWorking
        return configuration.label
            .font(FatlineStyle.bodyStrong)
            .foregroundStyle(filled ? FatlineStyle.actionInk : FatlineStyle.secondary)
            .padding(.horizontal, compact ? 16 : 23)
            .frame(minWidth: minWidth, minHeight: compact ? compactHeight : regularHeight)
            .background(filled ? FatlineStyle.action : FatlineStyle.quiet, in: .capsule)
            .opacity(configuration.isPressed ? 0.78 : 1)
            .frame(minHeight: FatlineStyle.buttonHitHeight)
            .contentShape(.rect)
    }
}
