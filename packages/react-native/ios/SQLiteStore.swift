import Foundation
import SQLite3

private let SQLITE_TRANSIENT = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

public struct StorageRecoveredEvent: Equatable {
    public let pipelineId: String
    public let reason: String
    public let backupPath: String?

    public init(pipelineId: String, reason: String, backupPath: String?) {
        self.pipelineId = pipelineId
        self.reason = reason
        self.backupPath = backupPath
    }
}

public struct SQLiteDiagnostics: Equatable {
    public let journalMode: String
    public let foreignKeysEnabled: Bool
    public let schemaVersion: Int
    public let tables: Set<String>
}

public final class SQLiteStore {
    private let databaseURL: URL
    private let fileManager: FileManager
    private let onStorageRecovered: ((StorageRecoveredEvent) -> Void)?
    private let lock = NSRecursiveLock()
    private var db: OpaquePointer?

    public init(
        databaseURL: URL? = nil,
        fileManager: FileManager = .default,
        onStorageRecovered: ((StorageRecoveredEvent) -> Void)? = nil
    ) {
        if let databaseURL {
            self.databaseURL = databaseURL
        } else {
            let appSupport = fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
                ?? fileManager.temporaryDirectory
            self.databaseURL = appSupport
                .appendingPathComponent("MediaPipeline", isDirectory: true)
                .appendingPathComponent("media_pipeline.sqlite", isDirectory: false)
        }
        self.fileManager = fileManager
        self.onStorageRecovered = onStorageRecovered
    }

    deinit {
        close()
    }

    public func close() {
        lock.lock()
        defer { lock.unlock() }
        if let handle = db {
            sqlite3_close_v2(handle)
            db = nil
        }
    }

    // MARK: - Initialize & Corruption Recovery

    public func initialize(pipelineId: String, configJson: String) throws {
        lock.lock()
        defer { lock.unlock() }

        let parentDir = databaseURL.deletingLastPathComponent()
        try fileManager.createDirectory(at: parentDir, withIntermediateDirectories: true)

        if db == nil {
            try openWithRecovery(pipelineId: pipelineId)
        } else {
            // Verify still healthy
            if !isDatabaseHealthy() {
                try recoverCorruptDatabase(pipelineId: pipelineId, reason: "PRAGMA quick_check failed")
            }
        }

        try runMigrations()
    }

    private func openWithRecovery(pipelineId: String) throws {
        do {
            try openRawDatabase()
            try configurePragmas()
            if !isDatabaseHealthy() {
                try recoverCorruptDatabase(pipelineId: pipelineId, reason: "PRAGMA quick_check failed")
            }
        } catch let error as MediaPipelineNativeError where isCorruptionMessage(error.message) {
            try recoverCorruptDatabase(pipelineId: pipelineId, reason: error.message)
        }
    }

    private func openRawDatabase() throws {
        var handle: OpaquePointer?
        let flags = SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX
        let rc = sqlite3_open_v2(databaseURL.path, &handle, flags, nil)
        if rc != SQLITE_OK {
            let msg = handle.map { String(cString: sqlite3_errmsg($0)) } ?? "sqlite3_open_v2 failed (\(rc))"
            if let handle {
                sqlite3_close_v2(handle)
            }
            throw MediaPipelineNativeError.storageError("Failed to open SQLite database: \(msg)")
        }
        db = handle
    }

    private func configurePragmas() throws {
        try execute("PRAGMA busy_timeout = 5000;")
        try execute("PRAGMA journal_mode = WAL;")
        try execute("PRAGMA foreign_keys = ON;")
    }

    private func isDatabaseHealthy() -> Bool {
        guard let db else { return false }
        var stmt: OpaquePointer?
        let rc = sqlite3_prepare_v2(db, "PRAGMA quick_check;", -1, &stmt, nil)
        guard rc == SQLITE_OK, let stmt else {
            if let stmt { sqlite3_finalize(stmt) }
            return false
        }
        defer { sqlite3_finalize(stmt) }

        var rows: [String] = []
        while sqlite3_step(stmt) == SQLITE_ROW {
            if let cStr = sqlite3_column_text(stmt, 0) {
                rows.append(String(cString: cStr).lowercased())
            }
        }
        return rows.count == 1 && rows[0] == "ok"
    }

    private func isCorruptionMessage(_ message: String) -> Bool {
        let lower = message.lowercased()
        return lower.contains("not a database")
            || lower.contains("malformed")
            || lower.contains("corrupt")
            || lower.contains("quick_check")
    }

    private func recoverCorruptDatabase(pipelineId: String, reason: String) throws {
        if let handle = db {
            sqlite3_close_v2(handle)
            db = nil
        }

        let timestamp = Int64(Date().timeIntervalSince1970 * 1000)
        let backupURL = URL(fileURLWithPath: "\(databaseURL.path).corrupt.\(timestamp)")
        var backupPath: String?

        if fileManager.fileExists(atPath: databaseURL.path) {
            try? fileManager.moveItem(at: databaseURL, to: backupURL)
            backupPath = backupURL.path
        }

        // Remove stale WAL/SHM sidecar files if any exist
        for suffix in ["-wal", "-shm"] {
            let sidecar = URL(fileURLWithPath: databaseURL.path + suffix)
            if fileManager.fileExists(atPath: sidecar.path) {
                try? fileManager.removeItem(at: sidecar)
            }
        }

        try openRawDatabase()
        try configurePragmas()
        try runMigrations()

        onStorageRecovered?(
            StorageRecoveredEvent(
                pipelineId: pipelineId,
                reason: reason,
                backupPath: backupPath
            )
        )
    }

