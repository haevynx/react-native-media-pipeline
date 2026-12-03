package com.mediapipeline

import android.content.Context
import android.net.Uri
import androidx.test.core.app.ApplicationProvider
import androidx.work.Configuration
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.testing.SynchronousExecutor
import androidx.work.testing.WorkManagerTestInitHelper
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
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
class BackgroundTransferTest {
    private lateinit var context: Context
    private lateinit var tempDir: File
    private lateinit var server: MockWebServer

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        val config = Configuration.Builder()
            .setExecutor(SynchronousExecutor())
            .build()
        WorkManagerTestInitHelper.initializeTestWorkManager(context, config)
        tempDir = File(context.cacheDir, "bg-test-${System.nanoTime()}").apply { mkdirs() }
        server = MockWebServer()
        server.start()
    }

    @After
    fun tearDown() {
        server.shutdown()
        tempDir.deleteRecursively()
        File(context.filesDir, "media_pipeline_handoff").deleteRecursively()
        context.deleteDatabase("media_pipeline.sqlite")
    }

    @Test
    fun testHandoffWritesConsumesOnceAndDeletesOnCancel() {
        val handoff = BackgroundRequestHandoff(context)
        val req = TransferRequestParams(
            jobId = "job-bg-1",
            fileUri = "file:///tmp/photo.jpg",
            url = "https://upload.example.com?X-Amz-Signature=secret",
            method = "PUT",
            uploadType = "binary",
            fieldName = null,
            fileName = "photo.jpg",
            mimeType = "image/jpeg",
            headers = mapOf("Authorization" to "Bearer secret-token"),
            fields = null,
            captureResponse = true,
        )

        val file = handoff.write("default", "android-bg-1", req)
        assertTrue(file.exists())

        val consumed = handoff.consumeAndDelete("default", "android-bg-1")
        assertNotNull(consumed)
        assertEquals(req.url, consumed!!.url)
        assertEquals("Bearer secret-token", consumed.headers["Authorization"])
        assertFalse(file.exists())

        assertNull(handoff.consumeAndDelete("default", "android-bg-1"))

        val file2 = handoff.write("default", "android-bg-2", req)
        assertTrue(file2.exists())
        handoff.delete("default", "android-bg-2")
        assertFalse(file2.exists())
    }

    @Test
    fun testWorkManagerSchedulerIsolatesPipelinesAndCleansUpOnCancel() {
        val scheduler = WorkManagerTransferScheduler(context)
        val payload = File(tempDir, "sample.bin").apply { writeBytes("hello-bg".toByteArray()) }

        server.enqueue(MockResponse().setResponseCode(200).setHeader("ETag", "\"bg-etag\""))

        val reqA = TransferRequestParams(
            jobId = "job-a",
            fileUri = Uri.fromFile(payload).toString(),
            url = server.url("/upload-a").toString(),
            method = "PUT",
            uploadType = "binary",
            fieldName = null,
            fileName = "sample.bin",
            mimeType = "application/octet-stream",
            headers = mapOf("Authorization" to "Bearer top-secret-a"),
            fields = null,
            captureResponse = true,
        )

        val taskIdA = scheduler.enqueue("alpha", reqA, null, null, null)
        assertTrue(taskIdA.startsWith("android-bg-"))

        // Pipeline "beta" sees zero active tasks from "alpha"
        assertTrue(scheduler.getActiveTransfers("beta").isEmpty())

        // WorkManager tags are scoped to pipeline "alpha"
        val infos = WorkManager.getInstance(context)
            .getWorkInfosByTag(WorkManagerTransferScheduler.pipelineTag("alpha"))
            .get()
        assertEquals(1, infos.size)
        assertTrue(infos[0].tags.contains(WorkManagerTransferScheduler.taskTag(taskIdA)))

        // Cancelling in pipeline "beta" must not cancel pipeline "alpha"
        scheduler.cancel("beta", taskIdA)
        val stillThere = WorkManager.getInstance(context)
            .getWorkInfosByTag(WorkManagerTransferScheduler.taskTag(taskIdA))
            .get()
        assertFalse(stillThere[0].state == WorkInfo.State.CANCELLED)

        // Cancelling in pipeline "alpha" succeeds and deletes handoff
        scheduler.cancel("alpha", taskIdA)
        val handoff = BackgroundRequestHandoff(context)
        assertNull(handoff.consumeAndDelete("alpha", taskIdA))
    }
}
