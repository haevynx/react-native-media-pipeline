package com.mediapipeline

import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.DatabaseErrorHandler
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteDatabaseCorruptException
import android.database.sqlite.SQLiteException
import android.database.sqlite.SQLiteOpenHelper
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

data class StorageRecoveredEvent(
    val pipelineId: String,
    val reason: String,
    val backupPath: String?,
)

data class SQLiteDiagnostics(
    val journalMode: String,
    val foreignKeysEnabled: Boolean,
    val schemaVersion: Int,
    val tables: Set<String>,
)

class SQLiteStore(
    private val context: Context,
    private val dbName: String = DEFAULT_DB_NAME,
    private val onStorageRecovered: ((StorageRecoveredEvent) -> Unit)? = null,
) {
    private val lock = Any()
    private var helper: MediaPipelineSQLiteHelper? = null
    private var db: SQLiteDatabase? = null

    private fun resolveDatabaseFile(): File {
        val candidate = File(dbName)
        return if (candidate.isAbsolute) candidate else context.getDatabasePath(dbName)
    }

    fun close() {
        synchronized(lock) {
            try {
                db?.close()
            } catch (_: Exception) {
            }
            try {
                helper?.close()
            } catch (_: Exception) {
            }
            db = null
            helper = null
        }
    }

    fun initialize(pipelineId: String, @Suppress("UNUSED_PARAMETER") configJson: String) {
        synchronized(lock) {
            val dbFile = resolveDatabaseFile()
            dbFile.parentFile?.mkdirs()

            if (db == null || db?.isOpen != true) {
                openWithRecoveryLocked(pipelineId)
            } else if (!isDatabaseHealthyLocked(db!!)) {
                recoverCorruptDatabaseLocked(pipelineId, "PRAGMA quick_check failed")
            }

            runMigrationsLocked(db!!)
        }
    }

    private fun openWithRecoveryLocked(pipelineId: String) {
        try {
            val opened = openRawDatabaseLocked()
            if (!isDatabaseHealthyLocked(opened)) {
                recoverCorruptDatabaseLocked(pipelineId, "PRAGMA quick_check failed")
            }
        } catch (e: SQLiteDatabaseCorruptException) {
            recoverCorruptDatabaseLocked(pipelineId, e.message ?: "Database corrupt")
        } catch (e: SQLiteException) {
            val msg = e.message ?: ""
            if (isCorruptionMessage(msg)) {
                recoverCorruptDatabaseLocked(pipelineId, msg)
            } else {
                throw MediaPipelineNativeException.storageError("Failed to open SQLite database: $msg", e)
            }
        }
    }

    private fun openRawDatabaseLocked(): SQLiteDatabase {
        // Custom no-op error handler prevents Android from silently deleting a corrupt DB
        // before we quarantine it to `.corrupt.<timestamp>`.
        val noOpErrorHandler = DatabaseErrorHandler { _ -> }
        val newHelper = MediaPipelineSQLiteHelper(context, dbName, noOpErrorHandler)
        val opened = newHelper.writableDatabase
        // Ensure pragmas are applied even on existing databases
        opened.rawQuery("PRAGMA journal_mode = WAL;", null).use { it.moveToFirst() }
        opened.execSQL("PRAGMA foreign_keys = ON;")
        helper = newHelper
        db = opened
        return opened
    }

    private fun isDatabaseHealthyLocked(database: SQLiteDatabase): Boolean {
        return try {
            val rows = mutableListOf<String>()
            database.rawQuery("PRAGMA quick_check;", null).use { cursor ->
                while (cursor.moveToNext()) {
                    rows.add(cursor.getString(0).lowercase())
                }
            }
            rows.size == 1 && rows[0] == "ok"
        } catch (_: Exception) {
            false
        }
    }

    private fun isCorruptionMessage(message: String): Boolean {
        val lower = message.lowercase()
        return lower.contains("not a database") ||
            lower.contains("malformed") ||
            lower.contains("corrupt") ||
            lower.contains("quick_check") ||
            lower.contains("file is encrypted")
    }

    private fun recoverCorruptDatabaseLocked(pipelineId: String, reason: String) {
        close()

        val dbFile = resolveDatabaseFile()
        val timestamp = System.currentTimeMillis()
        var backupPath: String? = null

        if (dbFile.exists()) {
            val backupFile = File("${dbFile.absolutePath}.corrupt.$timestamp")
            if (dbFile.renameTo(backupFile)) {
                backupPath = backupFile.absolutePath
            } else {
                // Fallback: copy then delete
                try {
                    dbFile.copyTo(backupFile, overwrite = true)
                    dbFile.delete()
                    backupPath = backupFile.absolutePath
                } catch (_: Exception) {
                    dbFile.delete()
                }
            }
        }

        // Remove stale WAL/SHM/journal sidecar files
        for (suffix in listOf("-wal", "-shm", "-journal")) {
            val sidecar = File(dbFile.absolutePath + suffix)
            if (sidecar.exists()) {
                sidecar.delete()
            }
        }

        val freshDb = openRawDatabaseLocked()
        runMigrationsLocked(freshDb)

        onStorageRecovered?.invoke(
            StorageRecoveredEvent(
                pipelineId = pipelineId,
                reason = reason,
                backupPath = backupPath,
            ),
        )
    }

    private fun runMigrationsLocked(database: SQLiteDatabase) {
        database.beginTransaction()
        try {
            database.execSQL(
                """
                CREATE TABLE IF NOT EXISTS schema_migrations (
                    version INTEGER PRIMARY KEY,
                    applied_at INTEGER NOT NULL
                );
                """.trimIndent(),
            )

            val currentVersion = queryLongLocked(
                database,
                "SELECT COALESCE(MAX(version), 0) FROM schema_migrations;",
            )
            if (currentVersion < 1L) {
                database.execSQL(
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
                    """.trimIndent(),
                )

                database.execSQL(
                    """
                    CREATE INDEX IF NOT EXISTS idx_media_jobs_pipeline_status
                    ON media_jobs (pipeline_id, status, priority DESC, created_at ASC);
                    """.trimIndent(),
                )

                database.execSQL(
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
                    """.trimIndent(),
                )

                database.execSQL(
                    """
                    CREATE INDEX IF NOT EXISTS idx_media_transfers_pipeline_job
                    ON media_transfers (pipeline_id, job_id, updated_at DESC);
                    """.trimIndent(),
                )

                database.execSQL(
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
                    """.trimIndent(),
                )

                database.execSQL(
                    """
                    CREATE INDEX IF NOT EXISTS idx_media_attempts_pipeline_job
                    ON media_attempts (pipeline_id, job_id, attempt_number ASC);
                    """.trimIndent(),
                )

                val values = ContentValues().apply {
                    put("version", 1)
                    put("applied_at", System.currentTimeMillis())
                }
                database.insertWithOnConflict(
                    "schema_migrations",
                    null,
                    values,
                    SQLiteDatabase.CONFLICT_IGNORE,
                )
            }
            database.setTransactionSuccessful()
        } finally {
            database.endTransaction()
        }
    }

    fun inspectDatabaseDiagnostics(): SQLiteDiagnostics {
        synchronized(lock) {
            val database = ensureOpenLocked()
            val journalMode = queryStringLocked(database, "PRAGMA journal_mode;") ?: ""
            val foreignKeys = queryLongLocked(database, "PRAGMA foreign_keys;") == 1L
            val schemaVersion = queryLongLocked(
                database,
                "SELECT COALESCE(MAX(version), 0) FROM schema_migrations;",
            ).toInt()

            val tables = mutableSetOf<String>()
            database.rawQuery("SELECT name FROM sqlite_master WHERE type='table';", null).use { cursor ->
                while (cursor.moveToNext()) {
                    tables.add(cursor.getString(0))
                }
            }
            return SQLiteDiagnostics(
                journalMode = journalMode,
                foreignKeysEnabled = foreignKeys,
                schemaVersion = schemaVersion,
                tables = tables,
            )
        }
    }

    // MARK: - Jobs CRUD

    fun insertJobIfAbsent(pipelineId: String, jobJson: String): String {
        synchronized(lock) {
            val database = ensureOpenLocked()
            val obj = parseJsonObject(jobJson, "MediaJob")

            val id = obj.optString("id", "").takeIf { it.isNotEmpty() }
                ?: throw MediaPipelineNativeException.storageError("Invalid MediaJob JSON: missing id")
            val status = obj.optString("status", "").takeIf { it.isNotEmpty() }
                ?: throw MediaPipelineNativeException.storageError("Invalid MediaJob JSON: missing status")
            val source = obj.optJSONObject("source")
                ?: throw MediaPipelineNativeException.storageError("Invalid MediaJob JSON: missing source")
            val sourceUri = source.optString("uri", "").takeIf { it.isNotEmpty() }
                ?: throw MediaPipelineNativeException.storageError("Invalid MediaJob JSON: missing source.uri")
            val fileName = source.optString("fileName", "").takeIf { it.isNotEmpty() }
                ?: throw MediaPipelineNativeException.storageError("Invalid MediaJob JSON: missing source.fileName")
            val mimeType = source.optString("mimeType", "").takeIf { it.isNotEmpty() }
                ?: throw MediaPipelineNativeException.storageError("Invalid MediaJob JSON: missing source.mimeType")
            val destination = obj.optJSONObject("destination")
                ?: throw MediaPipelineNativeException.storageError("Invalid MediaJob JSON: missing destination")

            val createdAt = obj.optLongOrNull("createdAt")
                ?: throw MediaPipelineNativeException.storageError("Invalid MediaJob JSON: missing createdAt")
            val updatedAt = obj.optLongOrNull("updatedAt")
                ?: throw MediaPipelineNativeException.storageError("Invalid MediaJob JSON: missing updatedAt")

            val values = ContentValues().apply {
                put("id", id)
                put("pipeline_id", pipelineId)
                put("status", status)
                put("priority", obj.optLong("priority", 0L))
                put("source_uri", sourceUri)
                putNullableString("working_uri", obj.optStringOrNull("workingUri"))
                put("file_name", fileName)
                put("mime_type", mimeType)
                putNullableLong("source_size_bytes", source.optLongOrNull("sizeBytes"))
                putNullableLong("prepared_size_bytes", obj.optLongOrNull("preparedSizeBytes"))
                put("destination_json", destination.toString())
                putNullableString(
                    "metadata_json",
                    if (obj.has("metadata") && !obj.isNull("metadata")) obj.get("metadata").toString() else null,
                )
                put("attempt_count", obj.optLong("attemptCount", 0L))
                putNullableLong("next_attempt_at", obj.optLongOrNull("nextAttemptAt"))
                putNullableString("last_error_code", obj.optStringOrNull("lastErrorCode"))
                putNullableString("last_error_message_safe", obj.optStringOrNull("lastErrorMessageSafe"))
                put("created_at", createdAt)
                put("updated_at", updatedAt)
            }

            var inserted = false
            lateinit var finalJob: JSONObject

            database.beginTransaction()
            try {
                val rowId = database.insertWithOnConflict(
                    "media_jobs",
                    null,
                    values,
                    SQLiteDatabase.CONFLICT_IGNORE,
                )
                inserted = rowId != -1L
                finalJob = fetchJobJsonLocked(database, pipelineId, id)
                    ?: throw MediaPipelineNativeException.storageError(
                        "Failed to read back inserted/existing job",
                    )
                database.setTransactionSuccessful()
            } finally {
                database.endTransaction()
            }

            return JSONObject().apply {
                put("inserted", inserted)
                put("job", finalJob)
            }.toString()
        }
    }

    fun updateJobStatus(pipelineId: String, updateJson: String): String? {
        synchronized(lock) {
            val database = ensureOpenLocked()
            val obj = parseJsonObject(updateJson, "JobStatusUpdate")

            val id = obj.optString("id", "").takeIf { it.isNotEmpty() }
                ?: throw MediaPipelineNativeException.storageError("Invalid JobStatusUpdate JSON: missing id")
            val status = obj.optString("status", "").takeIf { it.isNotEmpty() }
                ?: throw MediaPipelineNativeException.storageError("Invalid JobStatusUpdate JSON: missing status")
            val updatedAt = obj.optLongOrNull("updatedAt")
                ?: throw MediaPipelineNativeException.storageError("Invalid JobStatusUpdate JSON: missing updatedAt")

            var updatedJob: JSONObject? = null
            database.beginTransaction()
            try {
                if (fetchJobJsonLocked(database, pipelineId, id) == null) {
                    database.setTransactionSuccessful()
                    return null
                }

                val values = ContentValues().apply {
                    put("status", status)
                    put("updated_at", updatedAt)

                    if (obj.has("workingUri")) {
                        putNullableString("working_uri", obj.optStringOrNull("workingUri"))
                    }
                    obj.optLongOrNull("preparedSizeBytes")?.let {
                        put("prepared_size_bytes", it)
                    }
                    obj.optLongOrNull("attemptCount")?.let {
                        put("attempt_count", it)
                    }
                    if (obj.has("nextAttemptAt")) {
                        putNullableLong("next_attempt_at", obj.optLongOrNull("nextAttemptAt"))
                    }
                    if (obj.has("lastErrorCode")) {
                        putNullableString("last_error_code", obj.optStringOrNull("lastErrorCode"))
                    }
                    if (obj.has("lastErrorMessageSafe")) {
                        putNullableString("last_error_message_safe", obj.optStringOrNull("lastErrorMessageSafe"))
                    }
                }

                database.update(
                    "media_jobs",
                    values,
                    "pipeline_id = ? AND id = ?",
                    arrayOf(pipelineId, id),
                )

                updatedJob = fetchJobJsonLocked(database, pipelineId, id)
                database.setTransactionSuccessful()
            } finally {
                database.endTransaction()
            }

            return updatedJob?.toString()
        }
    }

    fun getJob(pipelineId: String, id: String): String? {
        synchronized(lock) {
            val database = ensureOpenLocked()
            return fetchJobJsonLocked(database, pipelineId, id)?.toString()
        }
    }

    fun listJobs(pipelineId: String, filterJson: String): String {
        synchronized(lock) {
            val database = ensureOpenLocked()
            val filter = if (filterJson.isBlank()) JSONObject() else parseJsonObject(filterJson, "ListJobsFilter")

            val whereClauses = mutableListOf("pipeline_id = ?")
            val args = mutableListOf(pipelineId)

            val statusesArray = filter.optJSONArray("statuses")
            if (statusesArray != null && statusesArray.length() > 0) {
                val placeholders = mutableListOf<String>()
                for (i in 0 until statusesArray.length()) {
                    placeholders.add("?")
                    args.add(statusesArray.getString(i))
                }
                whereClauses.add("status IN (${placeholders.joinToString(",")})")
            }

            val limit = filter.optLongOrNull("limit")
            val offset = filter.optLongOrNull("offset")
            val sql = buildString {
                append("SELECT $JOB_SELECT_COLUMNS FROM media_jobs WHERE ")
                append(whereClauses.joinToString(" AND "))
                append(" ORDER BY priority DESC, created_at ASC")
                if (limit != null) {
                    append(" LIMIT ?")
                    args.add(limit.toString())
                    if (offset != null) {
                        append(" OFFSET ?")
                        args.add(offset.toString())
                    }
                } else if (offset != null) {
                    append(" LIMIT -1 OFFSET ?")
                    args.add(offset.toString())
                }
                append(";")
            }

            val result = JSONArray()
            database.rawQuery(sql, args.toTypedArray()).use { cursor ->
                while (cursor.moveToNext()) {
                    result.put(cursorToJobJson(cursor))
                }
            }
            return result.toString()
        }
    }

    fun deleteJobs(pipelineId: String, ids: List<String>) {
        if (ids.isEmpty()) return
        synchronized(lock) {
            val database = ensureOpenLocked()
            database.beginTransaction()
            try {
                val placeholders = ids.joinToString(",") { "?" }
                val args = arrayOf(pipelineId, *ids.toTypedArray())
                database.delete(
                    "media_jobs",
                    "pipeline_id = ? AND id IN ($placeholders)",
                    args,
                )
                database.setTransactionSuccessful()
            } finally {
                database.endTransaction()
            }
        }
    }

    // MARK: - Transfers CRUD

    fun upsertTransfer(pipelineId: String, transferJson: String) {
        synchronized(lock) {
            val database = ensureOpenLocked()
            val obj = parseJsonObject(transferJson, "MediaTransferRecord")

            val id = obj.optString("id", "").takeIf { it.isNotEmpty() }
                ?: throw MediaPipelineNativeException.storageError("Invalid MediaTransferRecord JSON: missing id")
            val jobId = obj.optString("jobId", "").takeIf { it.isNotEmpty() }
                ?: throw MediaPipelineNativeException.storageError("Invalid MediaTransferRecord JSON: missing jobId")
            val platform = obj.optString("platform", "android")
            val nativeTaskId = obj.optString("nativeTaskId", "").takeIf { it.isNotEmpty() }
                ?: throw MediaPipelineNativeException.storageError("Invalid MediaTransferRecord JSON: missing nativeTaskId")
            val nativeStatus = obj.optString("nativeStatus", "").takeIf { it.isNotEmpty() }
                ?: throw MediaPipelineNativeException.storageError("Invalid MediaTransferRecord JSON: missing nativeStatus")
            val bytesSent = obj.optLong("bytesSent", 0L)
            val totalBytes = obj.optLong("totalBytes", 0L)
            val httpStatus = obj.optLongOrNull("httpStatus")
            val responseHeadersSafe = if (obj.has("responseHeadersSafe") && !obj.isNull("responseHeadersSafe")) {
                obj.get("responseHeadersSafe").toString()
            } else {
                null
            }
            val responseBodySafe = obj.optStringOrNull("responseBodySafe")
            val errorCode = obj.optStringOrNull("errorCode")
            val errorMessageSafe = obj.optStringOrNull("errorMessageSafe")
            val createdAt = obj.optLongOrNull("createdAt") ?: System.currentTimeMillis()
            val updatedAt = obj.optLongOrNull("updatedAt") ?: createdAt

            database.beginTransaction()
            try {
                database.execSQL(
                    """
                    INSERT INTO media_transfers (
                        id, pipeline_id, job_id, platform, native_task_id, native_status,
                        bytes_sent, total_bytes, http_status,
                        response_headers_safe, response_body_safe,
                        error_code, error_message_safe,
                        created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(pipeline_id, id) DO UPDATE SET
                        job_id = excluded.job_id,
                        platform = excluded.platform,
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
                    """.trimIndent(),
                    arrayOf<Any?>(
                        id,
                        pipelineId,
                        jobId,
                        platform,
                        nativeTaskId,
                        nativeStatus,
                        bytesSent,
                        totalBytes,
                        httpStatus,
                        responseHeadersSafe,
                        responseBodySafe,
                        errorCode,
                        errorMessageSafe,
                        createdAt,
                        updatedAt,
                    ),
                )
                database.setTransactionSuccessful()
            } finally {
                database.endTransaction()
            }
        }
    }

    fun getLatestTransferForJob(pipelineId: String, jobId: String): String? {
        synchronized(lock) {
            val database = ensureOpenLocked()
            val sql = """
                SELECT $TRANSFER_SELECT_COLUMNS
                FROM media_transfers
                WHERE pipeline_id = ? AND job_id = ?
                ORDER BY updated_at DESC, created_at DESC
                LIMIT 1;
            """.trimIndent()
            database.rawQuery(sql, arrayOf(pipelineId, jobId)).use { cursor ->
                return if (cursor.moveToFirst()) cursorToTransferJson(cursor).toString() else null
            }
        }
    }

    fun listTransfersForPipeline(pipelineId: String): String {
        synchronized(lock) {
            val database = ensureOpenLocked()
            val sql = """
                SELECT $TRANSFER_SELECT_COLUMNS
                FROM media_transfers
                WHERE pipeline_id = ?
                ORDER BY updated_at DESC, created_at DESC;
            """.trimIndent()
            val result = JSONArray()
            database.rawQuery(sql, arrayOf(pipelineId)).use { cursor ->
                while (cursor.moveToNext()) {
                    result.put(cursorToTransferJson(cursor))
                }
            }
            return result.toString()
        }
    }

    /**
     * Native helper called by HttpTransferEngine to persist throttled progress directly to SQLite.
     */
    fun updateTransferProgress(
        pipelineId: String,
        nativeTaskId: String,
        bytesSent: Long,
        totalBytes: Long,
        updatedAt: Long,
    ) {
        synchronized(lock) {
            val database = db ?: return
            if (!database.isOpen) return
            val values = ContentValues().apply {
                put("bytes_sent", bytesSent)
                put("total_bytes", totalBytes)
                put("updated_at", updatedAt)
            }
            database.update(
                "media_transfers",
                values,
                "pipeline_id = ? AND native_task_id = ?",
                arrayOf(pipelineId, nativeTaskId),
            )
        }
    }

    /**
     * Native helper called by HttpTransferEngine to persist initial or terminal transfer state directly to SQLite.
     */
    fun upsertNativeTransferState(
        pipelineId: String,
        jobId: String,
        nativeTaskId: String,
        nativeStatus: String,
        bytesSent: Long,
        totalBytes: Long,
        httpStatus: Int?,
        responseHeadersSafeJson: String?,
        responseBodySafe: String?,
        errorCode: String?,
        errorMessageSafe: String?,
        nowMs: Long,
    ) {
        synchronized(lock) {
            val database = db ?: return
            if (!database.isOpen) return

            database.beginTransaction()
            try {
                val updateValues = ContentValues().apply {
                    put("native_status", nativeStatus)
                    put("bytes_sent", bytesSent)
                    put("total_bytes", totalBytes)
                    if (httpStatus != null) put("http_status", httpStatus)
                    if (responseHeadersSafeJson != null) put("response_headers_safe", responseHeadersSafeJson)
                    if (responseBodySafe != null) put("response_body_safe", responseBodySafe)
                    if (errorCode != null) put("error_code", errorCode)
                    if (errorMessageSafe != null) put("error_message_safe", errorMessageSafe)
                    put("updated_at", nowMs)
                }
                val updated = database.update(
                    "media_transfers",
                    updateValues,
                    "pipeline_id = ? AND native_task_id = ?",
                    arrayOf(pipelineId, nativeTaskId),
                )
                if (updated > 0) {
                    database.setTransactionSuccessful()
                    return
                }

                // Only insert if parent job exists (respects composite FK cleanly)
                if (fetchJobJsonLocked(database, pipelineId, jobId) == null) {
                    database.setTransactionSuccessful()
                    return
                }

                val insertValues = ContentValues().apply {
                    put("id", nativeTaskId)
                    put("pipeline_id", pipelineId)
                    put("job_id", jobId)
                    put("platform", "android")
                    put("native_task_id", nativeTaskId)
                    put("native_status", nativeStatus)
                    put("bytes_sent", bytesSent)
                    put("total_bytes", totalBytes)
                    putNullableInt("http_status", httpStatus)
                    putNullableString("response_headers_safe", responseHeadersSafeJson)
                    putNullableString("response_body_safe", responseBodySafe)
                    putNullableString("error_code", errorCode)
                    putNullableString("error_message_safe", errorMessageSafe)
                    put("created_at", nowMs)
                    put("updated_at", nowMs)
                }
                database.insertWithOnConflict(
                    "media_transfers",
                    null,
                    insertValues,
                    SQLiteDatabase.CONFLICT_REPLACE,
                )
                database.setTransactionSuccessful()
            } finally {
                database.endTransaction()
            }
        }
    }

    // MARK: - Attempts CRUD

    fun recordAttempt(pipelineId: String, attemptJson: String) {
        synchronized(lock) {
            val database = ensureOpenLocked()
            val obj = parseJsonObject(attemptJson, "MediaAttemptRecord")

            val id = obj.optString("id", "").takeIf { it.isNotEmpty() }
                ?: throw MediaPipelineNativeException.storageError("Invalid MediaAttemptRecord JSON: missing id")
            val jobId = obj.optString("jobId", "").takeIf { it.isNotEmpty() }
                ?: throw MediaPipelineNativeException.storageError("Invalid MediaAttemptRecord JSON: missing jobId")
            val attemptNumber = obj.optLongOrNull("attemptNumber")
                ?: throw MediaPipelineNativeException.storageError("Invalid MediaAttemptRecord JSON: missing attemptNumber")
            val startedAt = obj.optLongOrNull("startedAt")
                ?: throw MediaPipelineNativeException.storageError("Invalid MediaAttemptRecord JSON: missing startedAt")

            val finishedAt = obj.optLongOrNull("finishedAt")
            val outcome = obj.optStringOrNull("outcome")
            val errorCode = obj.optStringOrNull("errorCode")
            val httpStatus = obj.optLongOrNull("httpStatus")

            database.beginTransaction()
            try {
                database.execSQL(
                    """
                    INSERT INTO media_attempts (
                        id, pipeline_id, job_id, attempt_number,
                        started_at, finished_at, outcome, error_code, http_status
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(pipeline_id, id) DO UPDATE SET
                        finished_at = excluded.finished_at,
                        outcome = excluded.outcome,
                        error_code = excluded.error_code,
                        http_status = excluded.http_status;
                    """.trimIndent(),
                    arrayOf<Any?>(
                        id,
                        pipelineId,
                        jobId,
                        attemptNumber,
                        startedAt,
                        finishedAt,
                        outcome,
                        errorCode,
                        httpStatus,
                    ),
                )
                database.setTransactionSuccessful()
            } finally {
                database.endTransaction()
            }
        }
    }

    fun listAttemptsForJob(pipelineId: String, jobId: String): String {
        synchronized(lock) {
            val database = ensureOpenLocked()
            val sql = """
                SELECT id, pipeline_id, job_id, attempt_number, started_at, finished_at, outcome, error_code, http_status
                FROM media_attempts
                WHERE pipeline_id = ? AND job_id = ?
                ORDER BY attempt_number ASC, started_at ASC;
            """.trimIndent()
            val result = JSONArray()
            database.rawQuery(sql, arrayOf(pipelineId, jobId)).use { cursor ->
                while (cursor.moveToNext()) {
                    val row = JSONObject().apply {
                        put("id", cursor.getString(0))
                        put("pipelineId", cursor.getString(1))
                        put("jobId", cursor.getString(2))
                        put("attemptNumber", cursor.getInt(3))
                        put("startedAt", cursor.getLong(4))
                        if (!cursor.isNull(5)) put("finishedAt", cursor.getLong(5))
                        if (!cursor.isNull(6)) put("outcome", cursor.getString(6))
                        if (!cursor.isNull(7)) put("errorCode", cursor.getString(7))
                        if (!cursor.isNull(8)) put("httpStatus", cursor.getInt(8))
                    }
                    result.put(row)
                }
            }
            return result.toString()
        }
    }

    // MARK: - Retention Pruning

    fun prune(pipelineId: String, retentionJson: String, nowMs: Long): Int {
        synchronized(lock) {
            val database = ensureOpenLocked()
            val obj = parseJsonObject(retentionJson, "RetentionPolicy")
            val completedTtlMs = obj.optLongOrNull("completedTtlMs") ?: DEFAULT_COMPLETED_TTL_MS
            val maxCompletedJobs = (obj.optLongOrNull("maxCompletedJobs") ?: DEFAULT_MAX_COMPLETED_JOBS)
                .coerceAtLeast(0L)
            val cutoff = nowMs - completedTtlMs

            var totalDeleted = 0
            database.beginTransaction()
            try {
                // 1. Delete completed jobs older than TTL
                totalDeleted += database.delete(
                    "media_jobs",
                    "pipeline_id = ? AND status = 'completed' AND updated_at < ?",
                    arrayOf(pipelineId, cutoff.toString()),
                )

                // 2. Delete completed jobs exceeding maxCompletedJobs
                val idsToDelete = mutableListOf<String>()
                database.rawQuery(
                    """
                    SELECT id FROM media_jobs
                    WHERE pipeline_id = ? AND status = 'completed'
                    ORDER BY updated_at DESC, created_at DESC
                    LIMIT -1 OFFSET ?;
                    """.trimIndent(),
                    arrayOf(pipelineId, maxCompletedJobs.toString()),
                ).use { cursor ->
                    while (cursor.moveToNext()) {
                        idsToDelete.add(cursor.getString(0))
                    }
                }
                if (idsToDelete.isNotEmpty()) {
                    val placeholders = idsToDelete.joinToString(",") { "?" }
                    val args = arrayOf(pipelineId, *idsToDelete.toTypedArray())
                    totalDeleted += database.delete(
                        "media_jobs",
                        "pipeline_id = ? AND id IN ($placeholders)",
                        args,
                    )
                }

                database.setTransactionSuccessful()
            } finally {
                database.endTransaction()
            }
            return totalDeleted
        }
    }

    // MARK: - Helpers

    private fun ensureOpenLocked(): SQLiteDatabase {
        return db?.takeIf { it.isOpen }
            ?: throw MediaPipelineNativeException.storageError(
                "SQLiteStore is not initialized; call initialize() first",
            )
    }

    private fun fetchJobJsonLocked(
        database: SQLiteDatabase,
        pipelineId: String,
        id: String,
    ): JSONObject? {
        val sql = "SELECT $JOB_SELECT_COLUMNS FROM media_jobs WHERE pipeline_id = ? AND id = ? LIMIT 1;"
        database.rawQuery(sql, arrayOf(pipelineId, id)).use { cursor ->
            return if (cursor.moveToFirst()) cursorToJobJson(cursor) else null
        }
    }

    private fun cursorToJobJson(cursor: Cursor): JSONObject {
        val source = JSONObject().apply {
            put("uri", cursor.getString(4))
            put("fileName", cursor.getString(6))
            put("mimeType", cursor.getString(7))
            if (!cursor.isNull(8)) put("sizeBytes", cursor.getLong(8))
        }
        val destination = try {
            JSONObject(cursor.getString(10))
        } catch (_: Exception) {
            JSONObject()
        }

        return JSONObject().apply {
            put("id", cursor.getString(0))
            put("pipelineId", cursor.getString(1))
            put("status", cursor.getString(2))
            put("priority", cursor.getInt(3))
            put("source", source)
            if (!cursor.isNull(5)) put("workingUri", cursor.getString(5))
            if (!cursor.isNull(9)) put("preparedSizeBytes", cursor.getLong(9))
            put("destination", destination)
            if (!cursor.isNull(11)) {
                val metaRaw = cursor.getString(11)
                try {
                    put("metadata", JSONObject(metaRaw))
                } catch (_: Exception) {
                }
            }
            put("attemptCount", cursor.getInt(12))
            if (!cursor.isNull(13)) put("nextAttemptAt", cursor.getLong(13))
            if (!cursor.isNull(14)) put("lastErrorCode", cursor.getString(14))
            if (!cursor.isNull(15)) put("lastErrorMessageSafe", cursor.getString(15))
            put("createdAt", cursor.getLong(16))
            put("updatedAt", cursor.getLong(17))
        }
    }

    private fun cursorToTransferJson(cursor: Cursor): JSONObject {
        return JSONObject().apply {
            put("id", cursor.getString(0))
            put("pipelineId", cursor.getString(1))
            put("jobId", cursor.getString(2))
            put("platform", cursor.getString(3))
            put("nativeTaskId", cursor.getString(4))
            put("nativeStatus", cursor.getString(5))
            put("bytesSent", cursor.getLong(6))
            put("totalBytes", cursor.getLong(7))
            if (!cursor.isNull(8)) put("httpStatus", cursor.getInt(8))
            if (!cursor.isNull(9)) {
                val headersRaw = cursor.getString(9)
                try {
                    put("responseHeadersSafe", JSONObject(headersRaw))
                } catch (_: Exception) {
                }
            }
            if (!cursor.isNull(10)) put("responseBodySafe", cursor.getString(10))
            if (!cursor.isNull(11)) put("errorCode", cursor.getString(11))
            if (!cursor.isNull(12)) put("errorMessageSafe", cursor.getString(12))
            put("createdAt", cursor.getLong(13))
            put("updatedAt", cursor.getLong(14))
        }
    }

    private fun queryLongLocked(database: SQLiteDatabase, sql: String): Long {
        database.rawQuery(sql, null).use { cursor ->
            return if (cursor.moveToFirst()) cursor.getLong(0) else 0L
        }
    }

    private fun queryStringLocked(database: SQLiteDatabase, sql: String): String? {
        database.rawQuery(sql, null).use { cursor ->
            return if (cursor.moveToFirst() && !cursor.isNull(0)) cursor.getString(0) else null
        }
    }

    private fun parseJsonObject(raw: String, label: String): JSONObject {
        return try {
            JSONObject(raw)
        } catch (e: Exception) {
            throw MediaPipelineNativeException.storageError("Invalid $label JSON payload", e)
        }
    }

    private class MediaPipelineSQLiteHelper(
        context: Context,
        name: String,
        errorHandler: DatabaseErrorHandler,
    ) : SQLiteOpenHelper(context, name, null, DB_VERSION, errorHandler) {

        override fun onConfigure(db: SQLiteDatabase) {
            super.onConfigure(db)
            db.enableWriteAheadLogging()
            db.setForeignKeyConstraintsEnabled(true)
        }

        override fun onCreate(db: SQLiteDatabase) {
            // Schema creation is handled explicitly by runMigrationsLocked
        }

        override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
            // Schema upgrades are handled explicitly by runMigrationsLocked
        }
    }

    companion object {
        private const val DEFAULT_DB_NAME = "media_pipeline.sqlite"
        private const val DB_VERSION = 1
        private const val DEFAULT_COMPLETED_TTL_MS = 7L * 24L * 60L * 60L * 1000L
        private const val DEFAULT_MAX_COMPLETED_JOBS = 500L

        private const val JOB_SELECT_COLUMNS = """
            id, pipeline_id, status, priority,
            source_uri, working_uri, file_name, mime_type,
            source_size_bytes, prepared_size_bytes,
            destination_json, metadata_json,
            attempt_count, next_attempt_at,
            last_error_code, last_error_message_safe,
            created_at, updated_at
        """

        private const val TRANSFER_SELECT_COLUMNS = """
            id, pipeline_id, job_id, platform, native_task_id, native_status,
            bytes_sent, total_bytes, http_status,
            response_headers_safe, response_body_safe,
            error_code, error_message_safe,
            created_at, updated_at
        """
    }
}

private fun ContentValues.putNullableString(key: String, value: String?) {
    if (value == null) putNull(key) else put(key, value)
}

private fun ContentValues.putNullableLong(key: String, value: Long?) {
    if (value == null) putNull(key) else put(key, value)
}

private fun ContentValues.putNullableInt(key: String, value: Int?) {
    if (value == null) putNull(key) else put(key, value)
}

private fun JSONObject.optStringOrNull(key: String): String? {
    return if (has(key) && !isNull(key)) optString(key) else null
}

private fun JSONObject.optLongOrNull(key: String): Long? {
    if (!has(key) || isNull(key)) return null
    val raw = opt(key)
    return when (raw) {
        is Number -> raw.toLong()
        is String -> raw.toLongOrNull()
        else -> null
    }
}
