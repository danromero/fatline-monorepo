import Foundation

/// What a network's member with no photo shows: a two-color gradient made from their username, with its
/// first letter on top in `FatlineStyle.pictureInk` (docs/NETWORK.md, Pictures). The same rule as `network/src/protocol/pictures.ts`,
/// and both are checked against `network/test/picture-vectors.json`. The colors are the same in light and dark.
/// Foundation only, so the notification extension draws it too (`PushFace`); `GeneratedPictureView` draws it in the app.
struct GeneratedPicture {
    /// sRGB channels from 0 to 1.
    struct RGB: Equatable {
        let red: Double
        let green: Double
        let blue: Double

        /// As #RRGGBB, each channel rounded to the nearest of 0 to 255.
        var hex: String {
            "#" + [red, green, blue].map { String(format: "%02X", Int(($0 * 255).rounded())) }.joined()
        }
    }

    let hash: UInt32
    /// The gradient's start and end hues, in degrees.
    let hues: (start: Int, end: Int)
    let start: RGB
    let end: RGB
    let letter: String

    /// The letter's size as a share of the circle's diameter, rounded to a whole point (`letterSize`).
    static let letterShare: CGFloat = 0.42

    init(input: String) {
        hash = Self.hash(input)
        hues = Self.hues(hash)
        start = Self.rgb(hue: hues.start, saturation: 0.62, lightness: 0.54)
        end = Self.rgb(hue: hues.end, saturation: 0.58, lightness: 0.36)
        letter = Self.letter(input)
    }

    /// A member's picture, from their username, or their member number without one.
    init(username: String?, fid: UInt64) {
        self.init(input: Self.input(username: username, fid: fid))
    }

    /// A member's picture, from how a network's member shows (`input(handle:)`).
    init(handle: String) {
        self.init(input: Self.input(handle: handle))
    }

    /// What the picture is made from: the username, lowercased, or without one the member number in decimal.
    static func input(username: String?, fid: UInt64) -> String {
        if let username, !username.isEmpty { return username.lowercased() }
        return String(fid)
    }

    /// The input for a network's handle (`NetworkModel.handle(for:)`): a username, or "!" and the member
    /// number for someone without one.
    static func input(handle: String) -> String {
        if handle.hasPrefix("!"), handle.count > 1, handle.dropFirst().allSatisfy(\.isASCII), UInt64(handle.dropFirst()) != nil {
            return String(handle.dropFirst())
        }
        return handle.lowercased()
    }

    /// FNV-1a, 32-bit, over the input's UTF-8 bytes.
    static func hash(_ input: String) -> UInt32 {
        var hash: UInt32 = 2_166_136_261
        for byte in input.utf8 {
            hash ^= UInt32(byte)
            hash = hash &* 16_777_619
        }
        return hash
    }

    /// The start's hue, then the end's, 30 to 89 degrees on from it.
    static func hues(_ hash: UInt32) -> (start: Int, end: Int) {
        let start = Int(hash % 360)
        return (start, (start + 30 + Int((hash >> 9) % 60)) % 360)
    }

    /// An HSL color as sRGB, as CSS converts it, in the same steps as the web's `hslChannels`.
    static func rgb(hue: Int, saturation: Double, lightness: Double) -> RGB {
        let a = saturation * min(lightness, 1 - lightness)
        func channel(_ n: Double) -> Double {
            let k = (n + Double(hue) / 30).truncatingRemainder(dividingBy: 12)
            return lightness - a * max(-1, min(k - 3, 9 - k, 1))
        }
        return RGB(red: channel(0), green: channel(8), blue: channel(4))
    }

    /// The input's first character, uppercased.
    static func letter(_ input: String) -> String {
        input.unicodeScalars.first.map { String($0).uppercased() } ?? ""
    }

    /// The letter's font size for a circle `diameter` across: 0.42 of it, to a whole point (44 → 18, 64 → 27, 96 → 40).
    static func letterSize(_ diameter: CGFloat) -> CGFloat {
        (diameter * letterShare).rounded()
    }
}