    private func runMigrations() throws {
        try inTransaction {
            try execute(
                """
                CREATE TABLE IF NOT EXISTS schema_migrations (
                    version INTEGER PRIMARY KEY,
                    applied_at INTEGER NOT NULL
                );
                """
            )

            let currentVersion = try queryInt("SELECT COALESCE(MAX(version), 0) FROM schema_migrations;")
            if currentVersion < 1 {
                try execute(
                    """
                    CREATE TABLE IF NOT EXISTS media_jobs (
                        id TEXT NOT NULL,
                        pipeline_id TEXT NOT NULL DEFAULT 'default',
                        status TEXT NOT NULL,
                        priority INTEGER NOT NULL DEFAULT 0,
                        source_uri TEXT NOT NULL,
                        working_uri TEXT,
                        file_name TEXT NOT NULL,
                        mime_type TEXT NOT NULL,
                        source_size_bytes INTEGER,
                        prepared_size_bytes INTEGER,
                        destination_json TEXT NOT NULL,
                        metadata_json TEXT,
                        attempt_count INTEGER NOT NULL DEFAULT 0,
                        next_attempt_at INTEGER,
                        last_error_code TEXT,
                        last_error_message_safe TEXT,
                        created_at INTEGER NOT NULL,
                        updated_at INTEGER NOT NULL,
                        PRIMARY KEY (pipeline_id, id)
                    );
                    """
                )

                try execute(
                    """
                    CREATE INDEX IF NOT EXISTS idx_media_jobs_pipeline_status
                    ON media_jobs (pipeline_id, status, priority DESC, created_at ASC);
                    """
                )

                try execute(
                    """
                    CREATE TABLE IF NOT EXISTS media_transfers (
                        id TEXT NOT NULL,
                        pipeline_id TEXT NOT NULL DEFAULT 'default',
                        job_id TEXT NOT NULL,
                        platform TEXT NOT NULL,
                        native_task_id TEXT NOT NULL,
                        native_status TEXT NOT NULL,
                        bytes_sent INTEGER NOT NULL DEFAULT 0,
                        total_bytes INTEGER NOT NULL DEFAULT 0,
                        http_status INTEGER,
                        response_headers_safe TEXT,
                        response_body_safe TEXT,
                        error_code TEXT,
                        error_message_safe TEXT,
                        created_at INTEGER NOT NULL,
                        updated_at INTEGER NOT NULL,
                        PRIMARY KEY (pipeline_id, id),
                        FOREIGN KEY (pipeline_id, job_id)
                            REFERENCES media_jobs(pipeline_id, id)
                            ON DELETE CASCADE
                    );
                    """
                )

                try execute(
                    """
                    CREATE INDEX IF NOT EXISTS idx_media_transfers_pipeline_job
                    ON media_transfers (pipeline_id, job_id, updated_at DESC);
                    """
                )

                try execute(
                    """
                    CREATE TABLE IF NOT EXISTS media_attempts (
                        id TEXT NOT NULL,
                        pipeline_id TEXT NOT NULL DEFAULT 'default',
                        job_id TEXT NOT NULL,
                        attempt_number INTEGER NOT NULL,
                        started_at INTEGER NOT NULL,
                        finished_at INTEGER,
                        outcome TEXT,
                        error_code TEXT,
                        http_status INTEGER,
                        PRIMARY KEY (pipeline_id, id),
                        FOREIGN KEY (pipeline_id, job_id)
                            REFERENCES media_jobs(pipeline_id, id)
                            ON DELETE CASCADE
                    );
                    """
                )

                try execute(
                    """
                    CREATE INDEX IF NOT EXISTS idx_media_attempts_pipeline_job
                    ON media_attempts (pipeline_id, job_id, attempt_number ASC);
                    """
                )

                let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
                let stmt = try prepare("INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (1, ?);")
                defer { sqlite3_finalize(stmt) }
                sqlite3_bind_int64(stmt, 1, nowMs)
                try stepDone(stmt)
            }
        }
    }

    // MARK: - Diagnostics (Testing & Inspection)

    public func inspectDatabaseDiagnostics() throws -> SQLiteDiagnostics {
        lock.lock()
        defer { lock.unlock() }
        try ensureOpen()

        let journalMode = try queryString("PRAGMA journal_mode;") ?? ""
        let foreignKeys = try queryInt("PRAGMA foreign_keys;") == 1
        let schemaVersion = try queryInt("SELECT COALESCE(MAX(version), 0) FROM schema_migrations;")

        var tables: Set<String> = []
        let stmt = try prepare("SELECT name FROM sqlite_master WHERE type='table';")
        defer { sqlite3_finalize(stmt) }
        while sqlite3_step(stmt) == SQLITE_ROW {
            if let name = readText(stmt, index: 0) {
                tables.insert(name)
            }
        }

        return SQLiteDiagnostics(
            journalMode: journalMode,
            foreignKeysEnabled: foreignKeys,
            schemaVersion: schemaVersion,
            tables: tables
        )
    }

    // MARK: - Jobs CRUD

