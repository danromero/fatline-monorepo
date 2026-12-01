import Foundation

// What this app reads from the web for a network, so the network itself fetches nothing (docs/NETWORK.md):
// each link's preview, sent after the post. It's an extra: a page that can't be read leaves the post as it is.

enum NetworkPreviews {
    typealias Reader = @Sendable (URL) async -> LinkPreview?
    typealias Downloader = @Sendable (URL) async -> NetworkImage?

    /// Reads each link's page (the composer's read, if it made one), uploads its picture, and sends what
    /// it found for the post `hash`. Never throws: a preview that fails leaves the link without one.
    static func send(links: [String], hash: String, client: NetworkClient,
                     read: Reader = { await LinkPreview.load($0) },
                     download: Downloader = { await NetworkImage.download($0) }) async {
        var previews: [NetworkClient.LinkPreviewUpload] = []
        for link in links.prefix(NetworkMessages.maxLinks) {
            guard let url = URL(string: link), let read = await read(url), !read.isEmpty else { continue }
            var preview = NetworkClient.LinkPreviewUpload(url: link, title: read.title.flatMap(LinkPreview.networkText),
                                                          description: read.description.flatMap(LinkPreview.networkText))
            if let image = read.image, let picture = await download(image) {
                preview.image = try? await client.upload(picture.data, type: picture.type).id
            }
            if !preview.isEmpty { previews.append(preview) }
        }
        guard !previews.isEmpty else { return }
        try? await client.sendPreviews(hash, previews)
    }
}

extension NetworkImage {
    /// A picture someone else's server holds, made ready for a network: only HTTPS to a named public
    /// host, through redirects too, with no cookies, a short timeout, and at most 10 MB read.
    static func download(_ url: URL, movingLimit: Int = NetworkImage.maxBytes) async -> NetworkImage? {
        guard FeedCast.imageURL(url.absoluteString) != nil else { return nil }
        var request = URLRequest(url: url, timeoutInterval: 8)
        request.setValue("image/jpeg,image/png,image/gif,image/webp,image/*;q=0.8", forHTTPHeaderField: "accept")
        guard let (data, response) = try? await BoundedURLData.load(
            request,
            in: LinkPreview.session,
            maxBytes: maxBytes,
            overflow: .fail,
            redirect: CastImages.allowedRedirect,
            acceptStatus: { $0 == 200 },
            cacheResponse: false
        ), response.statusCode == 200 else { return nil }
        return NetworkImage(data: data, movingLimit: movingLimit)
    }
}
