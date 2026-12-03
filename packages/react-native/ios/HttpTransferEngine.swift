import Foundation

public struct NativeTransferRequest {
    public let jobId: String
    public let fileUri: String
    public let url: String
    public let method: String
    public let uploadType: String
    public let fieldName: String?
    public let fileName: String
    public let mimeType: String
    public let headersJson: String?
    public let fieldsJson: String?
    public let captureResponse: Bool
    public let background: Bool
    public let iosDiscretionary: Bool

    public init(
        jobId: String,
        fileUri: String,
        url: String,
        method: String,
        uploadType: String,
        fieldName: String?,
        fileName: String,
        mimeType: String,
        headersJson: String?,
        fieldsJson: String?,
        captureResponse: Bool,
        background: Bool = false,
        iosDiscretionary: Bool = false
    ) {
        self.jobId = jobId
        self.fileUri = fileUri
        self.url = url
        self.method = method
        self.uploadType = uploadType
        self.fieldName = fieldName
        self.fileName = fileName
        self.mimeType = mimeType
        self.headersJson = headersJson
        self.fieldsJson = fieldsJson
        self.captureResponse = captureResponse
        self.background = background
        self.iosDiscretionary = iosDiscretionary
    }
}

public struct NativeStartTransferResult: Equatable {
    public let nativeTaskId: String

    public init(nativeTaskId: String) {
        self.nativeTaskId = nativeTaskId
    }
}

public struct NativeActiveTransfer: Equatable {
    public let pipelineId: String
    public let jobId: String
    public let nativeTaskId: String
    public let nativeStatus: String
    public let bytesSent: Int64
    public let totalBytes: Int64
    public let httpStatus: Int?
    public let responseHeadersJson: String?
    public let responseBody: String?
    public let errorCode: String?
    public let errorMessage: String?

    public init(
        pipelineId: String,
        jobId: String,
        nativeTaskId: String,
        nativeStatus: String,
        bytesSent: Int64,
        totalBytes: Int64,
        httpStatus: Int? = nil,
        responseHeadersJson: String? = nil,
        responseBody: String? = nil,
        errorCode: String? = nil,
        errorMessage: String? = nil
    ) {
        self.pipelineId = pipelineId
        self.jobId = jobId
        self.nativeTaskId = nativeTaskId
        self.nativeStatus = nativeStatus
        self.bytesSent = bytesSent
        self.totalBytes = totalBytes
        self.httpStatus = httpStatus
        self.responseHeadersJson = responseHeadersJson
        self.responseBody = responseBody
        self.errorCode = errorCode
        self.errorMessage = errorMessage
    }
}

public struct NativeTransferProgressEvent: Equatable {
    public let pipelineId: String
    public let jobId: String
    public let nativeTaskId: String
    public let bytesSent: Int64
    public let totalBytes: Int64

    public init(
        pipelineId: String,
        jobId: String,
        nativeTaskId: String,
        bytesSent: Int64,
        totalBytes: Int64
    ) {
        self.pipelineId = pipelineId
        self.jobId = jobId
        self.nativeTaskId = nativeTaskId
        self.bytesSent = bytesSent
        self.totalBytes = totalBytes
    }
}

public struct NativeTransferStateChangeEvent: Equatable {
    public let pipelineId: String
    public let jobId: String
    public let nativeTaskId: String
    public let status: String
    public let httpStatus: Int?
    public let responseHeadersJson: String?
    public let responseBody: String?
    public let errorCode: String?
    public let errorMessage: String?

    public init(
        pipelineId: String,
        jobId: String,
        nativeTaskId: String,
        status: String,
        httpStatus: Int? = nil,
        responseHeadersJson: String? = nil,
        responseBody: String? = nil,
        errorCode: String? = nil,
        errorMessage: String? = nil
    ) {
        self.pipelineId = pipelineId
        self.jobId = jobId
        self.nativeTaskId = nativeTaskId
        self.status = status
        self.httpStatus = httpStatus
        self.responseHeadersJson = responseHeadersJson
        self.responseBody = responseBody
        self.errorCode = errorCode
        self.errorMessage = errorMessage
    }
}