    public func insertJobIfAbsent(pipelineId: String, jobJson: String) throws -> String {
        lock.lock()
        defer { lock.unlock() }
        try ensureOpen()

        let obj = try parseJSONObject(jobJson)
        guard let id = obj["id"] as? String,
              let status = obj["status"] as? String,
              let source = obj["source"] as? [String: Any],
              let sourceUri = source["uri"] as? String,
              let fileName = source["fileName"] as? String,
              let mimeType = source["mimeType"] as? String,
              let destination = obj["destination"] as? [String: Any],
              let createdAt = readInt64Value(obj["createdAt"]),
              let updatedAt = readInt64Value(obj["updatedAt"])
        else {
            throw MediaPipelineNativeError.storageError("Invalid MediaJob JSON payload")
        }

        let priority = readInt64Value(obj["priority"]) ?? 0
        let sourceSizeBytes = readInt64Value(source["sizeBytes"])
        let workingUri = obj["workingUri"] as? String
        let preparedSizeBytes = readInt64Value(obj["preparedSizeBytes"])
        let destinationJson = try serializeJSON(destination)
        let metadataJson: String? = try obj["metadata"].flatMap { val in
            if val is NSNull { return nil }
            return try serializeJSON(val)
        }
        let attemptCount = readInt64Value(obj["attemptCount"]) ?? 0
        let nextAttemptAt = readInt64Value(obj["nextAttemptAt"])
        let lastErrorCode = obj["lastErrorCode"] as? String
        let lastErrorMessageSafe = obj["lastErrorMessageSafe"] as? String

        var inserted = false
        var finalJobDict: [String: Any] = [:]

        try inTransaction {
            let sql = """
            INSERT OR IGNORE INTO media_jobs (
                id, pipeline_id, status, priority,
                source_uri, working_uri, file_name, mime_type,
                source_size_bytes, prepared_size_bytes,
                destination_json, metadata_json,
                attempt_count, next_attempt_at,
                last_error_code, last_error_message_safe,
                created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
            """
            let stmt = try prepare(sql)
            defer { sqlite3_finalize(stmt) }

            bindText(stmt, 1, id)
            bindText(stmt, 2, pipelineId)
            bindText(stmt, 3, status)
            sqlite3_bind_int64(stmt, 4, priority)
            bindText(stmt, 5, sourceUri)
            bindOptionalText(stmt, 6, workingUri)
            bindText(stmt, 7, fileName)
            bindText(stmt, 8, mimeType)
            bindOptionalInt64(stmt, 9, sourceSizeBytes)
            bindOptionalInt64(stmt, 10, preparedSizeBytes)
            bindText(stmt, 11, destinationJson)
            bindOptionalText(stmt, 12, metadataJson)
            sqlite3_bind_int64(stmt, 13, attemptCount)
            bindOptionalInt64(stmt, 14, nextAttemptAt)
            bindOptionalText(stmt, 15, lastErrorCode)
            bindOptionalText(stmt, 16, lastErrorMessageSafe)
            sqlite3_bind_int64(stmt, 17, createdAt)
            sqlite3_bind_int64(stmt, 18, updatedAt)

            try stepDone(stmt)
            inserted = sqlite3_changes(db) > 0

            guard let fetched = try fetchJobDictLocked(pipelineId: pipelineId, id: id) else {
                throw MediaPipelineNativeError.storageError("Failed to read back inserted/existing job")
            }
            finalJobDict = fetched
        }

        let result: [String: Any] = [
            "inserted": inserted,
            "job": finalJobDict,
        ]
        return try serializeJSON(result)
    }

    public func updateJobStatus(pipelineId: String, updateJson: String) throws -> String? {
        lock.lock()
        defer { lock.unlock() }
        try ensureOpen()

        let obj = try parseJSONObject(updateJson)
        guard let id = obj["id"] as? String,
              let status = obj["status"] as? String,
              let updatedAt = readInt64Value(obj["updatedAt"])
        else {
            throw MediaPipelineNativeError.storageError("Invalid JobStatusUpdate JSON payload")
        }

        var updatedDict: [String: Any]?

        try inTransaction {
            guard try fetchJobDictLocked(pipelineId: pipelineId, id: id) != nil else {
                updatedDict = nil
                return
            }

            var setClauses: [String] = ["status = ?", "updated_at = ?"]
            var bindings: [SQLValue] = [.text(status), .int64(updatedAt)]

            if obj.keys.contains("workingUri") {
                setClauses.append("working_uri = ?")
                if let val = obj["workingUri"] as? String {
                    bindings.append(.text(val))
                } else {
                    bindings.append(.null)
                }
            }
            if let preparedSize = readInt64Value(obj["preparedSizeBytes"]) {
                setClauses.append("prepared_size_bytes = ?")
                bindings.append(.int64(preparedSize))
            }
            if let attemptCount = readInt64Value(obj["attemptCount"]) {
                setClauses.append("attempt_count = ?")
                bindings.append(.int64(attemptCount))
            }
            if obj.keys.contains("nextAttemptAt") {
                setClauses.append("next_attempt_at = ?")
                if let val = readInt64Value(obj["nextAttemptAt"]) {
                    bindings.append(.int64(val))
                } else {
                    bindings.append(.null)
                }
            }
            if obj.keys.contains("lastErrorCode") {
                setClauses.append("last_error_code = ?")
                if let val = obj["lastErrorCode"] as? String {
                    bindings.append(.text(val))
                } else {
                    bindings.append(.null)
                }
            }
            if obj.keys.contains("lastErrorMessageSafe") {
                setClauses.append("last_error_message_safe = ?")
                if let val = obj["lastErrorMessageSafe"] as? String {
                    bindings.append(.text(val))
                } else {
                    bindings.append(.null)
                }
            }

            let sql = "UPDATE media_jobs SET \(setClauses.joined(separator: ", ")) WHERE pipeline_id = ? AND id = ?;"
            bindings.append(.text(pipelineId))
            bindings.append(.text(id))

            let stmt = try prepare(sql)
            defer { sqlite3_finalize(stmt) }
            bindValues(stmt, bindings)
            try stepDone(stmt)

            updatedDict = try fetchJobDictLocked(pipelineId: pipelineId, id: id)
        }

        guard let updatedDict else { return nil }
        return try serializeJSON(updatedDict)
    }

