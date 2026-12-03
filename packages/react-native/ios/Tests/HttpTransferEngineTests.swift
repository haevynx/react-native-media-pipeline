import Foundation
import XCTest
@testable import MediaPipelineCore

private final class MockURLProtocol: URLProtocol {
    static var requestHandler: ((URLRequest, Data?) throws -> (HTTPURLResponse, Data))?
    static var holdRequestSemaphore: DispatchSemaphore?
    static var onRequestStarted: (() -> Void)?

    override class func canInit(with request: URLRequest) -> Bool {
        return true
    }

    override class func canonicalRequest(for request: URLRequest) -> URLRequest {
        return request
    }

    override func startLoading() {
        Self.onRequestStarted?()

        if let sem = Self.holdRequestSemaphore {
            sem.wait()
        }

        // Drain httpBody or httpBodyStream
        var bodyData: Data?
        if let body = request.httpBody {
            bodyData = body
        } else if let stream = request.httpBodyStream {
            stream.open()
            defer { stream.close() }
            var data = Data()
            let bufferSize = 16 * 1024
            let buffer = UnsafeMutablePointer<UInt8>.allocate(capacity: bufferSize)
            defer { buffer.deallocate() }
            while stream.hasBytesAvailable {
                let read = stream.read(buffer, maxLength: bufferSize)
                if read > 0 {
                    data.append(buffer, count: read)
                } else {
                    break
                }
            }
            bodyData = data
        }

        guard let handler = Self.requestHandler else {
            client?.urlProtocol(self, didFailWithError: URLError(.badServerResponse))
            return
        }

        do {
            let (response, data) = try handler(request, bodyData)
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {}
}

final class HttpTransferEngineTests: XCTestCase {
    private var tempDir: URL!
    private var dbURL: URL!
    private var store: SQLiteStore!
    private var stager: FileStager!

    override func setUpWithError() throws {
        try super.setUpWithError()
        MockURLProtocol.requestHandler = nil
        MockURLProtocol.holdRequestSemaphore = nil
        MockURLProtocol.onRequestStarted = nil

        tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("HttpTransferEngineTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        dbURL = tempDir.appendingPathComponent("media_pipeline.sqlite")
        store = SQLiteStore(databaseURL: dbURL)
        try store.initialize(pipelineId: "default", configJson: "{}")
        stager = FileStager(baseDirectory: tempDir.appendingPathComponent("staged", isDirectory: true))
    }

    override func tearDownWithError() throws {
        MockURLProtocol.requestHandler = nil
        MockURLProtocol.holdRequestSemaphore?.signal()
        MockURLProtocol.holdRequestSemaphore = nil
        MockURLProtocol.onRequestStarted = nil
        store?.close()
        if let tempDir {
            try? FileManager.default.removeItem(at: tempDir)
        }
        try super.tearDownWithError()
    }

    private func makeSessionConfiguration() -> URLSessionConfiguration {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [MockURLProtocol.self]
        return config
    }

    private func insertTestJob(pipelineId: String = "default", jobId: String) throws {
        let job: [String: Any] = [
            "id": jobId,
            "pipelineId": pipelineId,
            "status": "uploading",
            "priority": 0,
            "source": [
                "uri": "file:///tmp/\(jobId).bin",
                "fileName": "\(jobId).bin",
                "mimeType": "application/octet-stream",
            ],
            "destination": [
                "url": "https://upload.example.com/upload",
            ],
            "attemptCount": 1,
            "createdAt": 1_700_000_000_000,
            "updatedAt": 1_700_000_000_000,
        ]
        let data = try JSONSerialization.data(withJSONObject: job)
        _ = try store.insertJobIfAbsent(pipelineId: pipelineId, jobJson: String(decoding: data, as: UTF8.self))
    }

    func testRejectsPhSchemeAndPathTraversal() throws {
        // 1. ph:// scheme rejected with INVALID_SOURCE
        XCTAssertThrowsError(
            try stager.stageSourceFile(
                pipelineId: "default",
                jobId: "job-ph",
                sourceUri: "ph://1234-5678-ABCD/L0/001"
            )
        ) { error in
            let nativeError = error as? MediaPipelineNativeError
            XCTAssertEqual(nativeError?.code, "INVALID_SOURCE")
        }

        // 2. Path traversal (..) in sourceUri rejected with INVALID_SOURCE
        XCTAssertThrowsError(
            try stager.stageSourceFile(
                pipelineId: "default",
                jobId: "job-traversal",
                sourceUri: "file:///var/mobile/../../etc/passwd"
            )
        ) { error in
            let nativeError = error as? MediaPipelineNativeError
            XCTAssertEqual(nativeError?.code, "INVALID_SOURCE")
        }

        // 3. Percent-encoded path traversal rejected with INVALID_SOURCE
        XCTAssertThrowsError(
            try stager.stageSourceFile(
                pipelineId: "default",
                jobId: "job-encoded-traversal",
                sourceUri: "file:///var/mobile/%2e%2e/secret.txt"
            )
        ) { error in
            let nativeError = error as? MediaPipelineNativeError
            XCTAssertEqual(nativeError?.code, "INVALID_SOURCE")
        }

        // 4. HttpTransferEngine also rejects ph:// and .. when starting a transfer
        let engine = HttpTransferEngine(
            store: store,
            sessionConfiguration: makeSessionConfiguration()
        )
        defer { engine.invalidate() }

        XCTAssertThrowsError(
            try engine.startTransfer(
                pipelineId: "default",
                request: NativeTransferRequest(
                    jobId: "job-ph",
                    fileUri: "ph://asset-id",
                    url: "https://upload.example.com/upload",
                    method: "PUT",
                    uploadType: "binary",
                    fieldName: nil,
                    fileName: "photo.jpg",
                    mimeType: "image/jpeg",
                    headersJson: nil,
                    fieldsJson: nil,
                    captureResponse: false
                )
            )
        ) { error in
            let nativeError = error as? MediaPipelineNativeError
            XCTAssertEqual(nativeError?.code, "INVALID_SOURCE")
        }
    }

    func testBinaryAndStreamedMultipartUploadWithFieldsAndRedactedResponseHeaders() throws {
        // Create a local file and stage it via FileStager
        let sourceFile = tempDir.appendingPathComponent("sample.txt")
        let payloadString = "hello-media-pipeline-binary-and-multipart-payload"
        try Data(payloadString.utf8).write(to: sourceFile)

        let staged = try stager.stageSourceFile(
            pipelineId: "default",
            jobId: "job-bin",
            sourceUri: sourceFile.absoluteString
        )
        XCTAssertEqual(staged.sizeBytes, Int64(payloadString.utf8.count))
        XCTAssertTrue(staged.workingUri.hasPrefix("file://"))

        try insertTestJob(pipelineId: "default", jobId: "job-bin")
        try insertTestJob(pipelineId: "default", jobId: "job-mp")

        var capturedStateEvents: [NativeTransferStateChangeEvent] = []
        let stateLock = NSLock()
        let binDone = expectation(description: "binary upload completed")
        let mpDone = expectation(description: "multipart upload completed")

        let engine = HttpTransferEngine(
            store: store,
            sessionConfiguration: makeSessionConfiguration(),
            onStateChange: { event in
                stateLock.lock()
                capturedStateEvents.append(event)
                stateLock.unlock()
                if event.jobId == "job-bin" && event.status == "completed" {
                    binDone.fulfill()
                }
                if event.jobId == "job-mp" && event.status == "completed" {
                    mpDone.fulfill()
                }
            }
        )
        defer { engine.invalidate() }

        // 1. Binary PUT upload with response body > 16 KB and sensitive response headers
        let oversizedBody = String(repeating: "A", count: 20_000)
        var receivedBinaryBody: Data?
        var receivedAuthHeader: String?

        MockURLProtocol.requestHandler = { request, body in
            receivedBinaryBody = body
            receivedAuthHeader = request.value(forHTTPHeaderField: "Authorization")
            let response = HTTPURLResponse(
                url: request.url!,
                statusCode: 200,
                httpVersion: "HTTP/1.1",
                headerFields: [
                    "ETag": "\"etag-123\"",
                    "Content-Type": "text/plain",
                    "Set-Cookie": "session=super-secret",
                    "Cookie": "sid=secret",
                    "Authorization": "Bearer leaked-response-token",
                    "X-Api-Key": "secret-api-key",
                ]
            )!
            return (response, Data(oversizedBody.utf8))
        }

        _ = try engine.startTransfer(
            pipelineId: "default",
            request: NativeTransferRequest(
                jobId: "job-bin",
                fileUri: staged.workingUri,
                url: "https://upload.example.com/binary",
                method: "PUT",
                uploadType: "binary",
                fieldName: nil,
                fileName: "sample.txt",
                mimeType: "text/plain",
                headersJson: #"{"Authorization":"Bearer ephemeral-token"}"#,
                fieldsJson: nil,
                captureResponse: true
            )
        )

        wait(for: [binDone], timeout: 5.0)

        XCTAssertEqual(receivedBinaryBody, Data(payloadString.utf8))
        XCTAssertEqual(receivedAuthHeader, "Bearer ephemeral-token")

        let binEvent = try XCTUnwrap(capturedStateEvents.first { $0.jobId == "job-bin" })
        XCTAssertEqual(binEvent.httpStatus, 200)
        XCTAssertEqual(binEvent.responseBody?.utf8.count, 16_384)

        let headersJson = try XCTUnwrap(binEvent.responseHeadersJson)
        let headersObj = try XCTUnwrap(
            JSONSerialization.jsonObject(with: Data(headersJson.utf8)) as? [String: String]
        )
        let lowerKeys = Set(headersObj.keys.map { $0.lowercased() })
        XCTAssertTrue(lowerKeys.contains("etag"))
        XCTAssertFalse(lowerKeys.contains("set-cookie"))
        XCTAssertFalse(lowerKeys.contains("cookie"))
        XCTAssertFalse(lowerKeys.contains("authorization"))
        XCTAssertFalse(lowerKeys.contains("x-api-key"))

        // Verify SQLite also persisted the terminal transfer with redacted headers & 16 KB body cap
        let persistedBinRaw = try XCTUnwrap(try store.getLatestTransferForJob(pipelineId: "default", jobId: "job-bin"))
        let persistedBin = try XCTUnwrap(
            JSONSerialization.jsonObject(with: Data(persistedBinRaw.utf8)) as? [String: Any]
        )
        XCTAssertEqual(persistedBin["nativeStatus"] as? String, "completed")
        XCTAssertEqual(persistedBin["httpStatus"] as? Int, 200)
        XCTAssertEqual((persistedBin["responseBodySafe"] as? String)?.utf8.count, 16_384)

        // 2. Streamed multipart POST upload with fields
        var receivedMultipartBody: String?
        var receivedContentType: String?
        MockURLProtocol.requestHandler = { request, body in
            receivedContentType = request.value(forHTTPHeaderField: "Content-Type")
            receivedMultipartBody = body.map { String(decoding: $0, as: UTF8.self) }
            let response = HTTPURLResponse(
                url: request.url!,
                statusCode: 201,
                httpVersion: "HTTP/1.1",
                headerFields: ["X-Upload-Id": "mp-42"]
            )!
            return (response, Data(#"{"uploaded":true}"#.utf8))
        }

        _ = try engine.startTransfer(
            pipelineId: "default",
            request: NativeTransferRequest(
                jobId: "job-mp",
                fileUri: staged.workingUri,
                url: "https://upload.example.com/multipart",
                method: "POST",
                uploadType: "multipart",
                fieldName: "media",
                fileName: "sample.txt",
                mimeType: "text/plain",
                headersJson: nil,
                fieldsJson: #"{"policy":"s3-policy-value","key":"uploads/sample.txt"}"#,
                captureResponse: true
            )
        )

        wait(for: [mpDone], timeout: 5.0)

        XCTAssertTrue(receivedContentType?.hasPrefix("multipart/form-data; boundary=") == true)
        let mpBody = try XCTUnwrap(receivedMultipartBody)
        XCTAssertTrue(mpBody.contains(#"name="policy""#))
        XCTAssertTrue(mpBody.contains("s3-policy-value"))
        XCTAssertTrue(mpBody.contains(#"name="key""#))
        XCTAssertTrue(mpBody.contains("uploads/sample.txt"))
        XCTAssertTrue(mpBody.contains(#"name="media"; filename="sample.txt""#))
        XCTAssertTrue(mpBody.contains("Content-Type: text/plain"))
        XCTAssertTrue(mpBody.contains(payloadString))
    }

    func testProgressThrottlingEmitsAtMost200msAndPersistsAtMost1000msOr5Percent() throws {
        try insertTestJob(pipelineId: "default", jobId: "job-throttle")

        var fakeNowMs: Int64 = 10_000
        var emittedProgress: [NativeTransferProgressEvent] = []

        let engine = HttpTransferEngine(
            store: store,
            sessionConfiguration: makeSessionConfiguration(),
            nowMs: { fakeNowMs },
            onProgress: { event in
                emittedProgress.append(event)
            }
        )
        defer { engine.invalidate() }

        let taskId = "task-throttle-1"
        try store.upsertTransfer(
            pipelineId: "default",
            transferJson: """
            {"id":"\(taskId)","pipelineId":"default","jobId":"job-throttle","platform":"ios","nativeTaskId":"\(taskId)","nativeStatus":"running","bytesSent":0,"totalBytes":1000,"createdAt":10000,"updatedAt":10000}
            """
        )

        let tracker = engine.makeProgressTrackerForTesting(
            pipelineId: "default",
            jobId: "job-throttle",
            nativeTaskId: taskId,
            totalBytes: 1000
        )

        // t=10000ms, 10 bytes (1%): first event -> emits JS (1), persists SQLite (10)
        tracker.recordProgress(bytesSent: 10, totalBytes: 1000)
        XCTAssertEqual(emittedProgress.count, 1)
        var row = try XCTUnwrap(try store.getLatestTransferForJob(pipelineId: "default", jobId: "job-throttle"))
        XCTAssertTrue(row.contains(#""bytesSent":10"#))

        // t=10050ms (+50ms), 20 bytes (+1%): throttled for both JS (<200ms) and SQLite (<1000ms & <5%)
        fakeNowMs = 10_050
        tracker.recordProgress(bytesSent: 20, totalBytes: 1000)
        XCTAssertEqual(emittedProgress.count, 1)
        row = try XCTUnwrap(try store.getLatestTransferForJob(pipelineId: "default", jobId: "job-throttle"))
        XCTAssertTrue(row.contains(#""bytesSent":10"#))

        // t=10200ms (+200ms), 30 bytes (+2% from last persisted 10): emits JS (2), does NOT persist SQLite
        fakeNowMs = 10_200
        tracker.recordProgress(bytesSent: 30, totalBytes: 1000)
        XCTAssertEqual(emittedProgress.count, 2)
        XCTAssertEqual(emittedProgress.last?.bytesSent, 30)
        row = try XCTUnwrap(try store.getLatestTransferForJob(pipelineId: "default", jobId: "job-throttle"))
        XCTAssertTrue(row.contains(#""bytesSent":10"#))

        // t=10250ms (+50ms from last JS), 60 bytes (+5% delta from last persisted 10): JS throttled, SQLite persists (>=5%)
        fakeNowMs = 10_250
        tracker.recordProgress(bytesSent: 60, totalBytes: 1000)
        XCTAssertEqual(emittedProgress.count, 2)
        row = try XCTUnwrap(try store.getLatestTransferForJob(pipelineId: "default", jobId: "job-throttle"))
        XCTAssertTrue(row.contains(#""bytesSent":60"#))

        // t=11250ms (+1000ms from last persisted), 70 bytes (+1% delta): emits JS (3) AND persists SQLite (>=1000ms)
        fakeNowMs = 11_250
        tracker.recordProgress(bytesSent: 70, totalBytes: 1000)
        XCTAssertEqual(emittedProgress.count, 3)
        row = try XCTUnwrap(try store.getLatestTransferForJob(pipelineId: "default", jobId: "job-throttle"))
        XCTAssertTrue(row.contains(#""bytesSent":70"#))
    }

    func testCancelTransferStopsActiveTaskAndUpdatesSQLite() throws {
        let sourceFile = tempDir.appendingPathComponent("cancel-me.bin")
        try Data(repeating: 0xAB, count: 4096).write(to: sourceFile)
        try insertTestJob(pipelineId: "default", jobId: "job-cancel")

        let requestStarted = expectation(description: "request started")
        let cancelledEvent = expectation(description: "cancelled state change emitted")

        let holdSem = DispatchSemaphore(value: 0)
        MockURLProtocol.holdRequestSemaphore = holdSem
        MockURLProtocol.onRequestStarted = {
            requestStarted.fulfill()
        }
        MockURLProtocol.requestHandler = { request, _ in
            let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
            return (response, Data())
        }

        var finalStatus: String?
        let engine = HttpTransferEngine(
            store: store,
            sessionConfiguration: makeSessionConfiguration(),
            onStateChange: { event in
                if event.jobId == "job-cancel" && event.status == "cancelled" {
                    finalStatus = event.status
                    cancelledEvent.fulfill()
                }
            }
        )
        defer {
            holdSem.signal()
            engine.invalidate()
        }

        let startResult = try engine.startTransfer(
            pipelineId: "default",
            request: NativeTransferRequest(
                jobId: "job-cancel",
                fileUri: sourceFile.absoluteString,
                url: "https://upload.example.com/slow",
                method: "PUT",
                uploadType: "binary",
                fieldName: nil,
                fileName: "cancel-me.bin",
                mimeType: "application/octet-stream",
                headersJson: nil,
                fieldsJson: nil,
                captureResponse: false
            )
        )

        wait(for: [requestStarted], timeout: 5.0)

        let activeBefore = engine.getActiveTransfers(pipelineId: "default")
        XCTAssertEqual(activeBefore.count, 1)
        XCTAssertEqual(activeBefore.first?.nativeTaskId, startResult.nativeTaskId)

        try engine.cancelTransfer(pipelineId: "default", nativeTaskId: startResult.nativeTaskId)
        holdSem.signal()

        wait(for: [cancelledEvent], timeout: 5.0)
        XCTAssertEqual(finalStatus, "cancelled")

        // Active transfers must no longer include the cancelled task
        XCTAssertTrue(engine.getActiveTransfers(pipelineId: "default").isEmpty)

        // SQLite must record nativeStatus == "cancelled"
        let persistedRaw = try XCTUnwrap(try store.getLatestTransferForJob(pipelineId: "default", jobId: "job-cancel"))
        let persisted = try XCTUnwrap(
            JSONSerialization.jsonObject(with: Data(persistedRaw.utf8)) as? [String: Any]
        )
        XCTAssertEqual(persisted["nativeStatus"] as? String, "cancelled")
        XCTAssertEqual(persisted["errorCode"] as? String, "CANCELLED")
    }

    func testDeleteWorkingFileRejectsPathOutsideStagingDirectory() throws {
        let outsideFile = tempDir.appendingPathComponent("outside.txt")
        try Data("keep-me".utf8).write(to: outsideFile)

        XCTAssertThrowsError(try stager.deleteWorkingFile(workingUri: outsideFile.absoluteString)) { error in
            let nativeError = error as? MediaPipelineNativeError
            XCTAssertEqual(nativeError?.code, "INVALID_SOURCE")
        }
        XCTAssertTrue(FileManager.default.fileExists(atPath: outsideFile.path))

        let staged = try stager.stageSourceFile(
            pipelineId: "default",
            jobId: "job-del",
            sourceUri: outsideFile.absoluteString
        )
        let stagedURL = try XCTUnwrap(URL(string: staged.workingUri))
        XCTAssertTrue(FileManager.default.fileExists(atPath: stagedURL.path))

        try stager.deleteWorkingFile(workingUri: staged.workingUri)
        XCTAssertFalse(FileManager.default.fileExists(atPath: stagedURL.path))
    }
}
