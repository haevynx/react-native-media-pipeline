import Foundation
import XCTest
@testable import MediaPipelineCore

final class SQLiteStoreTests: XCTestCase {
    private var tempDir: URL!
    private var dbURL: URL!

    override func setUpWithError() throws {
        try super.setUpWithError()
        tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("SQLiteStoreTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        dbURL = tempDir.appendingPathComponent("media_pipeline.sqlite")
    }

    override func tearDownWithError() throws {
        if let tempDir {
            try? FileManager.default.removeItem(at: tempDir)
        }
        try super.tearDownWithError()
    }

    private func makeJobJSON(
        id: String,
        pipelineId: String = "default",
        status: String = "queued",
        priority: Int = 0,
        createdAt: Int64 = 1_700_000_000_000,
        updatedAt: Int64 = 1_700_000_000_000
    ) throws -> String {
        let obj: [String: Any] = [
            "id": id,
            "pipelineId": pipelineId,
            "status": status,
            "priority": priority,
            "source": [
                "uri": "file:///tmp/\(id).jpg",
                "fileName": "\(id).jpg",
                "mimeType": "image/jpeg",
                "sizeBytes": 1024,
            ],
            "destination": [
                "url": "https://upload.example.com/files",
                "method": "POST",
                "uploadType": "multipart",
                "fieldName": "file",
            ],
            "metadata": ["tag": "test"],
            "attemptCount": 0,
            "createdAt": createdAt,
            "updatedAt": updatedAt,
        ]
        let data = try JSONSerialization.data(withJSONObject: obj)
        return String(decoding: data, as: UTF8.self)
    }

    private func parseJSONObject(_ json: String) throws -> [String: Any] {
        let data = Data(json.utf8)
        let obj = try JSONSerialization.jsonObject(with: data)
        return try XCTUnwrap(obj as? [String: Any])
    }

    private func parseJSONArray(_ json: String) throws -> [[String: Any]] {
        let data = Data(json.utf8)
        let obj = try JSONSerialization.jsonObject(with: data)
        return try XCTUnwrap(obj as? [[String: Any]])
    }

    func testMigrationsCreateV1TablesWithWALAndForeignKeys() throws {
        let store = SQLiteStore(databaseURL: dbURL)
        defer { store.close() }

        try store.initialize(pipelineId: "default", configJson: "{}")

        let diagnostics = try store.inspectDatabaseDiagnostics()
        XCTAssertEqual(diagnostics.journalMode.lowercased(), "wal")
        XCTAssertTrue(diagnostics.foreignKeysEnabled)
        XCTAssertEqual(diagnostics.schemaVersion, 1)
        XCTAssertTrue(diagnostics.tables.contains("schema_migrations"))
        XCTAssertTrue(diagnostics.tables.contains("media_jobs"))
        XCTAssertTrue(diagnostics.tables.contains("media_transfers"))
        XCTAssertTrue(diagnostics.tables.contains("media_attempts"))
    }

    func testInsertJobIfAbsentIsIdempotentPerPipelineId() throws {
        let store = SQLiteStore(databaseURL: dbURL)
        defer { store.close() }

        try store.initialize(pipelineId: "p1", configJson: "{}")

        let job1 = try makeJobJSON(id: "idem-1", pipelineId: "p1", status: "queued", priority: 1)
        let firstRaw = try store.insertJobIfAbsent(pipelineId: "p1", jobJson: job1)
        let first = try parseJSONObject(firstRaw)
        XCTAssertEqual(first["inserted"] as? Bool, true)
        let firstJob = try XCTUnwrap(first["job"] as? [String: Any])
        XCTAssertEqual(firstJob["id"] as? String, "idem-1")
        XCTAssertEqual(firstJob["priority"] as? Int, 1)

        // Second insert with same id in same pipeline must NOT overwrite
        let duplicate = try makeJobJSON(id: "idem-1", pipelineId: "p1", status: "failed", priority: 99)
        let secondRaw = try store.insertJobIfAbsent(pipelineId: "p1", jobJson: duplicate)
        let second = try parseJSONObject(secondRaw)
        XCTAssertEqual(second["inserted"] as? Bool, false)
        let secondJob = try XCTUnwrap(second["job"] as? [String: Any])
        XCTAssertEqual(secondJob["status"] as? String, "queued")
        XCTAssertEqual(secondJob["priority"] as? Int, 1)

        // Same id in a DIFFERENT pipeline must insert cleanly
        let otherPipeline = try makeJobJSON(id: "idem-1", pipelineId: "p2", status: "queued", priority: 5)
        let thirdRaw = try store.insertJobIfAbsent(pipelineId: "p2", jobJson: otherPipeline)
        let third = try parseJSONObject(thirdRaw)
        XCTAssertEqual(third["inserted"] as? Bool, true)
        let thirdJob = try XCTUnwrap(third["job"] as? [String: Any])
        XCTAssertEqual(thirdJob["pipelineId"] as? String, "p2")
        XCTAssertEqual(thirdJob["priority"] as? Int, 5)
    }

    func testCorruptionRecoveryQuarantinesFileAndRecreatesDB() throws {
        // Write garbage bytes to the SQLite path to simulate a corrupted DB file
        let corruptPayload = Data("THIS IS NOT A VALID SQLITE DATABASE FILE!!!".utf8)
        try corruptPayload.write(to: dbURL)

        var recoveredEvents: [StorageRecoveredEvent] = []
        let store = SQLiteStore(databaseURL: dbURL) { event in
            recoveredEvents.append(event)
        }
        defer { store.close() }

        try store.initialize(pipelineId: "chat-uploads", configJson: "{}")

        // Recovery event must be emitted with pipelineId and backupPath
        XCTAssertEqual(recoveredEvents.count, 1)
        let event = try XCTUnwrap(recoveredEvents.first)
        XCTAssertEqual(event.pipelineId, "chat-uploads")
        XCTAssertFalse(event.reason.isEmpty)
        let backupPath = try XCTUnwrap(event.backupPath)
        XCTAssertTrue(backupPath.contains(".corrupt."))
        XCTAssertTrue(FileManager.default.fileExists(atPath: backupPath))

        // Fresh DB must be fully operational
        let jobJson = try makeJobJSON(id: "post-recovery-1", pipelineId: "chat-uploads")
        let insertRaw = try store.insertJobIfAbsent(pipelineId: "chat-uploads", jobJson: jobJson)
        let inserted = try parseJSONObject(insertRaw)
        XCTAssertEqual(inserted["inserted"] as? Bool, true)

        let fetched = try store.getJob(pipelineId: "chat-uploads", id: "post-recovery-1")
        XCTAssertNotNil(fetched)
    }

    func testPipelineIsolationPreventsCrossPipelineQueries() throws {
        let store = SQLiteStore(databaseURL: dbURL)
        defer { store.close() }

        try store.initialize(pipelineId: "alpha", configJson: "{}")
        try store.initialize(pipelineId: "beta", configJson: "{}")

        _ = try store.insertJobIfAbsent(
            pipelineId: "alpha",
            jobJson: try makeJobJSON(id: "job-shared", pipelineId: "alpha", status: "queued")
        )
        _ = try store.insertJobIfAbsent(
            pipelineId: "alpha",
            jobJson: try makeJobJSON(id: "job-alpha-only", pipelineId: "alpha", status: "completed", updatedAt: 1000)
        )
        _ = try store.insertJobIfAbsent(
            pipelineId: "beta",
            jobJson: try makeJobJSON(id: "job-shared", pipelineId: "beta", status: "uploading")
        )

        // Transfers & attempts scoped by pipeline (including colliding IDs across pipelines)
        let transferAlpha = """
        {"id":"tr-shared","pipelineId":"alpha","jobId":"job-shared","platform":"ios","nativeTaskId":"task-a","nativeStatus":"running","bytesSent":10,"totalBytes":100,"createdAt":100,"updatedAt":100}
        """
        let transferBeta = """
        {"id":"tr-shared","pipelineId":"beta","jobId":"job-shared","platform":"ios","nativeTaskId":"task-b","nativeStatus":"completed","bytesSent":100,"totalBytes":100,"httpStatus":200,"createdAt":200,"updatedAt":200}
        """
        try store.upsertTransfer(pipelineId: "alpha", transferJson: transferAlpha)
        try store.upsertTransfer(pipelineId: "beta", transferJson: transferBeta)

        let attemptAlpha = """
        {"id":"att-shared","pipelineId":"alpha","jobId":"job-shared","attemptNumber":1,"startedAt":100,"finishedAt":150,"outcome":"failed","errorCode":"NETWORK_TIMEOUT"}
        """
        let attemptBeta = """
        {"id":"att-shared","pipelineId":"beta","jobId":"job-shared","attemptNumber":1,"startedAt":200,"finishedAt":250,"outcome":"completed","httpStatus":201}
        """
        try store.recordAttempt(pipelineId: "alpha", attemptJson: attemptAlpha)
        try store.recordAttempt(pipelineId: "beta", attemptJson: attemptBeta)

        // getJob isolation
        XCTAssertNil(try store.getJob(pipelineId: "beta", id: "job-alpha-only"))
        let betaSharedRaw = try XCTUnwrap(try store.getJob(pipelineId: "beta", id: "job-shared"))
        XCTAssertEqual(try parseJSONObject(betaSharedRaw)["status"] as? String, "uploading")

        // listJobs isolation
        let alphaJobs = try parseJSONArray(try store.listJobs(pipelineId: "alpha", filterJson: "{}"))
        let betaJobs = try parseJSONArray(try store.listJobs(pipelineId: "beta", filterJson: "{}"))
        XCTAssertEqual(alphaJobs.count, 2)
        XCTAssertEqual(betaJobs.count, 1)

        // transfers isolation (colliding transfer ID must NOT overwrite across pipelines)
        let alphaLatestTransfer = try XCTUnwrap(try store.getLatestTransferForJob(pipelineId: "alpha", jobId: "job-shared"))
        let alphaTransferObj = try parseJSONObject(alphaLatestTransfer)
        XCTAssertEqual(alphaTransferObj["id"] as? String, "tr-shared")
        XCTAssertEqual(alphaTransferObj["nativeTaskId"] as? String, "task-a")
        XCTAssertEqual(alphaTransferObj["nativeStatus"] as? String, "running")

        let betaTransfers = try parseJSONArray(try store.listTransfersForPipeline(pipelineId: "beta"))
        XCTAssertEqual(betaTransfers.count, 1)
        XCTAssertEqual(betaTransfers.first?["id"] as? String, "tr-shared")
        XCTAssertEqual(betaTransfers.first?["nativeTaskId"] as? String, "task-b")
        XCTAssertEqual(betaTransfers.first?["nativeStatus"] as? String, "completed")

        // attempts isolation (colliding attempt ID must NOT overwrite across pipelines)
        let alphaAttempts = try parseJSONArray(try store.listAttemptsForJob(pipelineId: "alpha", jobId: "job-shared"))
        let betaAttempts = try parseJSONArray(try store.listAttemptsForJob(pipelineId: "beta", jobId: "job-shared"))
        XCTAssertEqual(alphaAttempts.count, 1)
        XCTAssertEqual(alphaAttempts.first?["outcome"] as? String, "failed")
        XCTAssertEqual(betaAttempts.count, 1)
        XCTAssertEqual(betaAttempts.first?["outcome"] as? String, "completed")

        // deleteJobs isolation: deleting job-shared from alpha must NOT touch beta's job-shared
        try store.deleteJobs(pipelineId: "alpha", ids: ["job-shared"])
        XCTAssertNil(try store.getJob(pipelineId: "alpha", id: "job-shared"))
        XCTAssertNotNil(try store.getJob(pipelineId: "beta", id: "job-shared"))

        // prune isolation: pruning beta must NOT delete alpha's completed job
        let prunedBeta = try store.prune(
            pipelineId: "beta",
            retentionJson: #"{"completedTtlMs":100,"maxCompletedJobs":0}"#,
            nowMs: 10_000
        )
        XCTAssertEqual(prunedBeta, 0)
        XCTAssertNotNil(try store.getJob(pipelineId: "alpha", id: "job-alpha-only"))
    }
}
