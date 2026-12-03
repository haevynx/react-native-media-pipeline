package com.mediapipeline

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [24, 34])
class SQLiteStoreTest {

    private lateinit var context: Context
    private lateinit var dbFile: File
    private val recoveredEvents = mutableListOf<StorageRecoveredEvent>()
    private lateinit var store: SQLiteStore

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        dbFile = File(context.filesDir, "test_media_pipeline_${System.nanoTime()}.sqlite")
        recoveredEvents.clear()
        store = SQLiteStore(
            context = context,
            dbName = dbFile.absolutePath,
            onStorageRecovered = { event -> recoveredEvents.add(event) },
        )
    }

    @After
    fun tearDown() {
        store.close()
        dbFile.parentFile?.listFiles()?.forEach { file ->
            if (file.name.startsWith(dbFile.name)) {
                file.delete()
            }
        }
    }

    private fun makeJobJson(
        id: String,
        pipelineId: String,
        status: String = "queued",
        priority: Int = 0,
        createdAt: Long = 1000L,
        updatedAt: Long = 1000L,
    ): String {
        return JSONObject().apply {
            put("id", id)
            put("pipelineId", pipelineId)
            put("status", status)
            put("priority", priority)
            put(
                "source",
                JSONObject().apply {
                    put("uri", "file:///tmp/$id.jpg")
                    put("fileName", "$id.jpg")
                    put("mimeType", "image/jpeg")
                    put("sizeBytes", 1024L)
                },
            )
            put(
                "destination",
                JSONObject().apply {
                    put("url", "https://upload.example.com/files")
                    put("method", "POST")
                    put("uploadType", "multipart")
                },
            )
            put("attemptCount", 0)
            put("createdAt", createdAt)
            put("updatedAt", updatedAt)
        }.toString()
    }

    private fun makeTransferJson(
        id: String,
        pipelineId: String,
        jobId: String,
        nativeTaskId: String,
        nativeStatus: String = "running",
        bytesSent: Long = 0L,
        totalBytes: Long = 1024L,
        updatedAt: Long = 2000L,
    ): String {
        return JSONObject().apply {
            put("id", id)
            put("pipelineId", pipelineId)
            put("jobId", jobId)
            put("platform", "android")
            put("nativeTaskId", nativeTaskId)
            put("nativeStatus", nativeStatus)
            put("bytesSent", bytesSent)
            put("totalBytes", totalBytes)
            put("createdAt", 1500L)
            put("updatedAt", updatedAt)
        }.toString()
    }

    private fun makeAttemptJson(
        id: String,
        pipelineId: String,
        jobId: String,
        attemptNumber: Int,
        startedAt: Long = 1500L,
        finishedAt: Long? = 1600L,
        outcome: String? = "failed",
        errorCode: String? = "NETWORK_TIMEOUT",
        httpStatus: Int? = 504,
    ): String {
        return JSONObject().apply {
            put("id", id)
            put("pipelineId", pipelineId)
            put("jobId", jobId)
            put("attemptNumber", attemptNumber)
            put("startedAt", startedAt)
            if (finishedAt != null) put("finishedAt", finishedAt)
            if (outcome != null) put("outcome", outcome)
            if (errorCode != null) put("errorCode", errorCode)
            if (httpStatus != null) put("httpStatus", httpStatus)
        }.toString()
    }

    @Test
    fun testMigrationsCreateV1TablesWithWALAndForeignKeys() {
        store.initialize("default", "{}")

        val diagnostics = store.inspectDatabaseDiagnostics()
        assertEquals("wal", diagnostics.journalMode.lowercase())
        assertTrue("Expected foreign_keys=ON", diagnostics.foreignKeysEnabled)
        assertEquals(1, diagnostics.schemaVersion)
        assertTrue(diagnostics.tables.contains("schema_migrations"))
        assertTrue(diagnostics.tables.contains("media_jobs"))
        assertTrue(diagnostics.tables.contains("media_transfers"))
        assertTrue(diagnostics.tables.contains("media_attempts"))
        assertTrue(recoveredEvents.isEmpty())
    }

    @Test
    fun testInsertJobIfAbsentIsIdempotentPerPipelineId() {
        store.initialize("pipe-1", "{}")

        val firstRaw = store.insertJobIfAbsent("pipe-1", makeJobJson("job-1", "pipe-1", status = "queued"))
        val first = JSONObject(firstRaw)
        assertTrue(first.getBoolean("inserted"))
        assertEquals("job-1", first.getJSONObject("job").getString("id"))
        assertEquals("queued", first.getJSONObject("job").getString("status"))

        // Second insert with same (pipelineId, id) must NOT overwrite existing row
        val secondRaw = store.insertJobIfAbsent("pipe-1", makeJobJson("job-1", "pipe-1", status = "failed"))
        val second = JSONObject(secondRaw)
        assertFalse(second.getBoolean("inserted"))
        assertEquals("queued", second.getJSONObject("job").getString("status"))

        // Same job id in a DIFFERENT pipeline MUST succeed independently
        val otherPipelineRaw = store.insertJobIfAbsent("pipe-2", makeJobJson("job-1", "pipe-2", status = "ready"))
        val otherPipeline = JSONObject(otherPipelineRaw)
        assertTrue(otherPipeline.getBoolean("inserted"))
        assertEquals("pipe-2", otherPipeline.getJSONObject("job").getString("pipelineId"))
        assertEquals("ready", otherPipeline.getJSONObject("job").getString("status"))
    }

    @Test
    fun testCorruptionRecoveryQuarantinesFileAndRecreatesDB() {
        // Write garbage bytes to simulate a corrupted SQLite file
        dbFile.parentFile?.mkdirs()
        dbFile.writeBytes("THIS_IS_NOT_A_VALID_SQLITE_DATABASE_HEADER_1234567890".toByteArray())
        assertTrue(dbFile.exists())

        store.initialize("recovery-pipe", "{}")

        assertEquals(1, recoveredEvents.size)
        val event = recoveredEvents[0]
        assertEquals("recovery-pipe", event.pipelineId)
        assertNotNull(event.backupPath)
        assertTrue(
            "Expected backup path to contain .corrupt.",
            event.backupPath!!.contains(".corrupt."),
        )
        assertTrue("Quarantined backup file must exist", File(event.backupPath!!).exists())

        // Recreated DB must be healthy and usable
        val diagnostics = store.inspectDatabaseDiagnostics()
        assertEquals("wal", diagnostics.journalMode.lowercase())
        assertTrue(diagnostics.foreignKeysEnabled)
        assertEquals(1, diagnostics.schemaVersion)

        val insertResult = JSONObject(
            store.insertJobIfAbsent("recovery-pipe", makeJobJson("job-after-recovery", "recovery-pipe")),
        )
        assertTrue(insertResult.getBoolean("inserted"))
    }

    @Test
    fun testPipelineIsolationPreventsCrossPipelineQueries() {
        store.initialize("pipeline-a", "{}")
        store.initialize("pipeline-b", "{}")

        // Insert colliding job IDs, transfer IDs, and attempt IDs across both pipelines
        store.insertJobIfAbsent("pipeline-a", makeJobJson("shared-job", "pipeline-a", status = "queued", priority = 10, createdAt = 100L))
        store.insertJobIfAbsent("pipeline-b", makeJobJson("shared-job", "pipeline-b", status = "completed", priority = 1, createdAt = 200L))

        store.upsertTransfer(
            "pipeline-a",
            makeTransferJson("shared-transfer", "pipeline-a", "shared-job", "task-a", nativeStatus = "running", bytesSent = 100L, updatedAt = 3000L),
        )
        store.upsertTransfer(
            "pipeline-b",
            makeTransferJson("shared-transfer", "pipeline-b", "shared-job", "task-b", nativeStatus = "completed", bytesSent = 1024L, updatedAt = 4000L),
        )

        store.recordAttempt(
            "pipeline-a",
            makeAttemptJson("shared-attempt", "pipeline-a", "shared-job", attemptNumber = 1, outcome = "failed", errorCode = "NETWORK_TIMEOUT", httpStatus = 504),
        )
        store.recordAttempt(
            "pipeline-b",
            makeAttemptJson("shared-attempt", "pipeline-b", "shared-job", attemptNumber = 1, outcome = "completed", errorCode = null, httpStatus = 200),
        )

        // Verify jobs are isolated
        val jobA = JSONObject(store.getJob("pipeline-a", "shared-job")!!)
        val jobB = JSONObject(store.getJob("pipeline-b", "shared-job")!!)
        assertEquals("queued", jobA.getString("status"))
        assertEquals("completed", jobB.getString("status"))

        val listA = JSONArray(store.listJobs("pipeline-a", "{}"))
        val listB = JSONArray(store.listJobs("pipeline-b", "{}"))
        assertEquals(1, listA.length())
        assertEquals(1, listB.length())
        assertEquals("pipeline-a", listA.getJSONObject(0).getString("pipelineId"))
        assertEquals("pipeline-b", listB.getJSONObject(0).getString("pipelineId"))

        // Verify transfers with colliding IDs did NOT overwrite each other
        val transferA = JSONObject(store.getLatestTransferForJob("pipeline-a", "shared-job")!!)
        val transferB = JSONObject(store.getLatestTransferForJob("pipeline-b", "shared-job")!!)
        assertEquals("task-a", transferA.getString("nativeTaskId"))
        assertEquals("running", transferA.getString("nativeStatus"))
        assertEquals("task-b", transferB.getString("nativeTaskId"))
        assertEquals("completed", transferB.getString("nativeStatus"))

        val transfersA = JSONArray(store.listTransfersForPipeline("pipeline-a"))
        val transfersB = JSONArray(store.listTransfersForPipeline("pipeline-b"))
        assertEquals(1, transfersA.length())
        assertEquals(1, transfersB.length())
        assertEquals("task-a", transfersA.getJSONObject(0).getString("nativeTaskId"))
        assertEquals("task-b", transfersB.getJSONObject(0).getString("nativeTaskId"))

        // Verify attempts with colliding IDs did NOT overwrite each other
        val attemptsA = JSONArray(store.listAttemptsForJob("pipeline-a", "shared-job"))
        val attemptsB = JSONArray(store.listAttemptsForJob("pipeline-b", "shared-job"))
        assertEquals(1, attemptsA.length())
        assertEquals(1, attemptsB.length())
        assertEquals("failed", attemptsA.getJSONObject(0).getString("outcome"))
        assertEquals("completed", attemptsB.getJSONObject(0).getString("outcome"))

        // Deleting from pipeline-a must NOT affect pipeline-b (and must cascade only within pipeline-a)
        store.deleteJobs("pipeline-a", listOf("shared-job"))
        assertNull(store.getJob("pipeline-a", "shared-job"))
        assertNull(store.getLatestTransferForJob("pipeline-a", "shared-job"))
        assertEquals(0, JSONArray(store.listAttemptsForJob("pipeline-a", "shared-job")).length())

        assertNotNull(store.getJob("pipeline-b", "shared-job"))
        assertNotNull(store.getLatestTransferForJob("pipeline-b", "shared-job"))
        assertEquals(1, JSONArray(store.listAttemptsForJob("pipeline-b", "shared-job")).length())
    }

    @Test
    fun testUpdateJobStatusListFilteringAndRetentionPrune() {
        store.initialize("default", "{}")

        store.insertJobIfAbsent("default", makeJobJson("j1", "default", status = "queued", priority = 1, createdAt = 100L, updatedAt = 100L))
        store.insertJobIfAbsent("default", makeJobJson("j2", "default", status = "completed", priority = 5, createdAt = 200L, updatedAt = 200L))
        store.insertJobIfAbsent("default", makeJobJson("j3", "default", status = "completed", priority = 2, createdAt = 300L, updatedAt = 900L))
        store.insertJobIfAbsent("default", makeJobJson("j4", "default", status = "completed", priority = 3, createdAt = 400L, updatedAt = 950L))

        val updateJson = JSONObject().apply {
            put("id", "j1")
            put("status", "uploading")
            put("workingUri", "file:///data/user/0/app/files/media_pipeline/default/j1/j1.jpg")
            put("preparedSizeBytes", 2048L)
            put("attemptCount", 1)
            put("updatedAt", 1000L)
        }.toString()
        val updated = JSONObject(store.updateJobStatus("default", updateJson)!!)
        assertEquals("uploading", updated.getString("status"))
        assertEquals(2048L, updated.getLong("preparedSizeBytes"))
        assertEquals(1, updated.getInt("attemptCount"))

        // Filter by statuses
        val completedOnly = JSONArray(
            store.listJobs("default", """{"statuses":["completed"]}"""),
        )
        assertEquals(3, completedOnly.length())

        // Prune: TTL 500ms at nowMs=1000 deletes j2 (updatedAt=200 < 500); maxCompletedJobs=1 deletes j3 (keeping newest j4)
        val deleted = store.prune("default", """{"completedTtlMs":500,"maxCompletedJobs":1}""", 1000L)
        assertEquals(2, deleted)

        assertNotNull(store.getJob("default", "j1"))
        assertNull(store.getJob("default", "j2"))
        assertNull(store.getJob("default", "j3"))
        assertNotNull(store.getJob("default", "j4"))
    }
}