    public func getJob(pipelineId: String, id: String) throws -> String? {
        lock.lock()
        defer { lock.unlock() }
        try ensureOpen()

        guard let dict = try fetchJobDictLocked(pipelineId: pipelineId, id: id) else {
            return nil
        }
        return try serializeJSON(dict)
    }

    public func listJobs(pipelineId: String, filterJson: String) throws -> String {
        lock.lock()
        defer { lock.unlock() }
        try ensureOpen()

        let filter = (try? parseJSONObject(filterJson)) ?? [:]
        let statuses = filter["statuses"] as? [String]
        let limit = readInt64Value(filter["limit"])
        let offset = readInt64Value(filter["offset"])

        var sql = "SELECT \(jobSelectColumns) FROM media_jobs WHERE pipeline_id = ?"
        var bindings: [SQLValue] = [.text(pipelineId)]

        if let statuses, !statuses.isEmpty {
            let placeholders = Array(repeating: "?", count: statuses.count).joined(separator: ", ")
            sql += " AND status IN (\(placeholders))"
            for s in statuses {
                bindings.append(.text(s))
            }
        }

        sql += " ORDER BY priority DESC, created_at ASC"

        if let limit {
            sql += " LIMIT ?"
            bindings.append(.int64(limit))
            if let offset {
                sql += " OFFSET ?"
                bindings.append(.int64(offset))
            }
        } else if let offset {
            sql += " LIMIT -1 OFFSET ?"
            bindings.append(.int64(offset))
        }
        sql += ";"

        let stmt = try prepare(sql)
        defer { sqlite3_finalize(stmt) }
        bindValues(stmt, bindings)

        var jobs: [[String: Any]] = []
        while sqlite3_step(stmt) == SQLITE_ROW {
            jobs.append(readJobRow(stmt))
        }
        return try serializeJSON(jobs)
    }

    public func deleteJobs(pipelineId: String, ids: [String]) throws {
        guard !ids.isEmpty else { return }
        lock.lock()
        defer { lock.unlock() }
        try ensureOpen()

        try inTransaction {
            let placeholders = Array(repeating: "?", count: ids.count).joined(separator: ", ")
            let sql = "DELETE FROM media_jobs WHERE pipeline_id = ? AND id IN (\(placeholders));"
            let stmt = try prepare(sql)
            defer { sqlite3_finalize(stmt) }

            var bindings: [SQLValue] = [.text(pipelineId)]
            for id in ids {
                bindings.append(.text(id))
            }
            bindValues(stmt, bindings)
            try stepDone(stmt)
        }
    }

    // MARK: - Transfers CRUD

    public func upsertTransfer(pipelineId: String, transferJson: String) throws {
        lock.lock()
        defer { lock.unlock() }
        try ensureOpen()

        let obj = try parseJSONObject(transferJson)
        guard let id = obj["id"] as? String,
              let jobId = obj["jobId"] as? String,
              let platform = obj["platform"] as? String,
              let nativeTaskId = obj["nativeTaskId"] as? String,
              let nativeStatus = obj["nativeStatus"] as? String,
              let createdAt = readInt64Value(obj["createdAt"]),
              let updatedAt = readInt64Value(obj["updatedAt"])
        else {
            throw MediaPipelineNativeError.storageError("Invalid MediaTransferRecord JSON payload")
        }

        let bytesSent = readInt64Value(obj["bytesSent"]) ?? 0
        let totalBytes = readInt64Value(obj["totalBytes"]) ?? 0
        let httpStatus = readInt64Value(obj["httpStatus"])
        let responseHeadersSafe: String? = try obj["responseHeadersSafe"].flatMap { val in
            if val is NSNull { return nil }
            if let str = val as? String { return str }
            return try serializeJSON(val)
        }
        let responseBodySafe = obj["responseBodySafe"] as? String
        let errorCode = obj["errorCode"] as? String
        let errorMessageSafe = obj["errorMessageSafe"] as? String

        try inTransaction {
            let sql = """
            INSERT INTO media_transfers (
                id, pipeline_id, job_id, platform, native_task_id, native_status,
                bytes_sent, total_bytes, http_status,
                response_headers_safe, response_body_safe,
                error_code, error_message_safe,
                created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(pipeline_id, id) DO UPDATE SET
                native_task_id = excluded.native_task_id,
                native_status = excluded.native_status,
                bytes_sent = excluded.bytes_sent,
                total_bytes = excluded.total_bytes,
                http_status = excluded.http_status,
                response_headers_safe = excluded.response_headers_safe,
                response_body_safe = excluded.response_body_safe,
                error_code = excluded.error_code,
                error_message_safe = excluded.error_message_safe,
                updated_at = excluded.updated_at;
            """
            let stmt = try prepare(sql)
            defer { sqlite3_finalize(stmt) }

            bindText(stmt, 1, id)
            bindText(stmt, 2, pipelineId)
            bindText(stmt, 3, jobId)
            bindText(stmt, 4, platform)
            bindText(stmt, 5, nativeTaskId)
            bindText(stmt, 6, nativeStatus)
            sqlite3_bind_int64(stmt, 7, bytesSent)
            sqlite3_bind_int64(stmt, 8, totalBytes)
            bindOptionalInt64(stmt, 9, httpStatus)
            bindOptionalText(stmt, 10, responseHeadersSafe)
            bindOptionalText(stmt, 11, responseBodySafe)
            bindOptionalText(stmt, 12, errorCode)
            bindOptionalText(stmt, 13, errorMessageSafe)
            sqlite3_bind_int64(stmt, 14, createdAt)
            sqlite3_bind_int64(stmt, 15, updatedAt)

            try stepDone(stmt)
        }
    }

