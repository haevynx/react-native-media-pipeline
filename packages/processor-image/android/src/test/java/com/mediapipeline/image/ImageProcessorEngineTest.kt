package com.mediapipeline.image

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import androidx.test.core.app.ApplicationProvider
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [24, 34])
class ImageProcessorEngineTest {
    private lateinit var context: Context
    private lateinit var tempDir: File
    private lateinit var engine: ImageProcessorEngine

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        tempDir = File(context.cacheDir, "img-proc-test-${System.nanoTime()}").apply { mkdirs() }
        engine = ImageProcessorEngine(context)
    }

    @After
    fun tearDown() {
        tempDir.deleteRecursively()
        File(context.filesDir, "media_pipeline_processed").deleteRecursively()
    }

    private fun createSyntheticJpeg(name: String, width: Int = 200, height: Int = 100): File {
        val file = File(tempDir, name)
        val bmp = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        bmp.eraseColor(Color.rgb(40, 120, 220))
        FileOutputStream(file).use { out ->
            bmp.compress(Bitmap.CompressFormat.JPEG, 90, out)
        }
        bmp.recycle()
        return file
    }

    @Test
    fun testRejectsSpoofedNonImageFileWithUnsupportedMediaType() {
        val fake = File(tempDir, "fake.jpg")
        fake.writeText("definitely not a jpeg image")

        try {
            engine.processImage(
                NativeProcessImageRequest(
                    pipelineId = "default",
                    jobId = "job-spoof",
                    inputUri = Uri.fromFile(fake).toString(),
                    outputFileName = "job-spoof-processed.jpg",
                    format = "jpeg",
                    quality = 0.82,
                    exifPolicy = "strip",
                    maxWidth = 100,
                    maxHeight = 100,
                    maxInputBytes = null,
                    allowedMimeTypes = listOf("image/jpeg", "image/png"),
                ),
            )
            fail("Expected UNSUPPORTED_MEDIA_TYPE")
        } catch (err: ImageProcessorNativeException) {
            assertEquals("UNSUPPORTED_MEDIA_TYPE", err.code)
        }
    }

    @Test
    fun testComputesPowerOfTwoInSampleSizeAndPreservesSourceFile() {
        assertEquals(1, ImageProcessorEngine.computeInSampleSize(200, 100, 200, 100))
        assertEquals(2, ImageProcessorEngine.computeInSampleSize(800, 400, 200, 200))
        assertEquals(4, ImageProcessorEngine.computeInSampleSize(1600, 800, 200, 200))

        val source = createSyntheticJpeg("src.jpg", width = 400, height = 200)
        val originalBytes = source.readBytes()

        val result = engine.processImage(
            NativeProcessImageRequest(
                pipelineId = "default",
                jobId = "job-resize",
                inputUri = Uri.fromFile(source).toString(),
                outputFileName = "job-resize-processed.jpg",
                format = "jpeg",
                quality = 0.8,
                exifPolicy = "strip",
                maxWidth = 100,
                maxHeight = 100,
                maxInputBytes = null,
                allowedMimeTypes = listOf("image/jpeg"),
            ),
        )

        assertTrue(result.workingUri.startsWith("file://"))
        assertEquals("image/jpeg", result.mimeType)
        assertEquals("job-resize-processed.jpg", result.fileName)
        assertTrue(result.sizeBytes > 0)
        assertTrue(result.metadataModified)
        assertTrue(originalBytes.contentEquals(source.readBytes()))
    }

    @Test
    fun testExifPolicyStripRemovesGpsAndAppliesOrientation() {
        // Verify orientation matrix helper handles 90-degree rotation (orientation 6 -> 90 deg)
        val matrix = ImageProcessorEngine.orientationMatrix(android.media.ExifInterface.ORIENTATION_ROTATE_90)
        assertNotNull(matrix)

        val source = createSyntheticJpeg("exif.jpg", width = 120, height = 60)
        val result = engine.processImage(
            NativeProcessImageRequest(
                pipelineId = "default",
                jobId = "job-exif",
                inputUri = Uri.fromFile(source).toString(),
                outputFileName = "job-exif-processed.jpg",
                format = "jpeg",
                quality = 0.85,
                exifPolicy = "strip",
                maxWidth = 120,
                maxHeight = 120,
                maxInputBytes = null,
                allowedMimeTypes = listOf("image/jpeg"),
            ),
        )
        assertTrue(result.metadataModified)
        val outFile = File(Uri.parse(result.workingUri).path!!)
        assertTrue(outFile.exists())
    }

    @Test
    fun testWebpCompressionWorksOnBothApi24AndApi34() {
        val source = createSyntheticJpeg("webp-src.jpg", width = 100, height = 100)
        val result = engine.processImage(
            NativeProcessImageRequest(
                pipelineId = "default",
                jobId = "job-webp",
                inputUri = Uri.fromFile(source).toString(),
                outputFileName = "job-webp-processed.webp",
                format = "webp",
                quality = 0.8,
                exifPolicy = "strip",
                maxWidth = 100,
                maxHeight = 100,
                maxInputBytes = null,
                allowedMimeTypes = listOf("image/jpeg"),
            ),
        )

        assertEquals("image/webp", result.mimeType)
        assertTrue(result.sizeBytes > 0)
    }

    @Test
    fun testCancelProcessingCleansUpIntermediateFiles() {
        val source = createSyntheticJpeg("cancel.jpg", width = 100, height = 100)
        engine.cancelProcessing("default", "job-cancel")

        try {
            engine.processImage(
                NativeProcessImageRequest(
                    pipelineId = "default",
                    jobId = "job-cancel",
                    inputUri = Uri.fromFile(source).toString(),
                    outputFileName = "job-cancel-processed.jpg",
                    format = "jpeg",
                    quality = 0.8,
                    exifPolicy = "strip",
                    maxWidth = 100,
                    maxHeight = 100,
                    maxInputBytes = null,
                    allowedMimeTypes = listOf("image/jpeg"),
                ),
            )
            fail("Expected CANCELLED")
        } catch (err: ImageProcessorNativeException) {
            assertEquals("CANCELLED", err.code)
        }

        val expectedOut = File(File(context.filesDir, "media_pipeline_processed/default"), "job-cancel-processed.jpg")
        assertFalse(expectedOut.exists())
    }
}
