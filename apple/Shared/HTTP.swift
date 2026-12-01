import Foundation

enum HTTP {
    private final class NoRedirects: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest) async -> URLRequest? { nil }
    }

    private static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        // A request's own timeout only limits silence, so this stops a server that answers very slowly.
        configuration.timeoutIntervalForResource = 60
        return URLSession(configuration: configuration, delegate: NoRedirects(), delegateQueue: nil)
    }()

    /// Far above any real page. The server is chosen by the person, so its answers aren't trusted.
    private static let maxBodyBytes = 16 * 1024 * 1024

    static func load(_ request: URLRequest) async throws -> (Data, Int) {
        let (data, response) = try await loadResponse(request)
        return (data, response.statusCode)
    }

    /// Keeps the underlying error and headers, so a caller can report what went wrong.
    static func loadResponse(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        do {
            return try await BoundedURLData.load(request, in: session, maxBytes: maxBodyBytes, overflow: .fail, redirect: nil)
        } catch let failure as BoundedURLData.Failure {
            throw failure.error
        }
    }
}

/// Reads an HTTP body in whole `Data` chunks instead of byte-by-byte `AsyncBytes`, enforcing a size limit
/// and redirect rule as headers and chunks arrive.
enum BoundedURLData {
    enum Overflow: Sendable {
        /// Throws `URLError(.dataLengthExceedsMaximum)` when headers or chunks pass `maxBytes`.
        case fail
        /// Keeps the first `maxBytes` and cancels the rest without throwing; also returns non-empty partial bytes on mid-body EOF.
        case truncate
    }

    struct Failure: Error {
        let error: Error
        let response: HTTPURLResponse?
    }

    private final class Loader: NSObject, URLSessionDataDelegate, @unchecked Sendable {
        private let maxBytes: Int
        private let overflow: Overflow
        private let redirect: (@Sendable (HTTPURLResponse, URLRequest) -> URLRequest?)?
        private let acceptStatus: (@Sendable (Int) -> Bool)?
        private let cacheResponse: Bool

        private let lock = NSLock()
        private var continuation: CheckedContinuation<(Data, HTTPURLResponse), Error>?
        private var task: URLSessionDataTask?
        private var response: HTTPURLResponse?
        private var data = Data()
        private var finished = false
        private var cancelledByCaller = false

        init(
            maxBytes: Int,
            overflow: Overflow,
            redirect: (@Sendable (HTTPURLResponse, URLRequest) -> URLRequest?)?,
            acceptStatus: (@Sendable (Int) -> Bool)?,
            cacheResponse: Bool
        ) {
            self.maxBytes = maxBytes
            self.overflow = overflow
            self.redirect = redirect
            self.acceptStatus = acceptStatus
            self.cacheResponse = cacheResponse
        }

        func start(
            request: URLRequest,
            in session: URLSession,
            continuation: CheckedContinuation<(Data, HTTPURLResponse), Error>
        ) {
            let task = session.dataTask(with: request)
            task.delegate = self
            let shouldCancel = lock.withLock { () -> Bool in
                if cancelledByCaller {
                    finished = true
                    return true
                }
                self.continuation = continuation
                self.task = task
                return false
            }
            if shouldCancel {
                task.cancel()
                continuation.resume(throwing: Failure(error: URLError(.cancelled), response: nil))
                return
            }
            task.resume()
        }

        func cancelFromCaller() {
            let taskToCancel = lock.withLock { () -> URLSessionDataTask? in
                cancelledByCaller = true
                return task
            }
            taskToCancel?.cancel()
        }

        func urlSession(
            _ session: URLSession,
            task: URLSessionTask,
            willPerformHTTPRedirection response: HTTPURLResponse,
            newRequest request: URLRequest,
            completionHandler: @escaping @Sendable (URLRequest?) -> Void
        ) {
            completionHandler(redirect?(response, request))
        }

