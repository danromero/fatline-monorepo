import ImageIO
import SwiftUI

extension FeedCast {
    private final class LinkedTextEntry: NSObject {
        let value: AttributedString
        init(_ value: AttributedString) { self.value = value }
    }

    private static let linkDetector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue)
    private static let mentionDetector = try? NSRegularExpression(
        pattern: "(?<![\\w@])@([a-z0-9][a-z0-9-]*(?:\\.eth)?)",
        options: [.caseInsensitive]
    )
    nonisolated(unsafe) private static let linkedTextCache: NSCache<NSString, LinkedTextEntry> = {
        let cache = NSCache<NSString, LinkedTextEntry>()
        cache.countLimit = 512
        return cache
    }()

    /// Cast text with its web links made active. The server leaves a link out of `links` when the
    /// text already has it, so this is the only way to open those. Each link opens the address its
    /// own text spells out, and nothing else in the text changes.
    static func linkedText(_ text: String) -> AttributedString {
        guard !text.isEmpty else { return AttributedString() }
        let cacheKey = "p\0\(text)" as NSString
        if let cached = linkedTextCache.object(forKey: cacheKey) { return cached.value }
        var linked = AttributedString(text)
        let matches = linkDetector?.matches(in: text, range: NSRange(text.startIndex..., in: text)) ?? []
        // Each link is a nested piece of text, so a cast of nothing but links can't be allowed to make thousands.
        for match in matches.prefix(20) {
            guard var url = match.url, let scheme = url.scheme?.lowercased(),
                  scheme == "https" || scheme == "http", let host = url.host()?.lowercased(),
                  // A host in another alphabet can look just like a familiar one, so it stays plain text.
                  host.allSatisfy(\.isASCII), !host.split(separator: ".").contains(where: { $0.hasPrefix("xn--") }),
                  let range = Range(match.range, in: linked) else { continue }
            // The detector assumes http for a bare address. Only an address written with http keeps it.
            if scheme == "http", let written = Range(match.range, in: text), !text[written].lowercased().hasPrefix("http:"),
               let secure = URL(string: "https" + url.absoluteString.dropFirst(4)) {
                url = secure
            }
            linked[range].link = url
            linked[range][AttributeScopes.SwiftUIAttributes.UnderlineStyleAttribute.self] = .single
        }
        linkedTextCache.setObject(LinkedTextEntry(linked), forKey: cacheKey)
        return linked
    }

    /// The scheme of a link to a member a post mentions, which a network screen opens as their card.
    static let memberScheme = "fatline-member"

    /// `linkedText`, with each @username in `mentions` linked to that member's card.
    static func linkedText(_ text: String, mentions: [String: UInt64]?) -> AttributedString {
        guard let mentions, !mentions.isEmpty, text.contains("@") else { return linkedText(text) }
        let sortedMentions = mentions.sorted { $0.key < $1.key }
            .map { "\($0.key)=\($0.value)" }
            .joined(separator: ",")
        let cacheKey = "m\0\(sortedMentions)\0\(text)" as NSString
        if let cached = linkedTextCache.object(forKey: cacheKey) { return cached.value }
        var linked = linkedText(text)
        for match in mentionDetector?.matches(in: text, range: NSRange(text.startIndex..., in: text)).prefix(20) ?? [] {
            guard let nameRange = Range(match.range(at: 1), in: text), let fid = mentions[String(text[nameRange]).lowercased()],
                  let range = Range(match.range, in: linked), linked[range].link == nil,
                  let url = URL(string: "\(memberScheme):\(fid)") else { continue }
            linked[range].link = url
            linked[range].foregroundColor = FatlineStyle.mention
        }
        linkedTextCache.setObject(LinkedTextEntry(linked), forKey: cacheKey)
        return linked
    }

    /// The member a `memberScheme` link names.
    static func member(in url: URL) -> UInt64? {
        guard url.scheme == memberScheme else { return nil }
        return UInt64(url.absoluteString.dropFirst(memberScheme.count + 1))
    }
}