    public func getLatestTransferForJob(pipelineId: String, jobId: String) throws -> String? {
        lock.lock()
        defer { lock.unlock() }
        try ensureOpen()

        let sql = """
        SELECT \(transferSelectColumns)
        FROM media_transfers
        WHERE pipeline_id = ? AND job_id = ?
        ORDER BY updated_at DESC, created_at DESC, rowid DESC
        LIMIT 1;
        """
        let stmt = try prepare(sql)
        defer { sqlite3_finalize(stmt) }
        bindText(stmt, 1, pipelineId)
        bindText(stmt, 2, jobId)

        guard sqlite3_step(stmt) == SQLITE_ROW else {
            return nil
        }
        return try serializeJSON(readTransferRow(stmt))
    }

    public func listTransfersForPipeline(pipelineId: String) throws -> String {
        lock.lock()
        defer { lock.unlock() }
        try ensureOpen()

        let sql = """
        SELECT \(transferSelectColumns)
        FROM media_transfers
        WHERE pipeline_id = ?
        ORDER BY created_at ASC, rowid ASC;
        """
        let stmt = try prepare(sql)
        defer { sqlite3_finalize(stmt) }
        bindText(stmt, 1, pipelineId)

        var transfers: [[String: Any]] = []
        while sqlite3_step(stmt) == SQLITE_ROW {
            transfers.append(readTransferRow(stmt))
        }
        return try serializeJSON(transfers)
    }

    /// Native helper called by `HttpTransferEngine` to persist throttled progress directly to SQLite.
    public func updateTransferProgress(
        pipelineId: String,
        nativeTaskId: String,
        bytesSent: Int64,
        totalBytes: Int64,
        updatedAt: Int64
    ) throws {
        lock.lock()
        defer { lock.unlock() }
        guard db != nil else { return }

        try inTransaction {
            let sql = """
            UPDATE media_transfers
            SET bytes_sent = ?, total_bytes = ?, updated_at = ?
            WHERE pipeline_id = ? AND native_task_id = ?;
            """
            let stmt = try prepare(sql)
            defer { sqlite3_finalize(stmt) }
            sqlite3_bind_int64(stmt, 1, bytesSent)
            sqlite3_bind_int64(stmt, 2, totalBytes)
            sqlite3_bind_int64(stmt, 3, updatedAt)
            bindText(stmt, 4, pipelineId)
            bindText(stmt, 5, nativeTaskId)
            try stepDone(stmt)
        }
    }

    /// Native helper called by `HttpTransferEngine` to persist initial or terminal transfer state directly to SQLite.
    public func upsertNativeTransferState(
        pipelineId: String,
        jobId: String,
        nativeTaskId: String,
        nativeStatus: String,
        bytesSent: Int64,
        totalBytes: Int64,
        httpStatus: Int?,
        responseHeadersSafeJson: String?,
        responseBodySafe: String?,
        errorCode: String?,
        errorMessageSafe: String?,
        nowMs: Int64
    ) throws {
        lock.lock()
        defer { lock.unlock() }
        guard db != nil else { return }

        try inTransaction {
            // Try updating existing transfer row for this nativeTaskId first
            let updateSql = """
            UPDATE media_transfers
            SET native_status = ?,
                bytes_sent = ?,
                total_bytes = ?,
                http_status = COALESCE(?, http_status),
                response_headers_safe = COALESCE(?, response_headers_safe),
                response_body_safe = COALESCE(?, response_body_safe),
                error_code = COALESCE(?, error_code),
                error_message_safe = COALESCE(?, error_message_safe),
                updated_at = ?
            WHERE pipeline_id = ? AND native_task_id = ?;
            """
            let updateStmt = try prepare(updateSql)
            defer { sqlite3_finalize(updateStmt) }

            bindText(updateStmt, 1, nativeStatus)
            sqlite3_bind_int64(updateStmt, 2, bytesSent)
            sqlite3_bind_int64(updateStmt, 3, totalBytes)
            bindOptionalInt64(updateStmt, 4, httpStatus.map { Int64($0) })
            bindOptionalText(updateStmt, 5, responseHeadersSafeJson)
            bindOptionalText(updateStmt, 6, responseBodySafe)
            bindOptionalText(updateStmt, 7, errorCode)
            bindOptionalText(updateStmt, 8, errorMessageSafe)
            sqlite3_bind_int64(updateStmt, 9, nowMs)
            bindText(updateStmt, 10, pipelineId)
            bindText(updateStmt, 11, nativeTaskId)
            try stepDone(updateStmt)

            if sqlite3_changes(db) > 0 {
                return
            }

            // Insert new row only if the parent job exists (respects FK constraint cleanly)
            guard try fetchJobDictLocked(pipelineId: pipelineId, id: jobId) != nil else {
                return
            }

            let insertSql = """
            INSERT OR REPLACE INTO media_transfers (
                id, pipeline_id, job_id, platform, native_task_id, native_status,
                bytes_sent, total_bytes, http_status,
                response_headers_safe, response_body_safe,
                error_code, error_message_safe,
                created_at, updated_at
            ) VALUES (?, ?, ?, 'ios', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
            """
            let insertStmt = try prepare(insertSql)
            defer { sqlite3_finalize(insertStmt) }

            bindText(insertStmt, 1, nativeTaskId)
            bindText(insertStmt, 2, pipelineId)
            bindText(insertStmt, 3, jobId)
            bindText(insertStmt, 4, nativeTaskId)
            bindText(insertStmt, 5, nativeStatus)
            sqlite3_bind_int64(insertStmt, 6, bytesSent)
            sqlite3_bind_int64(insertStmt, 7, totalBytes)
            bindOptionalInt64(insertStmt, 8, httpStatus.map { Int64($0) })
            bindOptionalText(insertStmt, 9, responseHeadersSafeJson)
            bindOptionalText(insertStmt, 10, responseBodySafe)
            bindOptionalText(insertStmt, 11, errorCode)
            bindOptionalText(insertStmt, 12, errorMessageSafe)
            sqlite3_bind_int64(insertStmt, 13, nowMs)
            sqlite3_bind_int64(insertStmt, 14, nowMs)
            try stepDone(insertStmt)
        }
    }

