package com.mediapipeline.image

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import android.net.Uri
import android.os.Build
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.InputStream
import java.net.URLDecoder
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlin.math.min
import kotlin.math.roundToInt

class ImageProcessorNativeException(
    val code: String,
    override val message: String,
    cause: Throwable? = null,
) : Exception(message, cause) {
    companion object {
        fun invalidSource(msg: String) = ImageProcessorNativeException("INVALID_SOURCE", msg)
        fun fileNotFound(msg: String) = ImageProcessorNativeException("FILE_NOT_FOUND", msg)
        fun unsupportedMediaType(msg: String) = ImageProcessorNativeException("UNSUPPORTED_MEDIA_TYPE", msg)
        fun processingFailed(msg: String, cause: Throwable? = null) =
            ImageProcessorNativeException("PROCESSING_FAILED", msg, cause)
        fun cancelled(msg: String = "Image processing cancelled") =
            ImageProcessorNativeException("CANCELLED", msg)
    }
}

data class NativeProcessImageRequest(
    val pipelineId: String,
    val jobId: String,
    val inputUri: String,
    val outputFileName: String,
    val format: String,
    val quality: Double,
    val exifPolicy: String,
    val maxWidth: Int?,
    val maxHeight: Int?,
    val maxInputBytes: Long?,
    val allowedMimeTypes: List<String>?,
)

data class NativeProcessImageResult(
    val workingUri: String,
    val mimeType: String,
    val fileName: String,
    val sizeBytes: Long,
    val width: Int,
    val height: Int,
    val metadataModified: Boolean,
)

data class NativeImageMetadataResult(
    val mimeType: String,
    val width: Int,
    val height: Int,
    val sizeBytes: Long,
    val orientation: Int?,
    val hasExif: Boolean,
)

class ImageProcessorEngine(private val context: Context) {
    private val baseDirectory = File(context.filesDir, "media_pipeline_processed")
    private val cancelledKeys = ConcurrentHashMap.newKeySet<String>()

    companion object {
        private val HEIF_BRANDS = setOf("heic", "heix", "hevc", "hevx", "mif1", "msf1", "heim", "heis")

        fun detectMimeFromMagicBytes(bytes: ByteArray): String? {
            if (bytes.size < 4) return null

            // JPEG: FF D8 FF
            if (bytes[0] == 0xFF.toByte() && bytes[1] == 0xD8.toByte() && bytes[2] == 0xFF.toByte()) {
                return "image/jpeg"
            }

            // PNG: 89 50 4E 47 0D 0A 1A 0A
            if (
                bytes.size >= 8 &&
                bytes[0] == 0x89.toByte() && bytes[1] == 0x50.toByte() &&
                bytes[2] == 0x4E.toByte() && bytes[3] == 0x47.toByte() &&
                bytes[4] == 0x0D.toByte() && bytes[5] == 0x0A.toByte() &&
                bytes[6] == 0x1A.toByte() && bytes[7] == 0x0A.toByte()
            ) {
                return "image/png"
            }

            // WebP: RIFF....WEBP
            if (
                bytes.size >= 12 &&
                bytes[0] == 0x52.toByte() && bytes[1] == 0x49.toByte() &&
                bytes[2] == 0x46.toByte() && bytes[3] == 0x46.toByte() &&
                bytes[8] == 0x57.toByte() && bytes[9] == 0x45.toByte() &&
                bytes[10] == 0x42.toByte() && bytes[11] == 0x50.toByte()
            ) {
                return "image/webp"
            }

            // HEIC/HEIF: ....ftyp<brand>
            if (
                bytes.size >= 12 &&
                bytes[4] == 0x66.toByte() && bytes[5] == 0x74.toByte() &&
                bytes[6] == 0x79.toByte() && bytes[7] == 0x70.toByte()
            ) {
                val brand = String(bytes, 8, 4, Charsets.US_ASCII).lowercase()
                if (brand in HEIF_BRANDS) {
                    return "image/heic"
                }
            }

            return null
        }

        fun computeInSampleSize(rawWidth: Int, rawHeight: Int, reqWidth: Int?, reqHeight: Int?): Int {
            val targetW = reqWidth?.takeIf { it > 0 } ?: rawWidth
            val targetH = reqHeight?.takeIf { it > 0 } ?: rawHeight
            var inSampleSize = 1
            if (rawHeight > targetH || rawWidth > targetW) {
                val halfHeight = rawHeight / 2
                val halfWidth = rawWidth / 2
                while ((halfHeight / inSampleSize) >= targetH && (halfWidth / inSampleSize) >= targetW) {
                    inSampleSize *= 2
                }
            }
            return inSampleSize
        }

        fun orientationMatrix(orientation: Int): Matrix? {
            val matrix = Matrix()
            when (orientation) {
                ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> matrix.setScale(-1f, 1f)
                ExifInterface.ORIENTATION_ROTATE_180 -> matrix.setRotate(180f)
                ExifInterface.ORIENTATION_FLIP_VERTICAL -> {
                    matrix.setRotate(180f)
                    matrix.postScale(-1f, 1f)
                }
                ExifInterface.ORIENTATION_TRANSPOSE -> {
                    matrix.setRotate(90f)
                    matrix.postScale(-1f, 1f)
                }
                ExifInterface.ORIENTATION_ROTATE_90 -> matrix.setRotate(90f)
                ExifInterface.ORIENTATION_TRANSVERSE -> {
                    matrix.setRotate(-90f)
                    matrix.postScale(-1f, 1f)
                }
                ExifInterface.ORIENTATION_ROTATE_270 -> matrix.setRotate(-90f)
                else -> return null
            }
            return matrix
        }
    }