/// Downloads and shrinks avatars and cast pictures. Shrunk images stay in memory so a row scrolled back
/// into view draws at its final size, and the downloads themselves are cached on disk between launches.
/// A cast's author picks these addresses, so a download and the image inside it both have a size limit.
@MainActor
enum CastImages {
    private final class Entry {
        let image: CGImage
        init(_ image: CGImage) { self.image = image }
    }

    /// A redirect gets the same check as the address in the cast, or a host could use one to get around it.
    nonisolated static func allowedRedirect(_ response: HTTPURLResponse, _ request: URLRequest) -> URLRequest? {
        request.url.flatMap { FeedCast.imageURL($0.absoluteString) } == nil ? nil : request
    }

    final class Redirects: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest) async -> URLRequest? {
            CastImages.allowedRedirect(response, request)
        }
    }

    /// How large a cast's picture is kept for the feed, and for the iPhone's picture viewer, which
    /// zooms in. The viewer shows the feed's copy until its own loads.
    static let feedPicturePixels = 1400
    static let viewerPicturePixels = 3072
    /// Your post's picture on an Activity row, 64 points square: enough for its short side at 3x.
    static let activityPicturePixels = 384

    /// The sizes a picture in a swiping row is kept at, besides the feed's, so the viewer can find it.
    static let rowPictureSizes = [768, 1024, 1280]

    /// Enough pixels on its long side for a picture of width over height `ratio` to fill its box in a
    /// swiping row at 3x, cropped as the row crops it, rounded up to one of `rowPictureSizes`. A 4:3
    /// photo takes 1,024 instead of the feed's 1,400, about half the memory, so a post's ten pictures
    /// fit the cache beside the rest of the feed. Without a shape, the feed's size.
    static func rowPicturePixels(ratio: CGFloat?) -> Int {
        guard let ratio, ratio > 0 else { return feedPicturePixels }
        let height = FatlineStyle.pictureRowHeight * 3
        let box = min(max(ratio, FatlineStyle.pictureRowTallest), FatlineStyle.pictureRowWidest)
        // Filling a box `height * box` wide and `height` tall, the picture's height at that scale.
        let scaled = max(height * box / ratio, height)
        let longest = (max(ratio, 1) * scaled).rounded()
        return rowPictureSizes.first { CGFloat($0) >= longest } ?? feedPicturePixels
    }

    /// The copy a swiping row kept, at whichever of its sizes.
    static func cachedInRow(_ url: URL) -> CGImage? {
        for size in rowPictureSizes {
            if let image = cached(url, maxPixels: size) { return image }
        }
        return nil
    }

    nonisolated private static let maxDownloadBytes = 25_000_000
    nonisolated private static let maxSourcePixels = 100_000_000
    /// The formats people post. The system can read dozens more, like camera RAW, and each one is more
    /// decoding code that a stranger's file could reach.
    nonisolated private static let formats: Set<String> = [
        "public.jpeg", "public.png", "com.compuserve.gif", "org.webmproject.webp", "public.heic", "public.avif"
    ]
    private static let memory: NSCache<NSString, Entry> = {
        let cache = NSCache<NSString, Entry>()
        cache.totalCostLimit = Platform.imageMemoryLimit
        return cache
    }()
    private static var loading: [String: Task<Loaded, Never>] = [:]
    private static var downloads: [URL: Task<Fetched, Never>] = [:]
    private static let movedKey = "pictureCacheMoved"
    private static let session: URLSession = {
        // Builds up to 15 kept pictures in the default folder, which `URLCache.shared` also uses.
        // Clear them out of there once.
        if !UserDefaults.standard.bool(forKey: movedKey) {
            URLCache.shared.removeAllCachedResponses()
            UserDefaults.standard.set(true, forKey: movedKey)
        }
        let configuration = URLSessionConfiguration.default
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.timeoutIntervalForRequest = 20
        configuration.timeoutIntervalForResource = 60
        configuration.urlCache = URLCache(memoryCapacity: 0, diskCapacity: Platform.imageDiskLimit, directory: Platform.pictureCacheFolder)
        return URLSession(configuration: configuration, delegate: Redirects(), delegateQueue: nil)
    }()
    /// Bumped after each feed read, so a picture that failed tries again then. See `retryRound`.
    @Observable final class Retries { var round = 0 }
    private static let retries = Retries()
    /// Debug's fresh downloads, which keep nothing, so a check never changes what the feed has cached.
    private static let probeSession: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 20
        configuration.timeoutIntervalForResource = 60
        return URLSession(configuration: configuration, delegate: Redirects(), delegateQueue: nil)
    }()

    // This launch's pictures, by scope (a network's host, or Farcaster), for Debug.
    private(set) static var loadedCount: [String: Int] = [:]
    private(set) static var failedCount: [String: Int] = [:]
    private static var startedAt: [String: (scope: String, at: Date)] = [:]

    /// A download, and the image in it or why there isn't one.
    private struct Loaded: Sendable {
        let image: CGImage?
        /// In a few words, such as "HTTP 403" or "didn't decode (image/avif)".
        let problem: String?
    }

    /// What came back for a picture's address.
    struct Fetched: Sendable {
        var data: Data?
        var status: Int?
        var type: String?
        /// Why there's no data, in a few words.
        var problem: String?
        var response: HTTPURLResponse? = nil
    }

    /// One picture as Debug tried it: fetched fresh or from the cache alone, then decoded as the feed would.
    struct Probe: Sendable {
        let fetched: Fetched
        let decoded: Bool
    }

    /// Strips a network link's expiring signature (`/media/…?e=&s=`, nothing else in the query) so memory
    /// and disk caches reuse the image's own path. Any other link keeps its query: on other hosts, as on
    /// `pbs.twimg.com/media/…?name=small`, it can pick a different picture.
    nonisolated static func canonicalURL(_ url: URL) -> URL {
        guard url.path().hasPrefix("/media/"), url.query != nil,
              var components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              let items = components.queryItems,
              Set(items.map(\.name)) == ["e", "s"], items.count == 2 else { return url }
        components.query = nil
        components.fragment = nil
        return components.url ?? url
    }

    /// Stable string identity for a picture URL across `/media/` signature rotations.
    nonisolated static func identity(_ url: URL) -> String {
        canonicalURL(url).absoluteString
    }

    /// A network's picture links change on rotation, so its pictures are kept by canonical URL and size.
    private static func key(_ url: URL, _ maxPixels: Int) -> String {
        "\(maxPixels) \(identity(url))"
    }

    /// Where a picture belongs, for the Launch Log and Debug's counts: the network serving it, or Farcaster.
    nonisolated static func scope(of url: URL) -> String {
        guard url.path().hasPrefix("/media/"), let host = url.host() else { return LaunchLog.farcaster }
        return host + (url.port.map { ":\($0)" } ?? "")
    }

    /// Downloads in `scope` still going after `seconds`.
    static func waiting(_ scope: String, longerThan seconds: TimeInterval) -> Int {
        startedAt.values.filter { $0.scope == scope && Date.now.timeIntervalSince($0.at) > seconds }.count
    }

    /// What the downloads cached on disk take up.
    static var cacheBytes: Int { session.configuration.urlCache?.currentDiskUsage ?? 0 }

    static func cached(_ url: URL, maxPixels: Int) -> CGImage? {
        memory.object(forKey: key(url, maxPixels) as NSString)?.image
    }

    /// Goes up after each feed read. A picture that failed puts this in its `.task(id:)`, so it tries
    /// again on the next read instead of staying "Image unavailable" until its row is rebuilt.
    static var retryRound: Int { retries.round }

    /// A feed was read: pictures that failed may try again.
    static func feedRead() { retries.round += 1 }

    private static func startDownload(_ url: URL) -> Task<Fetched, Never> {
        let canonical = canonicalURL(url)
        if let running = downloads[canonical] { return running }
        let session = session
        let task = Task.detached(priority: .utility) {
            await fetch(url, session: session)
        }
        downloads[canonical] = task
        Task { @MainActor in
            _ = await task.value
            if downloads[canonical] == task { downloads[canonical] = nil }
        }
        return task
    }

    static func load(_ url: URL, maxPixels: Int) async -> CGImage? {
        if let found = cached(url, maxPixels: maxPixels) { return found }
        let key = key(url, maxPixels)
        if let running = loading[key] { return await running.value.image }
        let session = session
        let canonical = canonicalURL(url)
        let download = startDownload(url)
        let scope = scope(of: url)
        let task = Task.detached(priority: .utility) { () -> Loaded in
            let fetched = await download.value
            let loaded: Loaded
            if let data = fetched.data {
                let image = await decodeAside(data, maxPixels: maxPixels)
                if image != nil, let response = fetched.response {
                    session.configuration.urlCache?.storeCachedResponse(
                        CachedURLResponse(response: response, data: data, storagePolicy: .allowed),
                        for: URLRequest(url: canonical)
                    )
                }
                loaded = Loaded(image: image, problem: image == nil ? undecodable(data, fetched.type) : nil)
            } else {
                loaded = Loaded(image: nil, problem: fetched.problem ?? "failed")
            }
            // A network marks its pictures immutable for a day, so a broken download kept on disk would
            // fail the same way at every try, and after a relaunch too. Drop it so a retry downloads again.
            if loaded.image == nil {
                session.configuration.urlCache?.removeCachedResponse(for: request(for: url))
                session.configuration.urlCache?.removeCachedResponse(for: URLRequest(url: url))
                session.configuration.urlCache?.removeCachedResponse(for: URLRequest(url: canonical))
            }
            return loaded
        }
        loading[key] = task
        startedAt[key] = (scope, .now)
        let loaded = await task.value
        loading[key] = nil
        startedAt[key] = nil
        if let image = loaded.image {
            memory.setObject(Entry(image), forKey: key as NSString, cost: image.bytesPerRow * image.height)
            loadedCount[scope, default: 0] += 1
        } else {
            failedCount[scope, default: 0] += 1
            LaunchLog.record(.failed, "Picture failed", loaded.problem ?? "failed", scope: scope)
        }
        return loaded.image
    }

    /// For Debug: one picture fetched without the cache (`fresh`), or from the cache alone, then decoded.
    /// Neither changes what's cached.
    static func probe(_ url: URL, fresh: Bool) async -> Probe {
        let chosen = fresh ? probeSession : session
        let policy: URLRequest.CachePolicy = fresh ? .reloadIgnoringLocalCacheData : .returnCacheDataDontLoad
        let pixels = feedPicturePixels
        return await Task.detached(priority: .utility) { () -> Probe in
            let fetched = await fetch(url, session: chosen, cachePolicy: policy)
            let decoded = if let data = fetched.data { await decodeAside(data, maxPixels: pixels) != nil } else { false }
            return Probe(fetched: fetched, decoded: decoded)
        }.value
    }

    /// Why data that arrived isn't a picture, in a few words. Empty files get their own words, since a
    /// broken cache can hand back nothing with a good status.
    nonisolated static func undecodable(_ data: Data, _ type: String?) -> String {
        "\(data.isEmpty ? "empty" : "didn't decode") (\(type ?? "no type"))"
    }

    /// Reads in chunks, so a huge file is dropped at the limit instead of filling memory first.
    nonisolated static func fetch(_ url: URL, session: URLSession, cachePolicy: URLRequest.CachePolicy = .useProtocolCachePolicy) async -> Fetched {
        let canonical = canonicalURL(url)
        if cachePolicy != .reloadIgnoringLocalCacheData,
           let cached = session.configuration.urlCache?.cachedResponse(for: URLRequest(url: canonical)) {
            let http = cached.response as? HTTPURLResponse
            return Fetched(data: cached.data, status: http?.statusCode ?? 200, type: http?.value(forHTTPHeaderField: "content-type"))
        }
        let request = request(for: url, cachePolicy: cachePolicy)
        do {
            let (data, http) = try await BoundedURLData.load(
                request,
                in: session,
                maxBytes: maxDownloadBytes,
                overflow: .fail,
                redirect: allowedRedirect,
                acceptStatus: { $0 == 200 },
                cacheResponse: canonical == url
            )
            var result = Fetched(
                status: http.statusCode,
                type: http.value(forHTTPHeaderField: "content-type"),
                response: http.statusCode == 200 ? http : nil
            )
            guard http.statusCode == 200 else {
                result.problem = "HTTP \(http.statusCode)"
                return result
            }
            result.data = data
            return result
        } catch let failure as BoundedURLData.Failure {
            let http = failure.response
            var result = Fetched(status: http?.statusCode, type: http?.value(forHTTPHeaderField: "content-type"))
            if (failure.error as? URLError)?.code == .dataLengthExceedsMaximum {
                result.problem = "too large"
            } else {
                result.problem = describe(failure.error)
            }
            return result
        } catch {
            return Fetched(problem: describe(error))
        }
    }

    nonisolated private static func request(for url: URL, cachePolicy: URLRequest.CachePolicy = .useProtocolCachePolicy) -> URLRequest {
        var request = URLRequest(url: url, cachePolicy: cachePolicy)
        // A network serves smaller AVIF or WebP files to devices that ask for them.
        if url.path().hasPrefix("/media/") { request.setValue("image/avif,image/webp,image/*;q=0.8", forHTTPHeaderField: "accept") }
        return request
    }

    nonisolated private static func describe(_ error: Error) -> String {
        guard let error = error as? URLError else { return "failed" }
        switch error.code {
        case .timedOut: return "timed out"
        case .notConnectedToInternet: return "offline"
        case .networkConnectionLost: return "connection lost"
        case .cancelled: return "cancelled"
        case .resourceUnavailable, .cannotLoadFromNetwork: return "not cached"
        default: return "network error \(error.code.rawValue)"
        }
    }

    /// Whether a picture's stated size is small enough to decode: both sides set, and the pixel count
    /// within the limit. Sizes can claim nearly 2³² a side, so a product that wraps around fails too.
    nonisolated static func acceptsSize(width: Int, height: Int) -> Bool {
        let (pixels, overflow) = width.multipliedReportingOverflow(by: height)
        return !overflow && width > 0 && height > 0 && pixels <= maxSourcePixels
    }

    /// Where pictures decode, a few at a time. Decoding holds its thread until it's done, which for AVIF can
    /// be long where AV1 decodes in software, as in the Simulator. Run as part of a task, a feed of new
    /// pictures took every thread Swift's tasks share, and everything else waited behind them: on November
    /// 25 a story's Share sat at "Sharing…" for minutes after joining a network.
    nonisolated private static let decoding: OperationQueue = {
        let queue = OperationQueue()
        queue.name = "CastImages.decoding"
        queue.qualityOfService = .utility
        queue.maxConcurrentOperationCount = max(2, ProcessInfo.processInfo.activeProcessorCount / 2)
        return queue
    }()

    /// `decode`, on the decoding queue, so a task waiting for it gives its thread back.
    nonisolated static func decodeAside(_ data: Data, maxPixels: Int) async -> CGImage? {
        await withCheckedContinuation { continuation in
            decoding.addOperation { continuation.resume(returning: decode(data, maxPixels: maxPixels)) }
        }
    }

    nonisolated static func decode(_ data: Data, maxPixels: Int) -> CGImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
              let type = CGImageSourceGetType(source), formats.contains(type as String),
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = properties[kCGImagePropertyPixelWidth] as? Int,
              let height = properties[kCGImagePropertyPixelHeight] as? Int,
              acceptsSize(width: width, height: height) else { return nil }
        return CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixels
        ] as CFDictionary)
    }
}
