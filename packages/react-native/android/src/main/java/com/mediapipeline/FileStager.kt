package com.mediapipeline

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.InputStream
import java.net.URLDecoder

class MediaPipelineNativeException(
    val code: String,
    override val message: String,
    cause: Throwable? = null,
) : Exception(message, cause) {
    companion object {
        fun invalidSource(message: String, cause: Throwable? = null) =
            MediaPipelineNativeException("INVALID_SOURCE", message, cause)

        fun fileNotFound(message: String, cause: Throwable? = null) =
            MediaPipelineNativeException("FILE_NOT_FOUND", message, cause)

        fun fileAccessDenied(message: String, cause: Throwable? = null) =
            MediaPipelineNativeException("FILE_ACCESS_DENIED", message, cause)

        fun storageError(message: String, cause: Throwable? = null) =
            MediaPipelineNativeException("STORAGE_ERROR", message, cause)

        fun unknown(message: String, cause: Throwable? = null) =
            MediaPipelineNativeException("UNKNOWN", message, cause)
    }
}

data class StagedFileResult(
    val workingUri: String,
    val sizeBytes: Long,
)

class FileStager(
    private val context: Context,
    private val baseDirectory: File = File(context.filesDir, "media_pipeline"),
) {

    fun stageSourceFile(
        pipelineId: String,
        jobId: String,
        sourceUri: String,
    ): StagedFileResult {
        validatePathSegment(pipelineId, "pipelineId")
        validatePathSegment(jobId, "jobId")

        val trimmed = validateRawUriBasics(sourceUri)
        val lower = trimmed.lowercase()

        val jobDir = File(File(baseDirectory, pipelineId), jobId)
        if (!jobDir.exists() && !jobDir.mkdirs()) {
            throw MediaPipelineNativeException.storageError(
                "Failed to create staging directory for job $jobId",
            )
        }

        val (inputStream, resolvedFileName) = when {
            lower.startsWith("content://") -> openContentUri(trimmed)
            lower.startsWith("file://") || trimmed.startsWith("/") -> openLocalFileUri(trimmed)
            else -> throw MediaPipelineNativeException.invalidSource(
                "Unsupported URI scheme; only content:// and file:// URIs are supported on Android",
            )
        }

        val sanitizedName = sanitizeFileName(resolvedFileName)
        val destFile = File(jobDir, sanitizedName)
        val tempFile = File(jobDir, "$sanitizedName.tmp.${System.nanoTime()}")

        var totalBytes = 0L
        try {
            inputStream.use { input ->
                FileOutputStream(tempFile).use { output ->
                    val buffer = ByteArray(COPY_BUFFER_SIZE)
                    while (true) {
                        val read = input.read(buffer)
                        if (read <= 0) break
                        output.write(buffer, 0, read)
                        totalBytes += read
                    }
                    output.flush()
                }
            }

            if (destFile.exists() && !destFile.delete()) {
                throw MediaPipelineNativeException.storageError(
                    "Failed to replace existing staged file: $sanitizedName",
                )
            }
            if (!tempFile.renameTo(destFile)) {
                throw MediaPipelineNativeException.storageError(
                    "Failed to finalize staged file: $sanitizedName",
                )
            }
        } catch (e: MediaPipelineNativeException) {
            tempFile.delete()
            throw e
        } catch (e: SecurityException) {
            tempFile.delete()
            throw MediaPipelineNativeException.fileAccessDenied(
                "Permission denied reading source URI",
                e,
            )
        } catch (e: Exception) {
            tempFile.delete()
            throw MediaPipelineNativeException.storageError(
                "Failed to stage source file: ${e.message ?: "I/O error"}",
                e,
            )
        }

        return StagedFileResult(
            workingUri = Uri.fromFile(destFile).toString(),
            sizeBytes = totalBytes,
        )
    }

    fun deleteWorkingFile(workingUri: String) {
        val file = validateLocalFileUri(workingUri)
        val canonicalBase = baseDirectory.canonicalPath
        val canonicalFile = file.canonicalPath
        if (!canonicalFile.startsWith(canonicalBase + File.separator)) {
            throw MediaPipelineNativeException.invalidSource(
                "Refusing to delete file outside staging directory",
            )
        }
        if (file.exists() && !file.delete()) {
            throw MediaPipelineNativeException.storageError(
                "Failed to delete working file: ${file.name}",
            )
        }
    }

    private fun openContentUri(rawUri: String): Pair<InputStream, String> {
        val uri = Uri.parse(rawUri)
        val stream = try {
            context.contentResolver.openInputStream(uri)
        } catch (e: SecurityException) {
            throw MediaPipelineNativeException.fileAccessDenied(
                "Permission denied opening content URI",
                e,
            )
        } catch (e: Exception) {
            throw MediaPipelineNativeException.fileNotFound(
                "Failed to open content URI: ${e.message ?: "not found"}",
                e,
            )
        } ?: throw MediaPipelineNativeException.fileNotFound(
            "Content URI returned null input stream",
        )

        val displayName = resolveContentDisplayName(uri) ?: "media.bin"
        return stream to displayName
    }

    private fun resolveContentDisplayName(uri: Uri): String? {
        try {
            context.contentResolver.query(
                uri,
                arrayOf(OpenableColumns.DISPLAY_NAME),
                null,
                null,
                null,
            )?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (idx >= 0) {
                        val name = cursor.getString(idx)
                        if (!name.isNullOrBlank()) {
                            return name
                        }
                    }
                }
            }
        } catch (_: Exception) {
            // Fall back to URI lastPathSegment
        }
        return uri.lastPathSegment?.takeIf { it.isNotBlank() }
    }

    private fun openLocalFileUri(rawUri: String): Pair<InputStream, String> {
        val file = validateReadableFileUri(rawUri)
        val stream = try {
            FileInputStream(file)
        } catch (e: SecurityException) {
            throw MediaPipelineNativeException.fileAccessDenied(
                "Permission denied reading file: ${file.name}",
                e,
            )
        } catch (e: Exception) {
            throw MediaPipelineNativeException.fileNotFound(
                "Failed to open file: ${file.name}",
                e,
            )
        }
        return stream to file.name
    }

    companion object {
        private const val COPY_BUFFER_SIZE = 64 * 1024

        fun validateRawUriBasics(rawUri: String): String {
            val trimmed = rawUri.trim()
            if (trimmed.isEmpty()) {
                throw MediaPipelineNativeException.invalidSource("Source URI must not be empty")
            }

            val lower = trimmed.lowercase()
            if (lower.startsWith("ph://")) {
                throw MediaPipelineNativeException.invalidSource(
                    "PhotoKit ph:// URIs are not supported on Android",
                )
            }

            if (trimmed.contains('\u0000') || lower.contains("%00")) {
                throw MediaPipelineNativeException.invalidSource(
                    "Source URI contains invalid NUL characters",
                )
            }

            val decoded = try {
                URLDecoder.decode(trimmed, "UTF-8")
            } catch (_: Exception) {
                trimmed
            }
            if (decoded.contains('\u0000')) {
                throw MediaPipelineNativeException.invalidSource(
                    "Source URI contains invalid NUL characters",
                )
            }

            if (containsPathTraversal(trimmed) || containsPathTraversal(decoded)) {
                throw MediaPipelineNativeException.invalidSource(
                    "Source URI contains disallowed path traversal ('..')",
                )
            }

            return trimmed
        }

        fun validateLocalFileUri(rawUri: String): File {
            val trimmed = validateRawUriBasics(rawUri)
            val lower = trimmed.lowercase()
            val path = when {
                lower.startsWith("file://") -> {
                    val parsed = Uri.parse(trimmed)
                    val p = parsed.path
                    if (p.isNullOrBlank()) {
                        throw MediaPipelineNativeException.invalidSource("Malformed file:// URI")
                    }
                    if (containsPathTraversal(p)) {
                        throw MediaPipelineNativeException.invalidSource(
                            "Source URI path contains disallowed traversal ('..')",
                        )
                    }
                    p
                }
                trimmed.startsWith("/") -> trimmed
                else -> throw MediaPipelineNativeException.invalidSource(
                    "Expected a local file:// URI",
                )
            }
            return File(path)
        }

        fun validateReadableFileUri(rawUri: String): File {
            val file = validateLocalFileUri(rawUri)
            if (!file.exists()) {
                throw MediaPipelineNativeException.fileNotFound(
                    "File does not exist: ${file.name}",
                )
            }
            if (file.isDirectory) {
                throw MediaPipelineNativeException.invalidSource(
                    "Source URI points to a directory, not a file",
                )
            }
            if (!file.canRead()) {
                throw MediaPipelineNativeException.fileAccessDenied(
                    "File is not readable: ${file.name}",
                )
            }
            return file
        }

        private fun validatePathSegment(segment: String, label: String) {
            if (
                segment.isEmpty() ||
                segment == "." ||
                segment == ".." ||
                segment.contains('/') ||
                segment.contains('\\') ||
                segment.contains('\u0000')
            ) {
                throw MediaPipelineNativeException.invalidSource("Invalid $label path segment")
            }
        }

        private fun sanitizeFileName(name: String): String {
            val stripped = name
                .replace('/', '_')
                .replace('\\', '_')
                .replace('\u0000', '_')
            return if (stripped.isEmpty() || stripped == "." || stripped == "..") {
                "media.bin"
            } else {
                stripped
            }
        }

        private fun containsPathTraversal(value: String): Boolean {
            val normalized = value.replace('\\', '/')
            return normalized.split('/').any { it == ".." }
        }
    }
}
