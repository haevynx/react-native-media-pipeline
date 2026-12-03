package com.mediapipeline

import android.content.Context
import android.net.Uri
import androidx.test.core.app.ApplicationProvider
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.io.ByteArrayInputStream
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class HttpTransferEngineTest {

    private lateinit var context: Context
    private lateinit var dbFile: File
    private lateinit var store: SQLiteStore
    private lateinit var stager: FileStager
    private lateinit var server: MockWebServer

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        dbFile = File(context.filesDir, "test_http_engine_${System.nanoTime()}.sqlite")
        store = SQLiteStore(context = context, dbName = dbFile.absolutePath)
        store.initialize("default", "{}")
        stager = FileStager(context = context)
        server = MockWebServer()
        server.start()
    }

    @After
    fun tearDown() {
        server.shutdown()
        store.close()
        dbFile.parentFile?.listFiles()?.forEach { file ->
            if (file.name.startsWith(dbFile.name)) {
                file.delete()
            }
        }
        File(context.filesDir, "media_pipeline").deleteRecursively()
    }

    private fun seedJob(pipelineId: String, jobId: String) {
        val jobJson = JSONObject().apply {
            put("id", jobId)
            put("pipelineId", pipelineId)
            put("status", "uploading")
            put("priority", 0)
            put(
                "source",
                JSONObject().apply {
                    put("uri", "file:///tmp/$jobId.bin")
                    put("fileName", "$jobId.bin")
                    put("mimeType", "application/octet-stream")
                },
            )
            put(
                "destination",
                JSONObject().apply {
                    put("url", server.url("/upload").toString())
                    put("method", "POST")
                    put("uploadType", "binary")
                },
            )
            put("attemptCount", 1)
            put("createdAt", 1000L)
            put("updatedAt", 1000L)
        }.toString()
        store.insertJobIfAbsent(pipelineId, jobJson)
    }

    private fun assertInvalidSource(block: () -> Unit) {
        try {
            block()
            fail("Expected MediaPipelineNativeException(INVALID_SOURCE)")
        } catch (e: MediaPipelineNativeException) {
            assertEquals("INVALID_SOURCE", e.code)
        }
    }

    @Test
    fun testRejectsUnsupportedSchemesAndPathTraversal() {
        // Unsupported schemes
        assertInvalidSource { stager.stageSourceFile("default", "j1", "ph://asset-123") }
        assertInvalidSource { stager.stageSourceFile("default", "j1", "http://example.com/a.jpg") }
        assertInvalidSource { stager.stageSourceFile("default", "j1", "ftp://example.com/a.jpg") }
        assertInvalidSource { stager.stageSourceFile("default", "j1", "") }

        // NUL bytes (raw and percent-encoded)
        assertInvalidSource { stager.stageSourceFile("default", "j1", "file:///tmp/a\u0000.jpg") }
        assertInvalidSource { stager.stageSourceFile("default", "j1", "file:///tmp/a%00.jpg") }

        // Raw and percent-encoded path traversal
        assertInvalidSource { stager.stageSourceFile("default", "j1", "file:///tmp/../etc/passwd") }
        assertInvalidSource { stager.stageSourceFile("default", "j1", "file:///tmp/%2e%2e/etc/passwd") }
        assertInvalidSource { stager.stageSourceFile("default", "j1", "file:///tmp/%2E%2E/secret.txt") }

        // Traversal in pipelineId or jobId
        assertInvalidSource { stager.stageSourceFile("../evil", "j1", "file:///tmp/a.jpg") }
        assertInvalidSource { stager.stageSourceFile("default", "../evil", "file:///tmp/a.jpg") }

        // deleteWorkingFile must reject paths outside filesDir/media_pipeline
        val outsideFile = File(context.cacheDir, "do_not_delete.txt").apply {
            writeText("protected")
        }
        try {
            assertInvalidSource { stager.deleteWorkingFile(Uri.fromFile(outsideFile).toString()) }
            assertTrue("File outside staging directory must NOT be deleted", outsideFile.exists())

            // Staging a file and then deleting its workingUri inside filesDir/media_pipeline succeeds
            val staged = stager.stageSourceFile("default", "j-del", Uri.fromFile(outsideFile).toString())
            val stagedFile = File(Uri.parse(staged.workingUri).path!!)
            assertTrue(stagedFile.exists())
            stager.deleteWorkingFile(staged.workingUri)
            assertFalse("Staged working file should be deleted", stagedFile.exists())
        } finally {
            outsideFile.delete()
        }
    }

    @Test
    fun testStagesContentUriToInternalStorageAndStreamsBinaryAndMultipartUploads() {
        // 1. Stage a content:// URI via Robolectric ShadowContentResolver
        val payloadBytes = "hello-android-content-uri-payload-1234567890".toByteArray()
        val contentUri = Uri.parse("content://com.example.provider/media/photo_42.jpg")
        shadowOf(context.contentResolver).registerInputStream(
            contentUri,
            ByteArrayInputStream(payloadBytes),
        )

        val staged = stager.stageSourceFile("default", "job-binary", contentUri.toString())
        assertEquals(payloadBytes.size.toLong(), staged.sizeBytes)
        assertTrue(staged.workingUri.startsWith("file://"))
        assertTrue(staged.workingUri.contains("/media_pipeline/default/job-binary/"))
        val stagedFile = File(Uri.parse(staged.workingUri).path!!)
        assertTrue(stagedFile.exists())
        assertArrayEquals(payloadBytes, stagedFile.readBytes())

        // 2. Binary upload
        seedJob("default", "job-binary")
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setHeader("Content-Type", "application/json")
                .setBody("""{"ok":true}"""),
        )

        val binaryDone = CountDownLatch(1)
        val binaryStates = CopyOnWriteArrayList<NativeTransferStateChangeEvent>()
        val engine = HttpTransferEngine(
            store = store,
            onProgress = {},
            onStateChange = { event ->
                binaryStates.add(event)
                if (event.status == "completed" || event.status == "failed") {
                    binaryDone.countDown()
                }
            },
        )

        val binaryTaskId = engine.startTransfer(
            pipelineId = "default",
            request = TransferRequestParams(
                jobId = "job-binary",
                fileUri = staged.workingUri,
                url = server.url("/binary").toString(),
                method = "PUT",
                uploadType = "binary",
                fieldName = null,
                fileName = "photo_42.jpg",
                mimeType = "image/jpeg",
                headers = mapOf("X-Custom-Header" to "abc"),
                fields = null,
                captureResponse = true,
            ),
        )

        assertTrue("Binary upload timed out", binaryDone.await(10, TimeUnit.SECONDS))
        val binaryRecorded = server.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals("PUT", binaryRecorded.method)
        assertEquals("abc", binaryRecorded.getHeader("X-Custom-Header"))
        assertArrayEquals(payloadBytes, binaryRecorded.body.readByteArray())

        val binaryTerminal = binaryStates.last()
        assertEquals("completed", binaryTerminal.status)
        assertEquals(200, binaryTerminal.httpStatus)
        assertEquals("""{"ok":true}""", binaryTerminal.responseBody)

        // 3. Multipart upload with extra fields
        seedJob("default", "job-multipart")
        server.enqueue(
            MockResponse()
                .setResponseCode(201)
                .setBody("created"),
        )

        val multipartDone = CountDownLatch(1)
        val multipartStates = CopyOnWriteArrayList<NativeTransferStateChangeEvent>()
        val multipartEngine = HttpTransferEngine(
            store = store,
            onProgress = {},
            onStateChange = { event ->
                multipartStates.add(event)
                if (event.status == "completed" || event.status == "failed") {
                    multipartDone.countDown()
                }
            },
        )

        multipartEngine.startTransfer(
            pipelineId = "default",
            request = TransferRequestParams(
                jobId = "job-multipart",
                fileUri = staged.workingUri,
                url = server.url("/multipart").toString(),
                method = "POST",
                uploadType = "multipart",
                fieldName = "media\"\r\nX-Injected: bad",
                fileName = "photo_42.jpg",
                mimeType = "image/jpeg\r\nX-Evil: 1",
                headers = emptyMap(),
                fields = mapOf("album" to "vacation", "caption" to "beach"),
                captureResponse = true,
            ),
        )

        assertTrue("Multipart upload timed out", multipartDone.await(10, TimeUnit.SECONDS))
        val mpRecorded = server.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals("POST", mpRecorded.method)
        val contentType = mpRecorded.getHeader("Content-Type")!!
        assertTrue(contentType.startsWith("multipart/form-data; boundary="))
        val mpBody = mpRecorded.body.readUtf8()
        assertTrue(mpBody.contains("name=\"album\""))
        assertTrue(mpBody.contains("vacation"))
        assertTrue(mpBody.contains("name=\"caption\""))
        assertTrue(mpBody.contains("beach"))
        assertTrue(mpBody.contains("name=\"media_X-Injected: bad\"; filename=\"photo_42.jpg\""))
        assertTrue(mpBody.contains("Content-Type: image/jpegX-Evil: 1\r\n"))
        assertFalse("CRLF injection must not create new header lines", mpBody.contains("\r\nX-Injected:"))
        assertFalse("CRLF injection must not create new header lines", mpBody.contains("\r\nX-Evil:"))
        assertTrue(mpBody.contains("hello-android-content-uri-payload-1234567890"))

        assertEquals("completed", multipartStates.last().status)
        assertEquals(201, multipartStates.last().httpStatus)

        // Verify SQLite persisted terminal state
        val transferJson = store.getLatestTransferForJob("default", "job-binary")
        assertNotNull(transferJson)
        val transferObj = JSONObject(transferJson!!)
        assertEquals(binaryTaskId, transferObj.getString("nativeTaskId"))
        assertEquals("completed", transferObj.getString("nativeStatus"))
        assertEquals(200, transferObj.getInt("httpStatus"))

        engine.shutdown()
        multipartEngine.shutdown()
    }

    @Test
    fun testStripsSetCookieAndAuthorizationFromCapturedHeaders() {
        val tempFile = File(context.cacheDir, "redact_test.bin").apply {
            writeBytes("payload".toByteArray())
        }
        val staged = stager.stageSourceFile("default", "job-redact", Uri.fromFile(tempFile).toString())
        seedJob("default", "job-redact")

        // Response body larger than 16 KB (20 KB) to verify 16 KB cap
        val oversizedBody = "A".repeat(20 * 1024)
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .addHeader("Set-Cookie", "session=secret-cookie-value; HttpOnly")
                .addHeader("Cookie", "client=secret")
                .addHeader("Authorization", "Bearer super-secret-token")
                .addHeader("X-Api-Key", "sk-secret-12345")
                .addHeader("X-Request-Id", "req-safe-999")
                .addHeader("ETag", "\"etag-123\"")
                .setBody(oversizedBody),
        )

        val done = CountDownLatch(1)
        val events = CopyOnWriteArrayList<NativeTransferStateChangeEvent>()
        val engine = HttpTransferEngine(
            store = store,
            onProgress = {},
            onStateChange = { event ->
                events.add(event)
                if (event.status == "completed" || event.status == "failed") {
                    done.countDown()
                }
            },
        )

        engine.startTransfer(
            pipelineId = "default",
            request = TransferRequestParams(
                jobId = "job-redact",
                fileUri = staged.workingUri,
                url = server.url("/redact").toString(),
                method = "POST",
                uploadType = "binary",
                fieldName = null,
                fileName = "redact_test.bin",
                mimeType = "application/octet-stream",
                headers = emptyMap(),
                fields = null,
                captureResponse = true,
            ),
        )

        assertTrue("Upload timed out", done.await(10, TimeUnit.SECONDS))
        val terminal = events.last()
        assertEquals("completed", terminal.status)

        // Verify sensitive headers were stripped from event
        val headersObj = JSONObject(terminal.responseHeadersJson!!)
        val lowerKeys = headersObj.keys().asSequence().map { it.lowercase() }.toSet()
        assertFalse("Set-Cookie must be stripped", lowerKeys.contains("set-cookie"))
        assertFalse("Cookie must be stripped", lowerKeys.contains("cookie"))
        assertFalse("Authorization must be stripped", lowerKeys.contains("authorization"))
        assertFalse("X-Api-Key must be stripped", lowerKeys.contains("x-api-key"))
        assertTrue("Safe header X-Request-Id must be preserved", lowerKeys.contains("x-request-id"))

        // Verify response body capped at 16 KB (16384 bytes)
        assertNotNull(terminal.responseBody)
        assertTrue(
            "Expected responseBody <= 16384 bytes, got ${terminal.responseBody!!.toByteArray().size}",
            terminal.responseBody!!.toByteArray().size <= 16 * 1024,
        )

        // Verify SQLite persisted headers also have sensitive headers stripped and body capped
        val persisted = JSONObject(store.getLatestTransferForJob("default", "job-redact")!!)
        val persistedHeaders = persisted.getJSONObject("responseHeadersSafe")
        val persistedKeys = persistedHeaders.keys().asSequence().map { it.lowercase() }.toSet()
        assertFalse(persistedKeys.contains("set-cookie"))
        assertFalse(persistedKeys.contains("authorization"))
        assertFalse(persistedKeys.contains("x-api-key"))
        assertTrue(persisted.getString("responseBodySafe").toByteArray().size <= 16 * 1024)

        engine.shutdown()
        tempFile.delete()
    }

    @Test
    fun testProgressThrottlingAndCancellationUpdateSQLite() {
        // 1. Test progress throttling on a 512 KB upload
        val largeBytes = ByteArray(512 * 1024) { (it % 251).toByte() }
        val largeFile = File(context.cacheDir, "large_throttle.bin").apply {
            writeBytes(largeBytes)
        }
        val stagedLarge = stager.stageSourceFile("default", "job-progress", Uri.fromFile(largeFile).toString())
        seedJob("default", "job-progress")

        server.enqueue(MockResponse().setResponseCode(200).setBody("ok"))

        val progressEvents = CopyOnWriteArrayList<NativeTransferProgressEvent>()
        val progressDone = CountDownLatch(1)
        val engine = HttpTransferEngine(
            store = store,
            onProgress = { progressEvents.add(it) },
            onStateChange = { event ->
                if (event.status == "completed" || event.status == "failed") {
                    progressDone.countDown()
                }
            },
        )

        engine.startTransfer(
            pipelineId = "default",
            request = TransferRequestParams(
                jobId = "job-progress",
                fileUri = stagedLarge.workingUri,
                url = server.url("/progress").toString(),
                method = "PUT",
                uploadType = "binary",
                fieldName = null,
                fileName = "large_throttle.bin",
                mimeType = "application/octet-stream",
                headers = emptyMap(),
                fields = null,
                captureResponse = false,
            ),
        )

        assertTrue("Progress upload timed out", progressDone.await(10, TimeUnit.SECONDS))
        // 512 KB with 16 KB chunks = 32 chunks; throttled to <= 200ms should emit far fewer than 32 events,
        // and final persisted SQLite transfer must reflect full bytesSent == totalBytes
        assertTrue(
            "Expected throttled progress events (< 32), got ${progressEvents.size}",
            progressEvents.size < 32,
        )
        val completedTransfer = JSONObject(store.getLatestTransferForJob("default", "job-progress")!!)
        assertEquals("completed", completedTransfer.getString("nativeStatus"))
        assertEquals(largeBytes.size.toLong(), completedTransfer.getLong("bytesSent"))
        assertEquals(largeBytes.size.toLong(), completedTransfer.getLong("totalBytes"))

        // 2. Test cancellation updates SQLite to cancelled
        val cancelFile = File(context.cacheDir, "cancel_test.bin").apply {
            writeBytes(ByteArray(64 * 1024) { 7 })
        }
        val stagedCancel = stager.stageSourceFile("default", "job-cancel", Uri.fromFile(cancelFile).toString())
        seedJob("default", "job-cancel")

        // Use a slow dispatcher so the request stays in-flight long enough to be cancelled
        val slowServer = MockWebServer()
        slowServer.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                return MockResponse()
                    .setResponseCode(200)
                    .setHeadersDelay(5, TimeUnit.SECONDS)
                    .setBody("late")
            }
        }
        slowServer.start()

        try {
            val cancelDone = CountDownLatch(1)
            val cancelStates = CopyOnWriteArrayList<NativeTransferStateChangeEvent>()
            val cancelEngine = HttpTransferEngine(
                store = store,
                onProgress = {},
                onStateChange = { event ->
                    cancelStates.add(event)
                    if (event.status == "cancelled" || event.status == "completed" || event.status == "failed") {
                        cancelDone.countDown()
                    }
                },
            )

            val taskId = cancelEngine.startTransfer(
                pipelineId = "default",
                request = TransferRequestParams(
                    jobId = "job-cancel",
                    fileUri = stagedCancel.workingUri,
                    url = slowServer.url("/slow").toString(),
                    method = "POST",
                    uploadType = "binary",
                    fieldName = null,
                    fileName = "cancel_test.bin",
                    mimeType = "application/octet-stream",
                    headers = emptyMap(),
                    fields = null,
                    captureResponse = false,
                ),
            )

            // Give the coroutine a brief moment to start executing, then cancel
            Thread.sleep(100)
            cancelEngine.cancelTransfer("default", taskId)

            assertTrue("Cancellation state change timed out", cancelDone.await(10, TimeUnit.SECONDS))
            val terminal = cancelStates.last()
            assertEquals("cancelled", terminal.status)
            assertEquals("CANCELLED", terminal.errorCode)

            val persistedCancel = JSONObject(store.getLatestTransferForJob("default", "job-cancel")!!)
            assertEquals("cancelled", persistedCancel.getString("nativeStatus"))
            assertEquals("CANCELLED", persistedCancel.getString("errorCode"))

            cancelEngine.shutdown()
        } finally {
            slowServer.shutdown()
            engine.shutdown()
            largeFile.delete()
            cancelFile.delete()
        }
    }
}