        func urlSession(
            _ session: URLSession,
            dataTask: URLSessionDataTask,
            didReceive response: URLResponse,
            completionHandler: @escaping @Sendable (URLSession.ResponseDisposition) -> Void
        ) {
            guard let http = response as? HTTPURLResponse else {
                let pending = takeContinuation(response: nil)
                completionHandler(.cancel)
                pending?.resume(throwing: Failure(error: URLError(.badServerResponse), response: nil))
                return
            }
            if let acceptStatus, !acceptStatus(http.statusCode) {
                let pending = takeContinuation(response: http)
                completionHandler(.cancel)
                pending?.resume(returning: (Data(), http))
                return
            }
            if overflow == .fail, http.expectedContentLength > Int64(maxBytes) {
                let pending = takeContinuation(response: http)
                completionHandler(.cancel)
                pending?.resume(throwing: Failure(error: URLError(.dataLengthExceedsMaximum), response: http))
                return
            }
            lock.withLock {
                guard !finished else { return }
                self.response = http
                if http.expectedContentLength > 0 {
                    data.reserveCapacity(Int(min(http.expectedContentLength, Int64(maxBytes))))
                }
            }
            completionHandler(.allow)
        }

        func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive chunk: Data) {
            enum Action {
                case none
                case failOverflow(CheckedContinuation<(Data, HTTPURLResponse), Error>?, HTTPURLResponse?)
                case finishTruncated(CheckedContinuation<(Data, HTTPURLResponse), Error>?, Data, HTTPURLResponse)
            }
            let action: Action = lock.withLock {
                guard !finished else { return .none }
                switch overflow {
                case .fail:
                    if chunk.count > maxBytes - data.count {
                        finished = true
                        let pending = continuation
                        continuation = nil
                        return .failOverflow(pending, response)
                    }
                    data.append(chunk)
                    return .none
                case .truncate:
                    let remaining = maxBytes - data.count
                    if remaining > 0 {
                        if chunk.count <= remaining {
                            data.append(chunk)
                        } else {
                            data.append(chunk.prefix(remaining))
                        }
                    }
                    if data.count >= maxBytes, let response {
                        finished = true
                        let pending = continuation
                        continuation = nil
                        return .finishTruncated(pending, data, response)
                    }
                    return .none
                }
            }
            switch action {
            case .none:
                break
            case .failOverflow(let pending, let response):
                dataTask.cancel()
                pending?.resume(throwing: Failure(error: URLError(.dataLengthExceedsMaximum), response: response))
            case .finishTruncated(let pending, let result, let response):
                dataTask.cancel()
                pending?.resume(returning: (result, response))
            }
        }

        func urlSession(
            _ session: URLSession,
            dataTask: URLSessionDataTask,
            willCacheResponse proposedResponse: CachedURLResponse,
            completionHandler: @escaping @Sendable (CachedURLResponse?) -> Void
        ) {
            completionHandler(cacheResponse ? proposedResponse : nil)
        }

        func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
            enum Outcome {
                case alreadyFinished
                case success(CheckedContinuation<(Data, HTTPURLResponse), Error>?, Data, HTTPURLResponse)
                case failure(CheckedContinuation<(Data, HTTPURLResponse), Error>?, Error, HTTPURLResponse?)
            }
            let outcome: Outcome = lock.withLock {
                guard !finished else { return .alreadyFinished }
                finished = true
                let pending = continuation
                continuation = nil
                if let error {
                    if overflow == .truncate, !cancelledByCaller, !data.isEmpty, let response {
                        return .success(pending, data, response)
                    }
                    return .failure(pending, error, response)
                }
                guard let response else {
                    return .failure(pending, URLError(.badServerResponse), nil)
                }
                return .success(pending, data, response)
            }
            switch outcome {
            case .alreadyFinished:
                break
            case .success(let pending, let data, let response):
                pending?.resume(returning: (data, response))
            case .failure(let pending, let error, let response):
                pending?.resume(throwing: Failure(error: error, response: response))
            }
        }

        private func takeContinuation(response: HTTPURLResponse?) -> CheckedContinuation<(Data, HTTPURLResponse), Error>? {
            lock.withLock {
                guard !finished else { return nil }
                finished = true
                self.response = response
                let pending = continuation
                continuation = nil
                return pending
            }
        }
    }

    static func load(
        _ request: URLRequest,
        in session: URLSession,
        maxBytes: Int,
        overflow: Overflow = .fail,
        redirect: (@Sendable (HTTPURLResponse, URLRequest) -> URLRequest?)? = nil,
        acceptStatus: (@Sendable (Int) -> Bool)? = nil,
        cacheResponse: Bool = true
    ) async throws -> (Data, HTTPURLResponse) {
        let loader = Loader(
            maxBytes: maxBytes,
            overflow: overflow,
            redirect: redirect,
            acceptStatus: acceptStatus,
            cacheResponse: cacheResponse
        )
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                loader.start(request: request, in: session, continuation: continuation)
            }
        } onCancel: {
            loader.cancelFromCaller()
        }
    }
}