public final class TransferProgressTracker {
    private static let jsThrottleMs: Int64 = 200
    private static let sqliteThrottleMs: Int64 = 1000
    private static let sqliteDeltaFraction: Double = 0.05

    private let pipelineId: String
    private let jobId: String
    private let nativeTaskId: String
    private let store: SQLiteStore
    private let nowMs: () -> Int64
    private let onProgress: ((NativeTransferProgressEvent) -> Void)?

    private let lock = NSLock()
    private var lastJsEmitMs: Int64?
    private var lastPersistMs: Int64?
    private var lastPersistedBytes: Int64 = 0
    private var _latestBytesSent: Int64 = 0
    private var _latestTotalBytes: Int64

    public var latestBytesSent: Int64 {
        lock.lock()
        defer { lock.unlock() }
        return _latestBytesSent
    }

    public var latestTotalBytes: Int64 {
        lock.lock()
        defer { lock.unlock() }
        return _latestTotalBytes
    }

    public func snapshot() -> (bytesSent: Int64, totalBytes: Int64) {
        lock.lock()
        defer { lock.unlock() }
        return (_latestBytesSent, _latestTotalBytes)
    }

    init(
        pipelineId: String,
        jobId: String,
        nativeTaskId: String,
        totalBytes: Int64,
        store: SQLiteStore,
        nowMs: @escaping () -> Int64,
        onProgress: ((NativeTransferProgressEvent) -> Void)?
    ) {
        self.pipelineId = pipelineId
        self.jobId = jobId
        self.nativeTaskId = nativeTaskId
        self._latestTotalBytes = totalBytes
        self.store = store
        self.nowMs = nowMs
        self.onProgress = onProgress
    }

    public func recordProgress(bytesSent: Int64, totalBytes: Int64) {
        let now = nowMs()

        lock.lock()
        let effectiveTotal = totalBytes > 0 ? totalBytes : _latestTotalBytes
        _latestBytesSent = bytesSent
        _latestTotalBytes = effectiveTotal

        let shouldEmitJs: Bool
        if let lastJs = lastJsEmitMs {
            shouldEmitJs = (now - lastJs) >= Self.jsThrottleMs
        } else {
            shouldEmitJs = true
        }
        if shouldEmitJs {
            lastJsEmitMs = now
        }

        let shouldPersist: Bool
        if let lastPersist = lastPersistMs {
            let elapsedOk = (now - lastPersist) >= Self.sqliteThrottleMs
            let fractionOk: Bool
            if effectiveTotal > 0 {
                let delta = Double(bytesSent - lastPersistedBytes) / Double(effectiveTotal)
                fractionOk = delta >= Self.sqliteDeltaFraction
            } else {
                fractionOk = false
            }
            shouldPersist = elapsedOk || fractionOk
        } else {
            shouldPersist = true
        }
        if shouldPersist {
            lastPersistMs = now
            lastPersistedBytes = bytesSent
        }
        lock.unlock()

        if shouldEmitJs {
            onProgress?(
                NativeTransferProgressEvent(
                    pipelineId: pipelineId,
                    jobId: jobId,
                    nativeTaskId: nativeTaskId,
                    bytesSent: bytesSent,
                    totalBytes: effectiveTotal
                )
            )
        }

        if shouldPersist {
            try? store.updateTransferProgress(
                pipelineId: pipelineId,
                nativeTaskId: nativeTaskId,
                bytesSent: bytesSent,
                totalBytes: effectiveTotal,
                updatedAt: now
            )
        }
    }
}

