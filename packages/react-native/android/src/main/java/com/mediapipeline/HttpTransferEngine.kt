package com.mediapipeline

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.SocketTimeoutException
import java.net.URL
import java.nio.charset.StandardCharsets
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.abs

data class TransferRequestParams(
    val jobId: String,
    val fileUri: String,
    val url: String,
    val method: String,
    val uploadType: String,
    val fieldName: String?,
    val fileName: String,
    val mimeType: String,
    val headers: Map<String, String>,
    val fields: Map<String, String>?,
    val captureResponse: Boolean,
)

data class NativeTransferProgressEvent(
    val pipelineId: String,
    val jobId: String,
    val nativeTaskId: String,
    val bytesSent: Long,
    val totalBytes: Long,
)

data class NativeTransferStateChangeEvent(
    val pipelineId: String,
    val jobId: String,
    val nativeTaskId: String,
    val status: String,
    val httpStatus: Int? = null,
    val responseHeadersJson: String? = null,
    val responseBody: String? = null,
    val errorCode: String? = null,
    val errorMessage: String? = null,
)

data class NativeActiveTransferSnapshot(
    val pipelineId: String,
    val jobId: String,
    val nativeTaskId: String,
    val nativeStatus: String,
    val bytesSent: Long,
    val totalBytes: Long,
    val httpStatus: Int? = null,
    val responseHeadersJson: String? = null,
    val responseBody: String? = null,
    val errorCode: String? = null,
    val errorMessage: String? = null,
)