    // MARK: - Attempts CRUD

    public func recordAttempt(pipelineId: String, attemptJson: String) throws {
        lock.lock()
        defer { lock.unlock() }
        try ensureOpen()

        let obj = try parseJSONObject(attemptJson)
        guard let id = obj["id"] as? String,
              let jobId = obj["jobId"] as? String,
              let attemptNumber = readInt64Value(obj["attemptNumber"]),
              let startedAt = readInt64Value(obj["startedAt"])
        else {
            throw MediaPipelineNativeError.storageError("Invalid MediaAttemptRecord JSON payload")
        }

        let finishedAt = readInt64Value(obj["finishedAt"])
        let outcome = obj["outcome"] as? String
        let errorCode = obj["errorCode"] as? String
        let httpStatus = readInt64Value(obj["httpStatus"])

        try inTransaction {
            let sql = """
            INSERT INTO media_attempts (
                id, pipeline_id, job_id, attempt_number,
                started_at, finished_at, outcome, error_code, http_status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(pipeline_id, id) DO UPDATE SET
                finished_at = excluded.finished_at,
                outcome = excluded.outcome,
                error_code = excluded.error_code,
                http_status = excluded.http_status;
            """
            let stmt = try prepare(sql)
            defer { sqlite3_finalize(stmt) }

            bindText(stmt, 1, id)
            bindText(stmt, 2, pipelineId)
            bindText(stmt, 3, jobId)
            sqlite3_bind_int64(stmt, 4, attemptNumber)
            sqlite3_bind_int64(stmt, 5, startedAt)
            bindOptionalInt64(stmt, 6, finishedAt)
            bindOptionalText(stmt, 7, outcome)
            bindOptionalText(stmt, 8, errorCode)
            bindOptionalInt64(stmt, 9, httpStatus)
            try stepDone(stmt)
        }
    }

    public func listAttemptsForJob(pipelineId: String, jobId: String) throws -> String {
        lock.lock()
        defer { lock.unlock() }
        try ensureOpen()

        let sql = """
        SELECT id, pipeline_id, job_id, attempt_number, started_at, finished_at, outcome, error_code, http_status
        FROM media_attempts
        WHERE pipeline_id = ? AND job_id = ?
        ORDER BY attempt_number ASC, started_at ASC;
        """
        let stmt = try prepare(sql)
        defer { sqlite3_finalize(stmt) }
        bindText(stmt, 1, pipelineId)
        bindText(stmt, 2, jobId)

        var attempts: [[String: Any]] = []
        while sqlite3_step(stmt) == SQLITE_ROW {
            var row: [String: Any] = [
                "id": readText(stmt, index: 0) ?? "",
                "pipelineId": readText(stmt, index: 1) ?? pipelineId,
                "jobId": readText(stmt, index: 2) ?? jobId,
                "attemptNumber": Int(sqlite3_column_int64(stmt, 3)),
                "startedAt": sqlite3_column_int64(stmt, 4),
            ]
            if let finishedAt = readOptionalInt64(stmt, index: 5) {
                row["finishedAt"] = finishedAt
            }
            if let outcome = readText(stmt, index: 6) {
                row["outcome"] = outcome
            }
            if let errorCode = readText(stmt, index: 7) {
                row["errorCode"] = errorCode
            }
            if let httpStatus = readOptionalInt64(stmt, index: 8) {
                row["httpStatus"] = Int(httpStatus)
            }
            attempts.append(row)
        }
        return try serializeJSON(attempts)
    }

    // MARK: - Retention Pruning