public final class HttpTransferEngine: NSObject, @unchecked Sendable {
    public static let maxResponseBodyBytes = 16 * 1024
    private static let redactedResponseHeaders: Set<String> = [
        "set-cookie",
        "cookie",
        "authorization",
        "x-api-key",
    ]
    private static let streamChunkSize = 64 * 1024

    private final class TaskContext {
        let pipelineId: String
        let jobId: String
        let nativeTaskId: String
        let captureResponse: Bool
        let tempUploadFileURL: URL?
        let tracker: TransferProgressTracker
        var task: URLSessionUploadTask?
        var responseBuffer = Data()
        var cancelledExplicitly = false
        var terminalHandled = false

        init(
            pipelineId: String,
            jobId: String,
            nativeTaskId: String,
            captureResponse: Bool,
            tempUploadFileURL: URL?,
            tracker: TransferProgressTracker
        ) {
            self.pipelineId = pipelineId
            self.jobId = jobId
            self.nativeTaskId = nativeTaskId
            self.captureResponse = captureResponse
            self.tempUploadFileURL = tempUploadFileURL
            self.tracker = tracker
        }
    }

    private let store: SQLiteStore
    private let fileManager: FileManager
    private let nowMs: () -> Int64
    private let onProgress: ((NativeTransferProgressEvent) -> Void)?
    private let onStateChange: ((NativeTransferStateChangeEvent) -> Void)?
    private let lock = NSLock()
    private var contextsByTaskIdentifier: [Int: TaskContext] = [:]
    private var contextsByNativeTaskId: [String: TaskContext] = [:]
    private var backgroundSessions: [String: URLSession] = [:]
    private var delegateQueue: OperationQueue!
    private var session: URLSession!

