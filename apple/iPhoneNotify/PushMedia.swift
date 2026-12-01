import UIKit
import UniformTypeIdentifiers

/// The two pictures a notification can carry, loaded from the network this iPhone saved: a member's
/// face, and a post's first picture. Each is one request with no cookies and no cache, that follows no
/// redirect, so a network can't send the phone on to another server. Anything but a JPEG, PNG, or GIF
/// of a sensible size is nothing.
enum PushMedia {
    /// A picture saved where iOS can pick it up as an attachment.
    struct File: Sendable {
        let url: URL
        let type: UTType
    }

    /// A face is 192 pixels square. iOS attaches images up to 10 MB.
    private static let maxFaceBytes = 1_000_000
    private static let maxPictureBytes = 10_000_000
    /// iOS gives the extension about half a minute for everything.
    private static let seconds: TimeInterval = 15

    private static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = seconds
        configuration.timeoutIntervalForResource = seconds
        configuration.httpCookieStorage = nil
        configuration.urlCache = nil
        configuration.httpShouldSetCookies = false
        // The network serves AVIF or WebP to whoever takes them, and iOS attaches neither.
        configuration.httpAdditionalHeaders = ["Accept": "image/jpeg,image/png,image/gif"]
        return URLSession(configuration: configuration)
    }()

    private static let types: [String: UTType] = ["image/jpeg": .jpeg, "image/png": .png, "image/gif": .gif]

    /// A face's bytes, or nil.
    static func bytes(_ url: URL?) async -> Data? {
        guard let url, let (data, response) = try? await session.data(from: url, delegate: NoRedirects()),
              type(of: response) != nil, (1...maxFaceBytes).contains(data.count) else { return nil }
        return data
    }

    /// A post's picture as a file named for its type, or nil.
    static func file(_ url: URL?) async -> File? {
        guard let url, let (saved, response) = try? await session.download(from: url, delegate: NoRedirects()) else { return nil }
        let files = FileManager.default
        guard let type = type(of: response), let ending = type.preferredFilenameExtension,
              let size = (try? files.attributesOfItem(atPath: saved.path))?[.size] as? Int, (1...maxPictureBytes).contains(size) else {
            try? files.removeItem(at: saved)
            return nil
        }
        // iOS reads an attachment's type from its name, and moves the file into its own store.
        let named = files.temporaryDirectory.appending(path: "\(UUID().uuidString).\(ending)")
        guard (try? files.moveItem(at: saved, to: named)) != nil else { return nil }
        return File(url: named, type: type)
    }

    private static func type(of response: URLResponse) -> UTType? {
        guard let response = response as? HTTPURLResponse, response.statusCode == 200 else { return nil }
        return response.mimeType.flatMap { types[$0.lowercased()] }
    }

    private final class NoRedirects: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest) async -> URLRequest? {
            nil
        }
    }
}

/// The face of someone without a picture, as the app draws it: their generated picture (`GeneratedPicture`),
/// or feedback's speech bubble on the quiet circle. iOS cuts it to a circle. The colors are the light ones,
/// `FatlineStyle`'s `quiet`, `ink` and `pictureInk`, which the extension doesn't build with.
enum PushFace {
    private static let side: CGFloat = 120
    private static let quiet = UIColor(red: 0xEC / 255, green: 0xEF / 255, blue: 0xE8 / 255, alpha: 1)
    private static let ink = UIColor(red: 0x0A / 255, green: 0x2F / 255, blue: 0x1D / 255, alpha: 1)
    private static let pictureInk = UIColor(red: 0xFD / 255, green: 0xFB / 255, blue: 0xF7 / 255, alpha: 1)
    /// The bubble at `feedbackGlyphShare`.
    private static let bubbleShare: CGFloat = 0.42

    static func standIn(for person: PushPerson) -> Data {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        let box = CGRect(x: 0, y: 0, width: side, height: side)
        return UIGraphicsImageRenderer(bounds: box, format: format).pngData { context in
            if person.isFeedback {
                quiet.setFill()
                context.fill(box)
                let bubble = UIImage(systemName: "text.bubble", withConfiguration: UIImage.SymbolConfiguration(pointSize: side * bubbleShare, weight: .medium))?
                    .withTintColor(ink, renderingMode: .alwaysOriginal)
                guard let bubble else { return }
                bubble.draw(at: CGPoint(x: (side - bubble.size.width) / 2, y: (side - bubble.size.height) / 2))
            } else {
                // The gradient from the top-left corner to the bottom-right one, and the letter on it.
                let picture = GeneratedPicture(handle: person.name)
                let colors = [picture.start, picture.end].map {
                    UIColor(red: $0.red, green: $0.green, blue: $0.blue, alpha: 1).cgColor
                }
                if let gradient = CGGradient(colorsSpace: CGColorSpace(name: CGColorSpace.sRGB), colors: colors as CFArray, locations: nil) {
                    context.cgContext.drawLinearGradient(gradient, start: .zero, end: CGPoint(x: side, y: side), options: [])
                }
                let text = NSAttributedString(string: picture.letter, attributes: [
                    .font: UIFont.systemFont(ofSize: GeneratedPicture.letterSize(side), weight: .semibold), .foregroundColor: pictureInk,
                ])
                let size = text.size()
                text.draw(at: CGPoint(x: (side - size.width) / 2, y: (side - size.height) / 2))
            }
        }
    }
}