class HttpTransferEngine(
    private val store: SQLiteStore,
    private val onProgress: (NativeTransferProgressEvent) -> Unit,
    private val onStateChange: (NativeTransferStateChangeEvent) -> Unit,
    dispatcher: CoroutineDispatcher = Dispatchers.IO,
) {
    private val scope = CoroutineScope(SupervisorJob() + dispatcher)
    private val activeTransfers = ConcurrentHashMap<String, ActiveTransferEntry>()

    private class ActiveTransferEntry(
        val pipelineId: String,
        val jobId: String,
        val nativeTaskId: String,
        val totalBytes: Long,
    ) {
        val bytesSent = AtomicLong(0L)
        val cancelled = AtomicBoolean(false)
        val terminalEmitted = AtomicBoolean(false)
        val connection = AtomicReference<HttpURLConnection?>(null)
        @Volatile
        var coroutineJob: Job? = null
    }

    fun startTransfer(pipelineId: String, request: TransferRequestParams): String {
        val file = FileStager.validateReadableFileUri(request.fileUri)
        val url = try {
            val parsed = URL(request.url)
            if (parsed.protocol != "http" && parsed.protocol != "https") {
                throw MediaPipelineNativeException.invalidSource(
                    "Unsupported upload URL scheme: ${parsed.protocol}",
                )
            }
            parsed
        } catch (e: MediaPipelineNativeException) {
            throw e
        } catch (e: Exception) {
            throw MediaPipelineNativeException.invalidSource("Invalid upload URL", e)
        }

        val nativeTaskId = UUID.randomUUID().toString()
        val fileLength = file.length()
        val entry = ActiveTransferEntry(
            pipelineId = pipelineId,
            jobId = request.jobId,
            nativeTaskId = nativeTaskId,
            totalBytes = fileLength,
        )
        activeTransfers[nativeTaskId] = entry

        val nowMs = System.currentTimeMillis()
        store.upsertNativeTransferState(
            pipelineId = pipelineId,
            jobId = request.jobId,
            nativeTaskId = nativeTaskId,
            nativeStatus = "running",
            bytesSent = 0L,
            totalBytes = fileLength,
            httpStatus = null,
            responseHeadersSafeJson = null,
            responseBodySafe = null,
            errorCode = null,
            errorMessageSafe = null,
            nowMs = nowMs,
        )

        entry.coroutineJob = scope.launch {
            executeTransfer(entry, file, url, request)
        }

        return nativeTaskId
    }

    fun cancelTransfer(pipelineId: String, nativeTaskId: String) {
        val entry = activeTransfers[nativeTaskId]
        if (entry == null || entry.pipelineId != pipelineId) {
            return
        }
        entry.cancelled.set(true)
        try {
            entry.connection.get()?.disconnect()
        } catch (_: Exception) {
        }
        entry.coroutineJob?.cancel()
        emitTerminalOnce(
            entry = entry,
            status = "cancelled",
            httpStatus = null,
            responseHeadersJson = null,
            responseBody = null,
            errorCode = "CANCELLED",
            errorMessage = "Transfer cancelled",
        )
    }

    fun getActiveTransfers(pipelineId: String): List<NativeActiveTransferSnapshot> {
        return activeTransfers.values
            .filter { it.pipelineId == pipelineId && !it.terminalEmitted.get() }
            .map { entry ->
                NativeActiveTransferSnapshot(
                    pipelineId = entry.pipelineId,
                    jobId = entry.jobId,
                    nativeTaskId = entry.nativeTaskId,
                    nativeStatus = "running",
                    bytesSent = entry.bytesSent.get(),
                    totalBytes = entry.totalBytes,
                )
            }
    }

    fun shutdown() {
        for (entry in activeTransfers.values) {
            entry.cancelled.set(true)
            try {
                entry.connection.get()?.disconnect()
            } catch (_: Exception) {
            }
        }
        activeTransfers.clear()
        scope.cancel()
    }

    private fun executeTransfer(
        entry: ActiveTransferEntry,
        file: File,
        url: URL,
        request: TransferRequestParams,
    ) {
        var conn: HttpURLConnection? = null
        try {
            if (entry.cancelled.get()) {
                handleCancellation(entry)
                return
            }

            conn = (url.openConnection() as HttpURLConnection).apply {
                requestMethod = request.method.uppercase()
                doOutput = true
                doInput = true
                useCaches = false
                connectTimeout = CONNECT_TIMEOUT_MS
                readTimeout = READ_TIMEOUT_MS
            }
            entry.connection.set(conn)

            val hasContentType = request.headers.keys.any { it.equals("Content-Type", ignoreCase = true) }
            for ((k, v) in request.headers) {
                conn.setRequestProperty(k, v)
            }

            val isMultipart = request.uploadType.equals("multipart", ignoreCase = true)
            if (isMultipart) {
                val boundary = "----MediaPipelineBoundary${UUID.randomUUID().toString().replace("-", "")}"
                conn.setRequestProperty("Content-Type", "multipart/form-data; boundary=$boundary")
                streamMultipartBody(conn, entry, file, request, boundary)
            } else {
                if (!hasContentType) {
                    conn.setRequestProperty("Content-Type", request.mimeType)
                }
                streamBinaryBody(conn, entry, file)
            }

            if (entry.cancelled.get()) {
                handleCancellation(entry)
                return
            }

            val httpStatus = conn.responseCode
            val sanitizedHeadersJson = sanitizeResponseHeaders(conn.headerFields)
            val responseBodySafe = if (request.captureResponse) {
                val stream = if (httpStatus in 200..299) conn.inputStream else conn.errorStream
                readCappedResponseBody(stream, MAX_RESPONSE_BODY_BYTES)
            } else {
                null
            }

            if (entry.cancelled.get()) {
                handleCancellation(entry)
                return
            }

            if (httpStatus in 200..299) {
                entry.bytesSent.set(entry.totalBytes)
                emitTerminalOnce(
                    entry = entry,
                    status = "completed",
                    httpStatus = httpStatus,
                    responseHeadersJson = sanitizedHeadersJson,
                    responseBody = responseBodySafe,
                    errorCode = null,
                    errorMessage = null,
                )
            } else {
                val errorCode = when (httpStatus) {
                    429 -> "RATE_LIMITED"
                    401, 403 -> "AUTHENTICATION_FAILED"
                    else -> "HTTP_ERROR"
                }
                emitTerminalOnce(
                    entry = entry,
                    status = "failed",
                    httpStatus = httpStatus,
                    responseHeadersJson = sanitizedHeadersJson,
                    responseBody = responseBodySafe,
                    errorCode = errorCode,
                    errorMessage = "HTTP error $httpStatus",
                )
            }
        } catch (_: CancellationException) {
            handleCancellation(entry)
        } catch (e: SocketTimeoutException) {
            if (entry.cancelled.get()) {
                handleCancellation(entry)
            } else {
                emitTerminalOnce(
                    entry = entry,
                    status = "failed",
                    httpStatus = null,
                    responseHeadersJson = null,
                    responseBody = null,
                    errorCode = "NETWORK_TIMEOUT",
                    errorMessage = "Network request timed out",
                )
            }
        } catch (e: IOException) {
            if (entry.cancelled.get()) {
                handleCancellation(entry)
            } else {
                emitTerminalOnce(
                    entry = entry,
                    status = "failed",
                    httpStatus = null,
                    responseHeadersJson = null,
                    responseBody = null,
                    errorCode = "NETWORK_UNAVAILABLE",
                    errorMessage = "Network I/O error: ${e.javaClass.simpleName}",
                )
            }
        } catch (e: Exception) {
            if (entry.cancelled.get()) {
                handleCancellation(entry)
            } else {
                emitTerminalOnce(
                    entry = entry,
                    status = "failed",
                    httpStatus = null,
                    responseHeadersJson = null,
                    responseBody = null,
                    errorCode = "UNKNOWN",
                    errorMessage = "Upload failed: ${e.javaClass.simpleName}",
                )
            }
        } finally {
            entry.connection.set(null)
            try {
                conn?.disconnect()
            } catch (_: Exception) {
            }
            activeTransfers.remove(entry.nativeTaskId)
        }
    }

    private fun streamBinaryBody(
        conn: HttpURLConnection,
        entry: ActiveTransferEntry,
        file: File,
    ) {
        val totalBytes = file.length()
        conn.setFixedLengthStreamingMode(totalBytes)
        conn.outputStream.use { out ->
            FileInputStream(file).use { input ->
                copyWithProgress(input, out, entry, totalBytes)
            }
            out.flush()
        }
    }

    private fun streamMultipartBody(
        conn: HttpURLConnection,
        entry: ActiveTransferEntry,
        file: File,
        request: TransferRequestParams,
        boundary: String,
    ) {
        val rawFieldName = request.fieldName?.takeIf { it.isNotBlank() } ?: "file"
        val fieldName = rawFieldName
            .replace("\"", "_")
            .replace("\r", "")
            .replace("\n", "")
        val safeFileName = request.fileName
            .replace("\"", "_")
            .replace("\r", "")
            .replace("\n", "")
        val safeMimeType = request.mimeType
            .replace("\r", "")
            .replace("\n", "")

        val prefixBuilder = StringBuilder()
        request.fields?.forEach { (key, value) ->
            val safeKey = key.replace("\"", "_").replace("\r", "").replace("\n", "")
            prefixBuilder.append("--").append(boundary).append("\r\n")
            prefixBuilder.append("Content-Disposition: form-data; name=\"").append(safeKey).append("\"\r\n\r\n")
            prefixBuilder.append(value).append("\r\n")
        }
        prefixBuilder.append("--").append(boundary).append("\r\n")
        prefixBuilder.append("Content-Disposition: form-data; name=\"")
            .append(fieldName)
            .append("\"; filename=\"")
            .append(safeFileName)
            .append("\"\r\n")
        prefixBuilder.append("Content-Type: ").append(safeMimeType).append("\r\n\r\n")

        val prefixBytes = prefixBuilder.toString().toByteArray(StandardCharsets.UTF_8)
        val suffixBytes = "\r\n--$boundary--\r\n".toByteArray(StandardCharsets.UTF_8)
        val fileLength = file.length()
        val totalPayloadLength = prefixBytes.size.toLong() + fileLength + suffixBytes.size.toLong()

        conn.setFixedLengthStreamingMode(totalPayloadLength)
        conn.outputStream.use { out ->
            out.write(prefixBytes)
            FileInputStream(file).use { input ->
                copyWithProgress(input, out, entry, fileLength)
            }
            out.write(suffixBytes)
            out.flush()
        }
    }

    private fun copyWithProgress(
        input: InputStream,
        output: OutputStream,
        entry: ActiveTransferEntry,
        totalBytes: Long,
    ) {
        val buffer = ByteArray(STREAM_CHUNK_SIZE)
        var sent = 0L
        var lastJsEmitNs = 0L
        var lastDbWriteNs = 0L
        var lastDbBytes = 0L
        val jsThrottleNs = JS_PROGRESS_THROTTLE_MS * 1_000_000L
        val dbThrottleNs = DB_PROGRESS_THROTTLE_MS * 1_000_000L

        while (true) {
            if (entry.cancelled.get() || !scope.isActive) {
                throw CancellationException("Transfer cancelled")
            }
            val read = input.read(buffer)
            if (read <= 0) break

            output.write(buffer, 0, read)
            sent += read
            entry.bytesSent.set(sent)

            val nowNs = System.nanoTime()
            val isComplete = totalBytes > 0L && sent >= totalBytes

            if (lastJsEmitNs == 0L || nowNs - lastJsEmitNs >= jsThrottleNs || isComplete) {
                lastJsEmitNs = nowNs
                onProgress(
                    NativeTransferProgressEvent(
                        pipelineId = entry.pipelineId,
                        jobId = entry.jobId,
                        nativeTaskId = entry.nativeTaskId,
                        bytesSent = sent,
                        totalBytes = totalBytes,
                    ),
                )
            }

            val pctDelta = if (totalBytes > 0L) {
                abs(sent - lastDbBytes).toDouble() / totalBytes.toDouble()
            } else {
                0.0
            }
            if (
                lastDbWriteNs == 0L ||
                nowNs - lastDbWriteNs >= dbThrottleNs ||
                pctDelta >= DB_PROGRESS_DELTA_THRESHOLD ||
                isComplete
            ) {
                lastDbWriteNs = nowNs
                lastDbBytes = sent
                store.updateTransferProgress(
                    pipelineId = entry.pipelineId,
                    nativeTaskId = entry.nativeTaskId,
                    bytesSent = sent,
                    totalBytes = totalBytes,
                    updatedAt = System.currentTimeMillis(),
                )
            }
        }
    }

    private fun handleCancellation(entry: ActiveTransferEntry) {
        emitTerminalOnce(
            entry = entry,
            status = "cancelled",
            httpStatus = null,
            responseHeadersJson = null,
            responseBody = null,
            errorCode = "CANCELLED",
            errorMessage = "Transfer cancelled",
        )
    }

    private fun emitTerminalOnce(
        entry: ActiveTransferEntry,
        status: String,
        httpStatus: Int?,
        responseHeadersJson: String?,
        responseBody: String?,
        errorCode: String?,
        errorMessage: String?,
    ) {
        if (!entry.terminalEmitted.compareAndSet(false, true)) {
            return
        }
        val nowMs = System.currentTimeMillis()
        val finalBytesSent = if (status == "completed") entry.totalBytes else entry.bytesSent.get()
        store.upsertNativeTransferState(
            pipelineId = entry.pipelineId,
            jobId = entry.jobId,
            nativeTaskId = entry.nativeTaskId,
            nativeStatus = status,
            bytesSent = finalBytesSent,
            totalBytes = entry.totalBytes,
            httpStatus = httpStatus,
            responseHeadersSafeJson = responseHeadersJson,
            responseBodySafe = responseBody,
            errorCode = errorCode,
            errorMessageSafe = errorMessage,
            nowMs = nowMs,
        )
        onStateChange(
            NativeTransferStateChangeEvent(
                pipelineId = entry.pipelineId,
                jobId = entry.jobId,
                nativeTaskId = entry.nativeTaskId,
                status = status,
                httpStatus = httpStatus,
                responseHeadersJson = responseHeadersJson,
                responseBody = responseBody,
                errorCode = errorCode,
                errorMessage = errorMessage,
            ),
        )
    }

    companion object {
        private const val STREAM_CHUNK_SIZE = 16 * 1024
        private const val CONNECT_TIMEOUT_MS = 30_000
        private const val READ_TIMEOUT_MS = 60_000
        private const val JS_PROGRESS_THROTTLE_MS = 200L
        private const val DB_PROGRESS_THROTTLE_MS = 1_000L
        private const val DB_PROGRESS_DELTA_THRESHOLD = 0.05
        private const val MAX_RESPONSE_BODY_BYTES = 16 * 1024

        private val SENSITIVE_HEADER_NAMES = setOf(
            "set-cookie",
            "cookie",
            "authorization",
            "proxy-authorization",
            "x-api-key",
            "x-auth-token",
            "x-amz-security-token",
        )

        internal fun sanitizeResponseHeaders(headerFields: Map<String?, List<String>>?): String? {
            if (headerFields.isNullOrEmpty()) return null
            val obj = JSONObject()
            for ((rawKey, values) in headerFields) {
                if (rawKey.isNullOrBlank()) continue
                if (SENSITIVE_HEADER_NAMES.contains(rawKey.lowercase())) continue
                obj.put(rawKey, values.joinToString(", "))
            }
            return if (obj.length() == 0) null else obj.toString()
        }

        internal fun readCappedResponseBody(stream: InputStream?, maxBytes: Int): String? {
            if (stream == null) return null
            return try {
                stream.use { input ->
                    val out = ByteArrayOutputStream()
                    val buffer = ByteArray(4096)
                    var remaining = maxBytes
                    while (remaining > 0) {
                        val toRead = minOf(buffer.size, remaining)
                        val read = input.read(buffer, 0, toRead)
                        if (read <= 0) break
                        out.write(buffer, 0, read)
                        remaining -= read
                    }
                    String(out.toByteArray(), StandardCharsets.UTF_8)
                }
            } catch (_: Exception) {
                null
            }
        }
    }
}