    public init(
        store: SQLiteStore,
        sessionConfiguration: URLSessionConfiguration = .default,
        fileManager: FileManager = .default,
        nowMs: @escaping () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1000) },
        onProgress: ((NativeTransferProgressEvent) -> Void)? = nil,
        onStateChange: ((NativeTransferStateChangeEvent) -> Void)? = nil
    ) {
        self.store = store
        self.fileManager = fileManager
        self.nowMs = nowMs
        self.onProgress = onProgress
        self.onStateChange = onStateChange
        super.init()
        let queue = OperationQueue()
        queue.maxConcurrentOperationCount = 1
        queue.name = "com.mediapipeline.http.delegate"
        self.delegateQueue = queue
        self.session = URLSession(
            configuration: sessionConfiguration,
            delegate: self,
            delegateQueue: queue
        )
    }

    public func invalidate() {
        session.invalidateAndCancel()
        lock.lock()
        let bgSessions = Array(backgroundSessions.values)
        backgroundSessions.removeAll()
        lock.unlock()
        for bg in bgSessions {
            bg.invalidateAndCancel()
        }
    }

    private func backgroundSession(for pipelineId: String, discretionary: Bool) -> URLSession {
        let bundleId = Bundle.main.bundleIdentifier ?? "com.mediapipeline"
        let identifier = MediaPipelineBackgroundHandler.sessionIdentifier(
            bundleId: bundleId,
            pipelineId: pipelineId
        )
        lock.lock()
        if let existing = backgroundSessions[identifier] {
            lock.unlock()
            return existing
        }
        let config = URLSessionConfiguration.background(withIdentifier: identifier)
        config.isDiscretionary = discretionary
        config.sessionSendsLaunchEvents = true
        let bgSession = URLSession(configuration: config, delegate: self, delegateQueue: delegateQueue)
        backgroundSessions[identifier] = bgSession
        lock.unlock()
        return bgSession
    }

    /// Exposed for deterministic unit testing of progress throttling without wall-clock sleeps.
    public func makeProgressTrackerForTesting(
        pipelineId: String,
        jobId: String,
        nativeTaskId: String,
        totalBytes: Int64
    ) -> TransferProgressTracker {
        TransferProgressTracker(
            pipelineId: pipelineId,
            jobId: jobId,
            nativeTaskId: nativeTaskId,
            totalBytes: totalBytes,
            store: store,
            nowMs: nowMs,
            onProgress: onProgress
        )
    }

    public func startTransfer(
        pipelineId: String,
        request: NativeTransferRequest
    ) throws -> NativeStartTransferResult {
        let sourceFileURL = try FileStager.validateReadableFileUri(request.fileUri, fileManager: fileManager)

        guard let targetURL = URL(string: request.url),
              let scheme = targetURL.scheme?.lowercased(),
              scheme == "https" || scheme == "http"
        else {
            throw MediaPipelineNativeError.invalidSource("Invalid upload URL")
        }

        let nativeTaskId = "ios-\(UUID().uuidString)"
        var urlRequest = URLRequest(url: targetURL)
        urlRequest.httpMethod = request.method.uppercased()

        if let headersJson = request.headersJson, !headersJson.isEmpty {
            if let data = headersJson.data(using: .utf8),
               let headers = try? JSONSerialization.jsonObject(with: data) as? [String: String]
            {
                for (key, value) in headers {
                    urlRequest.setValue(value, forHTTPHeaderField: key)
                }
            }
        }

        let uploadFileURL: URL
        var tempMultipartURL: URL?

        if request.uploadType.lowercased() == "multipart" {
            let boundary = "MediaPipeline-\(UUID().uuidString)"
            let fields = parseFields(request.fieldsJson)
            let fieldName = request.fieldName ?? "file"
            let builtTempURL = try buildMultipartTempFile(
                sourceFileURL: sourceFileURL,
                boundary: boundary,
                fields: fields,
                fieldName: fieldName,
                fileName: request.fileName,
                mimeType: request.mimeType
            )
            tempMultipartURL = builtTempURL
            uploadFileURL = builtTempURL
            urlRequest.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        } else {
            uploadFileURL = sourceFileURL
            if urlRequest.value(forHTTPHeaderField: "Content-Type") == nil {
                urlRequest.setValue(request.mimeType, forHTTPHeaderField: "Content-Type")
            }
        }

        let attrs = try? fileManager.attributesOfItem(atPath: uploadFileURL.path)
        let totalBytes = (attrs?[.size] as? NSNumber)?.int64Value ?? 0

        let tracker = TransferProgressTracker(
            pipelineId: pipelineId,
            jobId: request.jobId,
            nativeTaskId: nativeTaskId,
            totalBytes: totalBytes,
            store: store,
            nowMs: nowMs,
            onProgress: onProgress
        )

        let context = TaskContext(
            pipelineId: pipelineId,
            jobId: request.jobId,
            nativeTaskId: nativeTaskId,
            captureResponse: request.captureResponse,
            tempUploadFileURL: tempMultipartURL,
            tracker: tracker
        )

        let targetSession: URLSession = request.background
            ? backgroundSession(for: pipelineId, discretionary: request.iosDiscretionary)
            : session
        let task = targetSession.uploadTask(with: urlRequest, fromFile: uploadFileURL)
        task.taskDescription = "\(pipelineId)::\(request.jobId)::\(nativeTaskId)"
        context.task = task

        lock.lock()
        contextsByTaskIdentifier[task.taskIdentifier] = context
        contextsByNativeTaskId[nativeTaskId] = context
        lock.unlock()

        try? store.upsertNativeTransferState(
            pipelineId: pipelineId,
            jobId: request.jobId,
            nativeTaskId: nativeTaskId,
            nativeStatus: "running",
            bytesSent: 0,
            totalBytes: totalBytes,
            httpStatus: nil,
            responseHeadersSafeJson: nil,
            responseBodySafe: nil,
            errorCode: nil,
            errorMessageSafe: nil,
            nowMs: nowMs()
        )

        task.resume()
        return NativeStartTransferResult(nativeTaskId: nativeTaskId)
    }

    public func cancelTransfer(pipelineId: String, nativeTaskId: String) throws {
        lock.lock()
        guard let context = contextsByNativeTaskId[nativeTaskId],
              context.pipelineId == pipelineId
        else {
            lock.unlock()
            return
        }
        context.cancelledExplicitly = true
        let task = context.task
        let shouldHandleNow = !context.terminalHandled
        if shouldHandleNow {
            context.terminalHandled = true
            contextsByNativeTaskId.removeValue(forKey: nativeTaskId)
            if let taskId = task?.taskIdentifier {
                contextsByTaskIdentifier.removeValue(forKey: taskId)
            }
        }
        lock.unlock()

        task?.cancel()

        if shouldHandleNow {
            cleanupTempFile(context.tempUploadFileURL)
            let progress = context.tracker.snapshot()
            try? store.upsertNativeTransferState(
                pipelineId: context.pipelineId,
                jobId: context.jobId,
                nativeTaskId: context.nativeTaskId,
                nativeStatus: "cancelled",
                bytesSent: progress.bytesSent,
                totalBytes: progress.totalBytes,
                httpStatus: nil,
                responseHeadersSafeJson: nil,
                responseBodySafe: nil,
                errorCode: "CANCELLED",
                errorMessageSafe: "Transfer cancelled",
                nowMs: nowMs()
            )
            onStateChange?(
                NativeTransferStateChangeEvent(
                    pipelineId: context.pipelineId,
                    jobId: context.jobId,
                    nativeTaskId: context.nativeTaskId,
                    status: "cancelled",
                    errorCode: "CANCELLED",
                    errorMessage: "Transfer cancelled"
                )
            )
        }
    }

    public func getActiveTransfers(pipelineId: String) -> [NativeActiveTransfer] {
        lock.lock()
        let matching = contextsByNativeTaskId.values.filter { $0.pipelineId == pipelineId && !$0.terminalHandled }
        lock.unlock()

        return matching.map { ctx in
            let progress = ctx.tracker.snapshot()
            return NativeActiveTransfer(
                pipelineId: ctx.pipelineId,
                jobId: ctx.jobId,
                nativeTaskId: ctx.nativeTaskId,
                nativeStatus: "running",
                bytesSent: progress.bytesSent,
                totalBytes: progress.totalBytes
            )
        }
    }

    // MARK: - Multipart Streamed Temp File Builder

    private func parseFields(_ fieldsJson: String?) -> [(String, String)] {
        guard let fieldsJson, !fieldsJson.isEmpty,
              let data = fieldsJson.data(using: .utf8),
              let dict = try? JSONSerialization.jsonObject(with: data) as? [String: String]
        else {
            return []
        }
        return dict.sorted { $0.key < $1.key }
    }

    private func buildMultipartTempFile(
        sourceFileURL: URL,
        boundary: String,
        fields: [(String, String)],
        fieldName: String,
        fileName: String,
        mimeType: String
    ) throws -> URL {
        let tempURL = fileManager.temporaryDirectory
            .appendingPathComponent("mediapipeline-mp-\(UUID().uuidString).tmp", isDirectory: false)
        guard fileManager.createFile(atPath: tempURL.path, contents: nil) else {
            throw MediaPipelineNativeError.storageError("Failed to create multipart temp file")
        }

        do {
            let output = try FileHandle(forWritingTo: tempURL)
            defer { try? output.close() }

            let crlf = "\r\n"

            // Write form fields before the file part (required by S3 POST policies)
            for (key, value) in fields {
                let safeKey = escapeMultipartParam(key)
                let partHeader = "--\(boundary)\(crlf)"
                    + "Content-Disposition: form-data; name=\"\(safeKey)\"\(crlf)\(crlf)"
                    + "\(value)\(crlf)"
                try output.write(contentsOf: Data(partHeader.utf8))
            }

            // Write file part header
            let safeFieldName = escapeMultipartParam(fieldName)
            let safeFileName = escapeMultipartParam(fileName)
            let fileHeader = "--\(boundary)\(crlf)"
                + "Content-Disposition: form-data; name=\"\(safeFieldName)\"; filename=\"\(safeFileName)\"\(crlf)"
                + "Content-Type: \(mimeType)\(crlf)\(crlf)"
            try output.write(contentsOf: Data(fileHeader.utf8))

            // Stream source file in 64 KB chunks without loading whole file into RAM
            let input = try FileHandle(forReadingFrom: sourceFileURL)
            defer { try? input.close() }

            while let chunk = try input.read(upToCount: Self.streamChunkSize), !chunk.isEmpty {
                try output.write(contentsOf: chunk)
            }

            // Closing boundary
            let closing = "\(crlf)--\(boundary)--\(crlf)"
            try output.write(contentsOf: Data(closing.utf8))

            return tempURL
        } catch {
            try? fileManager.removeItem(at: tempURL)
            throw error
        }
    }

    private func escapeMultipartParam(_ raw: String) -> String {
        raw
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "\"", with: "\\\"")
            .replacingOccurrences(of: "\r", with: "")
            .replacingOccurrences(of: "\n", with: "")
    }

    private func cleanupTempFile(_ url: URL?) {
        guard let url else { return }
        try? fileManager.removeItem(at: url)
    }

    // MARK: - Response Sanitization & Error Classification

    public static func sanitizeResponseHeaders(_ allHeaderFields: [AnyHashable: Any]) -> [String: String] {
        var sanitized: [String: String] = [:]
        for (rawKey, rawValue) in allHeaderFields {
            let key = String(describing: rawKey)
            if redactedResponseHeaders.contains(key.lowercased()) {
                continue
            }
            sanitized[key] = String(describing: rawValue)
        }
        return sanitized
    }

    private static func mapHttpStatusToErrorCode(_ status: Int) -> String {
        if status == 429 { return "RATE_LIMITED" }
        if status == 401 || status == 403 { return "AUTHENTICATION_FAILED" }
        return "HTTP_ERROR"
    }

    private static func mapURLErrorToCode(_ error: Error) -> String {
        let nsError = error as NSError
        if nsError.domain == NSURLErrorDomain {
            switch nsError.code {
            case NSURLErrorCancelled:
                return "CANCELLED"
            case NSURLErrorTimedOut:
                return "NETWORK_TIMEOUT"
            case NSURLErrorNotConnectedToInternet,
                 NSURLErrorNetworkConnectionLost,
                 NSURLErrorCannotFindHost,
                 NSURLErrorCannotConnectToHost,
                 NSURLErrorDNSLookupFailed:
                return "NETWORK_UNAVAILABLE"
            default:
                return "UNKNOWN"
            }
        }
        return "UNKNOWN"
    }
}