    public func prune(pipelineId: String, retentionJson: String, nowMs: Int64) throws -> Int {
        lock.lock()
        defer { lock.unlock() }
        try ensureOpen()

        let obj = try parseJSONObject(retentionJson)
        let completedTtlMs = readInt64Value(obj["completedTtlMs"]) ?? (7 * 24 * 60 * 60 * 1000)
        let maxCompletedJobs = readInt64Value(obj["maxCompletedJobs"]) ?? 500
        let cutoff = nowMs - completedTtlMs

        var totalDeleted = 0

        try inTransaction {
            // 1. Delete completed jobs older than TTL
            let ttlStmt = try prepare(
                """
                DELETE FROM media_jobs
                WHERE pipeline_id = ? AND status = 'completed' AND updated_at < ?;
                """
            )
            defer { sqlite3_finalize(ttlStmt) }
            bindText(ttlStmt, 1, pipelineId)
            sqlite3_bind_int64(ttlStmt, 2, cutoff)
            try stepDone(ttlStmt)
            totalDeleted += Int(sqlite3_changes(db))

            // 2. Delete completed jobs exceeding maxCompletedJobs
            let capStmt = try prepare(
                """
                DELETE FROM media_jobs
                WHERE pipeline_id = ? AND id IN (
                    SELECT id FROM media_jobs
                    WHERE pipeline_id = ? AND status = 'completed'
                    ORDER BY updated_at DESC, created_at DESC
                    LIMIT -1 OFFSET ?
                );
                """
            )
            defer { sqlite3_finalize(capStmt) }
            bindText(capStmt, 1, pipelineId)
            bindText(capStmt, 2, pipelineId)
            sqlite3_bind_int64(capStmt, 3, max(0, maxCompletedJobs))
            try stepDone(capStmt)
            totalDeleted += Int(sqlite3_changes(db))
        }

        return totalDeleted
    }

    // MARK: - Row Readers

    private let jobSelectColumns = """
        id, pipeline_id, status, priority,
        source_uri, working_uri, file_name, mime_type,
        source_size_bytes, prepared_size_bytes,
        destination_json, metadata_json,
        attempt_count, next_attempt_at,
        last_error_code, last_error_message_safe,
        created_at, updated_at
        """

    private let transferSelectColumns = """
        id, pipeline_id, job_id, platform, native_task_id, native_status,
        bytes_sent, total_bytes, http_status,
        response_headers_safe, response_body_safe,
        error_code, error_message_safe,
        created_at, updated_at
        """

    private func fetchJobDictLocked(pipelineId: String, id: String) throws -> [String: Any]? {
        let sql = "SELECT \(jobSelectColumns) FROM media_jobs WHERE pipeline_id = ? AND id = ? LIMIT 1;"
        let stmt = try prepare(sql)
        defer { sqlite3_finalize(stmt) }
        bindText(stmt, 1, pipelineId)
        bindText(stmt, 2, id)
        guard sqlite3_step(stmt) == SQLITE_ROW else {
            return nil
        }
        return readJobRow(stmt)
    }

    private func readJobRow(_ stmt: OpaquePointer) -> [String: Any] {
        var source: [String: Any] = [
            "uri": readText(stmt, index: 4) ?? "",
            "fileName": readText(stmt, index: 6) ?? "",
            "mimeType": readText(stmt, index: 7) ?? "",
        ]
        if let sourceSize = readOptionalInt64(stmt, index: 8) {
            source["sizeBytes"] = sourceSize
        }

        let destinationJson = readText(stmt, index: 10) ?? "{}"
        let destination = (try? parseJSONObject(destinationJson)) ?? [:]

        var job: [String: Any] = [
            "id": readText(stmt, index: 0) ?? "",
            "pipelineId": readText(stmt, index: 1) ?? "default",
            "status": readText(stmt, index: 2) ?? "queued",
            "priority": Int(sqlite3_column_int64(stmt, 3)),
            "source": source,
            "destination": destination,
            "attemptCount": Int(sqlite3_column_int64(stmt, 12)),
            "createdAt": sqlite3_column_int64(stmt, 16),
            "updatedAt": sqlite3_column_int64(stmt, 17),
        ]

        if let workingUri = readText(stmt, index: 5) {
            job["workingUri"] = workingUri
        }
        if let preparedSize = readOptionalInt64(stmt, index: 9) {
            job["preparedSizeBytes"] = preparedSize
        }
        if let metadataJson = readText(stmt, index: 11),
           let metadata = try? parseJSONObject(metadataJson)
        {
            job["metadata"] = metadata
        }
        if let nextAttemptAt = readOptionalInt64(stmt, index: 13) {
            job["nextAttemptAt"] = nextAttemptAt
        }
        if let lastErrorCode = readText(stmt, index: 14) {
            job["lastErrorCode"] = lastErrorCode
        }
        if let lastErrorMessageSafe = readText(stmt, index: 15) {
            job["lastErrorMessageSafe"] = lastErrorMessageSafe
        }

        return job
    }

    private func readTransferRow(_ stmt: OpaquePointer) -> [String: Any] {
        var row: [String: Any] = [
            "id": readText(stmt, index: 0) ?? "",
            "pipelineId": readText(stmt, index: 1) ?? "default",
            "jobId": readText(stmt, index: 2) ?? "",
            "platform": readText(stmt, index: 3) ?? "ios",
            "nativeTaskId": readText(stmt, index: 4) ?? "",
            "nativeStatus": readText(stmt, index: 5) ?? "running",
            "bytesSent": sqlite3_column_int64(stmt, 6),
            "totalBytes": sqlite3_column_int64(stmt, 7),
            "createdAt": sqlite3_column_int64(stmt, 13),
            "updatedAt": sqlite3_column_int64(stmt, 14),
        ]

        if let httpStatus = readOptionalInt64(stmt, index: 8) {
            row["httpStatus"] = Int(httpStatus)
        }
        if let headersJson = readText(stmt, index: 9),
           let headersObj = try? parseJSONObject(headersJson)
        {
            row["responseHeadersSafe"] = headersObj
        }
        if let body = readText(stmt, index: 10) {
            row["responseBodySafe"] = body
        }
        if let errorCode = readText(stmt, index: 11) {
            row["errorCode"] = errorCode
        }
        if let errorMessage = readText(stmt, index: 12) {
            row["errorMessageSafe"] = errorMessage
        }

        return row
    }

