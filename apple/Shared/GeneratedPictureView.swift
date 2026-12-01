import SwiftUI

/// A generated picture, drawn: the gradient from top left to bottom right, clipped to its circle by
/// whoever holds it, with the letter centered on top. It fills the frame it's given.
struct GeneratedPictureView: View {
    let picture: GeneratedPicture
    let size: CGFloat

    var body: some View {
        LinearGradient(colors: [Self.color(picture.start), Self.color(picture.end)],
                       startPoint: .topLeading, endPoint: .bottomTrailing)
            .overlay {
                Text(verbatim: picture.letter)
                    .font(FatlineStyle.pictureLetter(size: GeneratedPicture.letterSize(size)))
                    .foregroundStyle(FatlineStyle.pictureInk)
            }
    }

    private static func color(_ rgb: GeneratedPicture.RGB) -> Color {
        Color(.sRGB, red: rgb.red, green: rgb.green, blue: rgb.blue)
    }
}