// MARK: - URLSessionTaskDelegate & URLSessionDataDelegate

extension HttpTransferEngine: URLSessionTaskDelegate, URLSessionDataDelegate {
    public func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        didSendBodyData bytesSent: Int64,
        totalBytesSent: Int64,
        totalBytesExpectedToSend: Int64
    ) {
        lock.lock()
        let context = contextsByTaskIdentifier[task.taskIdentifier]
        let isTerminal = context?.terminalHandled ?? true
        lock.unlock()
        guard let context, !isTerminal else { return }

        context.tracker.recordProgress(
            bytesSent: totalBytesSent,
            totalBytes: totalBytesExpectedToSend
        )
    }

    public func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        lock.lock()
        let context = contextsByTaskIdentifier[dataTask.taskIdentifier]
        guard let context, context.captureResponse, !context.terminalHandled else {
            lock.unlock()
            return
        }
        let remaining = Self.maxResponseBodyBytes - context.responseBuffer.count
        if remaining > 0 {
            context.responseBuffer.append(data.prefix(remaining))
        }
        lock.unlock()
    }

    public func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        lock.lock()
        guard let context = contextsByTaskIdentifier.removeValue(forKey: task.taskIdentifier) else {
            lock.unlock()
            return
        }
        contextsByNativeTaskId.removeValue(forKey: context.nativeTaskId)
        if context.terminalHandled {
            lock.unlock()
            return
        }
        context.terminalHandled = true
        let responseBuffer = context.responseBuffer
        let cancelledExplicitly = context.cancelledExplicitly
        lock.unlock()

        cleanupTempFile(context.tempUploadFileURL)

        let now = nowMs()
        let progress = context.tracker.snapshot()
        let finalBytesSent = max(progress.bytesSent, task.countOfBytesSent)
        let finalTotalBytes = max(progress.totalBytes, task.countOfBytesExpectedToSend)

        if let error {
            let errorCode = cancelledExplicitly ? "CANCELLED" : Self.mapURLErrorToCode(error)
            let nativeStatus = errorCode == "CANCELLED" ? "cancelled" : "failed"
            let message = errorCode == "CANCELLED" ? "Transfer cancelled" : error.localizedDescription

            try? store.upsertNativeTransferState(
                pipelineId: context.pipelineId,
                jobId: context.jobId,
                nativeTaskId: context.nativeTaskId,
                nativeStatus: nativeStatus,
                bytesSent: finalBytesSent,
                totalBytes: finalTotalBytes,
                httpStatus: nil,
                responseHeadersSafeJson: nil,
                responseBodySafe: nil,
                errorCode: errorCode,
                errorMessageSafe: message,
                nowMs: now
            )

            onStateChange?(
                NativeTransferStateChangeEvent(
                    pipelineId: context.pipelineId,
                    jobId: context.jobId,
                    nativeTaskId: context.nativeTaskId,
                    status: nativeStatus,
                    errorCode: errorCode,
                    errorMessage: message
                )
            )
            return
        }

        let httpResponse = task.response as? HTTPURLResponse
        let statusCode = httpResponse?.statusCode ?? 0

        var responseHeadersJson: String?
        var responseBody: String?
        if context.captureResponse {
            if let fields = httpResponse?.allHeaderFields {
                let sanitized = Self.sanitizeResponseHeaders(fields)
                if let data = try? JSONSerialization.data(withJSONObject: sanitized) {
                    responseHeadersJson = String(decoding: data, as: UTF8.self)
                }
            }
            if !responseBuffer.isEmpty {
                responseBody = String(decoding: responseBuffer, as: UTF8.self)
            }
        }

        let isSuccess = (200...299).contains(statusCode)
        let nativeStatus = isSuccess ? "completed" : "failed"
        let errorCode = isSuccess ? nil : Self.mapHttpStatusToErrorCode(statusCode)
        let errorMessage = isSuccess ? nil : "HTTP error \(statusCode)"

        try? store.upsertNativeTransferState(
            pipelineId: context.pipelineId,
            jobId: context.jobId,
            nativeTaskId: context.nativeTaskId,
            nativeStatus: nativeStatus,
            bytesSent: isSuccess ? max(finalBytesSent, finalTotalBytes) : finalBytesSent,
            totalBytes: finalTotalBytes,
            httpStatus: statusCode,
            responseHeadersSafeJson: responseHeadersJson,
            responseBodySafe: responseBody,
            errorCode: errorCode,
            errorMessageSafe: errorMessage,
            nowMs: now
        )

        onStateChange?(
            NativeTransferStateChangeEvent(
                pipelineId: context.pipelineId,
                jobId: context.jobId,
                nativeTaskId: context.nativeTaskId,
                status: nativeStatus,
                httpStatus: statusCode,
                responseHeadersJson: responseHeadersJson,
                responseBody: responseBody,
                errorCode: errorCode,
                errorMessage: errorMessage
            )
        )
    }

    public func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        if let identifier = session.configuration.identifier {
            MediaPipelineBackgroundHandler.shared.finishEvents(forIdentifier: identifier)
        }
    }
}