    // MARK: - SQLite Low-Level Helpers

    private enum SQLValue {
        case text(String)
        case int64(Int64)
        case null
    }

    private func ensureOpen() throws {
        if db == nil {
            throw MediaPipelineNativeError.storageError("SQLiteStore has not been initialized")
        }
    }

    private func inTransaction<T>(_ body: () throws -> T) throws -> T {
        try execute("BEGIN IMMEDIATE TRANSACTION;")
        do {
            let result = try body()
            try execute("COMMIT TRANSACTION;")
            return result
        } catch {
            try? execute("ROLLBACK TRANSACTION;")
            throw error
        }
    }

    private func execute(_ sql: String) throws {
        guard let db else {
            throw MediaPipelineNativeError.storageError("Database not open")
        }
        var errMsg: UnsafeMutablePointer<CChar>?
        let rc = sqlite3_exec(db, sql, nil, nil, &errMsg)
        if rc != SQLITE_OK {
            let msg = errMsg.map { String(cString: $0) } ?? String(cString: sqlite3_errmsg(db))
            sqlite3_free(errMsg)
            throw MediaPipelineNativeError.storageError("SQLite exec failed (\(rc)): \(msg)")
        }
    }

    private func prepare(_ sql: String) throws -> OpaquePointer {
        guard let db else {
            throw MediaPipelineNativeError.storageError("Database not open")
        }
        var stmt: OpaquePointer?
        let rc = sqlite3_prepare_v2(db, sql, -1, &stmt, nil)
        guard rc == SQLITE_OK, let stmt else {
            let msg = String(cString: sqlite3_errmsg(db))
            throw MediaPipelineNativeError.storageError("SQLite prepare failed (\(rc)): \(msg)")
        }
        return stmt
    }

    private func stepDone(_ stmt: OpaquePointer) throws {
        let rc = sqlite3_step(stmt)
        if rc != SQLITE_DONE && rc != SQLITE_ROW {
            let msg = db.map { String(cString: sqlite3_errmsg($0)) } ?? "sqlite3_step failed (\(rc))"
            throw MediaPipelineNativeError.storageError("SQLite step failed (\(rc)): \(msg)")
        }
    }

    private func queryInt(_ sql: String) throws -> Int {
        let stmt = try prepare(sql)
        defer { sqlite3_finalize(stmt) }
        guard sqlite3_step(stmt) == SQLITE_ROW else { return 0 }
        return Int(sqlite3_column_int64(stmt, 0))
    }

    private func queryString(_ sql: String) throws -> String? {
        let stmt = try prepare(sql)
        defer { sqlite3_finalize(stmt) }
        guard sqlite3_step(stmt) == SQLITE_ROW else { return nil }
        return readText(stmt, index: 0)
    }

    private func bindText(_ stmt: OpaquePointer, _ index: Int32, _ value: String) {
        sqlite3_bind_text(stmt, index, value, -1, SQLITE_TRANSIENT)
    }

    private func bindOptionalText(_ stmt: OpaquePointer, _ index: Int32, _ value: String?) {
        if let value {
            bindText(stmt, index, value)
        } else {
            sqlite3_bind_null(stmt, index)
        }
    }

    private func bindOptionalInt64(_ stmt: OpaquePointer, _ index: Int32, _ value: Int64?) {
        if let value {
            sqlite3_bind_int64(stmt, index, value)
        } else {
            sqlite3_bind_null(stmt, index)
        }
    }

    private func bindValues(_ stmt: OpaquePointer, _ values: [SQLValue]) {
        for (idx, val) in values.enumerated() {
            let param = Int32(idx + 1)
            switch val {
            case .text(let s):
                bindText(stmt, param, s)
            case .int64(let n):
                sqlite3_bind_int64(stmt, param, n)
            case .null:
                sqlite3_bind_null(stmt, param)
            }
        }
    }

    private func readText(_ stmt: OpaquePointer, index: Int32) -> String? {
        guard sqlite3_column_type(stmt, index) != SQLITE_NULL,
              let cStr = sqlite3_column_text(stmt, index)
        else {
            return nil
        }
        return String(cString: cStr)
    }

    private func readOptionalInt64(_ stmt: OpaquePointer, index: Int32) -> Int64? {
        guard sqlite3_column_type(stmt, index) != SQLITE_NULL else {
            return nil
        }
        return sqlite3_column_int64(stmt, index)
    }

    // MARK: - JSON Helpers

    private func parseJSONObject(_ json: String) throws -> [String: Any] {
        guard let data = json.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data),
              let dict = obj as? [String: Any]
        else {
            throw MediaPipelineNativeError.storageError("Failed to parse JSON object")
        }
        return dict
    }

    private func serializeJSON(_ object: Any) throws -> String {
        let data = try JSONSerialization.data(withJSONObject: object)
        return String(decoding: data, as: UTF8.self)
    }

    private func readInt64Value(_ value: Any?) -> Int64? {
        if let n = value as? Int64 { return n }
        if let n = value as? Int { return Int64(n) }
        if let n = value as? Double { return Int64(n) }
        if let n = value as? NSNumber { return n.int64Value }
        return nil
    }
}