    fun cancelProcessing(pipelineId: String, jobId: String) {
        cancelledKeys.add("$pipelineId::$jobId")
    }

    private fun isCancelled(pipelineId: String, jobId: String): Boolean =
        cancelledKeys.contains("$pipelineId::$jobId")

    private fun clearCancellation(pipelineId: String, jobId: String) {
        cancelledKeys.remove("$pipelineId::$jobId")
    }

    fun getImageMetadata(inputUri: String): NativeImageMetadataResult {
        val uri = validateSourceUri(inputUri)
        val sizeBytes = resolveSize(uri)
        val detectedMime = sniffMime(uri)

        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        openSourceStream(uri).use { BitmapFactory.decodeStream(it, null, bounds) }

        val orientation = readExifOrientation(uri)
        return NativeImageMetadataResult(
            mimeType = detectedMime,
            width = bounds.outWidth.coerceAtLeast(0),
            height = bounds.outHeight.coerceAtLeast(0),
            sizeBytes = sizeBytes,
            orientation = orientation,
            hasExif = orientation != null && orientation != ExifInterface.ORIENTATION_UNDEFINED,
        )
    }

    fun processImage(request: NativeProcessImageRequest): NativeProcessImageResult {
        try {
            validatePathSegment(request.pipelineId, "pipelineId")
            validatePathSegment(request.jobId, "jobId")
            validatePathSegment(request.outputFileName, "outputFileName")

            if (isCancelled(request.pipelineId, request.jobId)) {
                throw ImageProcessorNativeException.cancelled()
            }

            val uri = validateSourceUri(request.inputUri)
            val inputSize = resolveSize(uri)
            if (request.maxInputBytes != null && inputSize > request.maxInputBytes) {
                throw ImageProcessorNativeException.processingFailed(
                    "Input image size ($inputSize bytes) exceeds maxInputBytes (${request.maxInputBytes} bytes)",
                )
            }

            val detectedMime = sniffMime(uri)
            if (!request.allowedMimeTypes.isNullOrEmpty()) {
                val allowed = request.allowedMimeTypes.map { it.lowercase() }.toSet()
                if (detectedMime.lowercase() !in allowed) {
                    throw ImageProcessorNativeException.unsupportedMediaType(
                        "Detected image MIME type '$detectedMime' is not in allowedMimeTypes",
                    )
                }
            }

            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            openSourceStream(uri).use { BitmapFactory.decodeStream(it, null, bounds) }
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) {
                throw ImageProcessorNativeException.processingFailed("Image has invalid dimensions")
            }

            val orientation = readExifOrientation(uri) ?: ExifInterface.ORIENTATION_NORMAL
            val inSampleSize = computeInSampleSize(
                bounds.outWidth,
                bounds.outHeight,
                request.maxWidth,
                request.maxHeight,
            )

            if (isCancelled(request.pipelineId, request.jobId)) {
                throw ImageProcessorNativeException.cancelled()
            }

            val decodeOpts = BitmapFactory.Options().apply { this.inSampleSize = inSampleSize }
            var bitmap = openSourceStream(uri).use { BitmapFactory.decodeStream(it, null, decodeOpts) }
                ?: throw ImageProcessorNativeException.processingFailed("Failed to decode bitmap")

            try {
                // Apply EXIF orientation unless keeping original metadata untouched
                if (request.exifPolicy != "keep_all") {
                    val rotMatrix = orientationMatrix(orientation)
                    if (rotMatrix != null) {
                        val rotated = Bitmap.createBitmap(
                            bitmap,
                            0,
                            0,
                            bitmap.width,
                            bitmap.height,
                            rotMatrix,
                            true,
                        )
                        if (rotated !== bitmap) {
                            bitmap.recycle()
                            bitmap = rotated
                        }
                    }
                }

                // Exact aspect-ratio resize down to maxWidth / maxHeight (no upscaling)
                var scale = 1.0
                if (request.maxWidth != null && request.maxWidth > 0 && bitmap.width > request.maxWidth) {
                    scale = min(scale, request.maxWidth.toDouble() / bitmap.width.toDouble())
                }
                if (request.maxHeight != null && request.maxHeight > 0 && bitmap.height > request.maxHeight) {
                    scale = min(scale, request.maxHeight.toDouble() / bitmap.height.toDouble())
                }
                if (scale < 1.0) {
                    val targetW = (bitmap.width * scale).roundToInt().coerceAtLeast(1)
                    val targetH = (bitmap.height * scale).roundToInt().coerceAtLeast(1)
                    val scaled = Bitmap.createScaledBitmap(bitmap, targetW, targetH, true)
                    if (scaled !== bitmap) {
                        bitmap.recycle()
                        bitmap = scaled
                    }
                }

                if (isCancelled(request.pipelineId, request.jobId)) {
                    throw ImageProcessorNativeException.cancelled()
                }

                val (compressFormat, outputMime) = resolveCompressFormat(request.format, detectedMime)
                val qualityInt = (request.quality * 100.0).roundToInt().coerceIn(1, 100)

                val pipelineDir = File(baseDirectory, request.pipelineId).apply { mkdirs() }
                val outputFile = File(pipelineDir, request.outputFileName)
                val tempFile = File(pipelineDir, ".${UUID.randomUUID()}.tmp")

                try {
                    FileOutputStream(tempFile).use { out ->
                        if (!bitmap.compress(compressFormat, qualityInt, out)) {
                            throw ImageProcessorNativeException.processingFailed("Failed to encode bitmap")
                        }
                    }

                    if (isCancelled(request.pipelineId, request.jobId)) {
                        throw ImageProcessorNativeException.cancelled()
                    }

                    if (outputFile.exists()) {
                        outputFile.delete()
                    }
                    if (!tempFile.renameTo(outputFile)) {
                        tempFile.copyTo(outputFile, overwrite = true)
                        tempFile.delete()
                    }

                    return NativeProcessImageResult(
                        workingUri = Uri.fromFile(outputFile).toString(),
                        mimeType = outputMime,
                        fileName = request.outputFileName,
                        sizeBytes = outputFile.length(),
                        width = bitmap.width,
                        height = bitmap.height,
                        metadataModified = request.exifPolicy != "keep_all",
                    )
                } catch (e: Throwable) {
                    tempFile.delete()
                    if (isCancelled(request.pipelineId, request.jobId)) {
                        outputFile.delete()
                    }
                    throw e
                }
            } finally {
                if (!bitmap.isRecycled) {
                    bitmap.recycle()
                }
            }
        } finally {
            clearCancellation(request.pipelineId, request.jobId)
        }
    }

    @Suppress("DEPRECATION")
    private fun resolveCompressFormat(requestedFormat: String, detectedMime: String): Pair<Bitmap.CompressFormat, String> {
        val target = if (requestedFormat == "original") {
            when (detectedMime.lowercase()) {
                "image/png" -> "png"
                "image/webp" -> "webp"
                else -> "jpeg"
            }
        } else {
            requestedFormat.lowercase()
        }

        return when (target) {
            "png" -> Bitmap.CompressFormat.PNG to "image/png"
            "webp" -> {
                val fmt = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    Bitmap.CompressFormat.WEBP_LOSSY
                } else {
                    Bitmap.CompressFormat.WEBP
                }
                fmt to "image/webp"
            }
            else -> Bitmap.CompressFormat.JPEG to "image/jpeg"
        }
    }

    private fun readExifOrientation(uri: Uri): Int? {
        return try {
            openSourceStream(uri).use { stream ->
                val exif = ExifInterface(stream)
                val value = exif.getAttributeInt(
                    ExifInterface.TAG_ORIENTATION,
                    ExifInterface.ORIENTATION_UNDEFINED,
                )
                if (value == ExifInterface.ORIENTATION_UNDEFINED) null else value
            }
        } catch (_: Throwable) {
            null
        }
    }

    private fun sniffMime(uri: Uri): String {
        val header = ByteArray(16)
        val read = openSourceStream(uri).use { it.read(header) }
        val slice = if (read > 0) header.copyOf(read) else ByteArray(0)
        return detectMimeFromMagicBytes(slice)
            ?: throw ImageProcessorNativeException.unsupportedMediaType(
                "File magic bytes do not match a supported image format",
            )
    }

    private fun openSourceStream(uri: Uri): InputStream {
        return when (uri.scheme?.lowercase()) {
            "content" -> context.contentResolver.openInputStream(uri)
                ?: throw ImageProcessorNativeException.fileNotFound("Cannot open content:// URI")
            "file", null -> {
                val path = uri.path ?: throw ImageProcessorNativeException.invalidSource("Malformed file URI")
                val file = File(path)
                if (!file.exists() || !file.isFile) {
                    throw ImageProcessorNativeException.fileNotFound("Image file not found: ${file.name}")
                }
                FileInputStream(file)
            }
            else -> throw ImageProcessorNativeException.invalidSource("Unsupported URI scheme: ${uri.scheme}")
        }
    }

    private fun resolveSize(uri: Uri): Long {
        return when (uri.scheme?.lowercase()) {
            "file", null -> File(uri.path ?: "").length()
            "content" -> {
                context.contentResolver.openAssetFileDescriptor(uri, "r")?.use { it.length } ?: 0L
            }
            else -> 0L
        }
    }

    private fun validateSourceUri(rawUri: String): Uri {
        val trimmed = rawUri.trim()
        if (trimmed.isEmpty()) {
            throw ImageProcessorNativeException.invalidSource("inputUri must not be empty")
        }
        val lower = trimmed.lowercase()
        if (lower.startsWith("ph://")) {
            throw ImageProcessorNativeException.invalidSource("PhotoKit ph:// URIs are not supported")
        }
        if (trimmed.contains('\u0000') || lower.contains("%00")) {
            throw ImageProcessorNativeException.invalidSource("inputUri contains invalid NUL bytes")
        }
        val decoded = try {
            URLDecoder.decode(trimmed, "UTF-8")
        } catch (_: Throwable) {
            trimmed
        }
        if (containsTraversal(trimmed) || containsTraversal(decoded)) {
            throw ImageProcessorNativeException.invalidSource("inputUri contains disallowed path traversal")
        }
        val uri = Uri.parse(trimmed)
        val scheme = uri.scheme?.lowercase()
        if (scheme != null && scheme != "file" && scheme != "content") {
            throw ImageProcessorNativeException.invalidSource("Unsupported URI scheme: $scheme")
        }
        return uri
    }

    private fun validatePathSegment(segment: String, label: String) {
        if (segment.isEmpty() || segment == "." || segment == ".." ||
            segment.contains('/') || segment.contains('\\') || segment.contains('\u0000')
        ) {
            throw ImageProcessorNativeException.invalidSource("Invalid $label path segment")
        }
    }

    private fun containsTraversal(value: String): Boolean =
        value.replace('\\', '/').split('/').any { it == ".." }
}
