package com.mediapipeline

import android.content.Context
import org.json.JSONObject
import java.io.File

/**
 * App-private, ephemeral handoff store for Android WorkManager background transfers.
 *
 * Ensures Authorization headers, cookies, and short-lived presigned URLs are NEVER
 * written to WorkManager's persisted Data/SQLite database. Each handoff file is created
 * owner-readable/writable only (0600) and deleted immediately once consumed or cancelled.
 */
class BackgroundRequestHandoff(context: Context) {
    private val baseDir = File(context.filesDir, "media_pipeline_handoff")

    fun write(pipelineId: String, nativeTaskId: String, params: TransferRequestParams): File {
        val safePipeline = sanitizeSegment(pipelineId)
        val safeTask = sanitizeSegment(nativeTaskId)
        val dir = File(baseDir, safePipeline).apply { mkdirs() }
        val file = File(dir, "$safeTask.json")

        val json = JSONObject().apply {
            put("jobId", params.jobId)
            put("fileUri", params.fileUri)
            put("url", params.url)
            put("method", params.method)
            put("uploadType", params.uploadType)
            if (params.fieldName != null) put("fieldName", params.fieldName)
            put("fileName", params.fileName)
            put("mimeType", params.mimeType)
            put("headers", JSONObject(params.headers))
            if (params.fields != null) put("fields", JSONObject(params.fields))
            put("captureResponse", params.captureResponse)
        }

        file.writeText(json.toString(), Charsets.UTF_8)
        // Enforce owner-only permissions (0600)
        file.setReadable(false, false)
        file.setWritable(false, false)
        file.setReadable(true, true)
        file.setWritable(true, true)
        return file
    }

    fun consumeAndDelete(pipelineId: String, nativeTaskId: String): TransferRequestParams? {
        val file = fileFor(pipelineId, nativeTaskId)
        if (!file.exists()) return null
        val content = try {
            file.readText(Charsets.UTF_8)
        } finally {
            file.delete()
        }
        return parseJson(content)
    }

    fun delete(pipelineId: String, nativeTaskId: String) {
        val file = fileFor(pipelineId, nativeTaskId)
        if (file.exists()) {
            file.delete()
        }
    }

    private fun fileFor(pipelineId: String, nativeTaskId: String): File {
        val safePipeline = sanitizeSegment(pipelineId)
        val safeTask = sanitizeSegment(nativeTaskId)
        return File(File(baseDir, safePipeline), "$safeTask.json")
    }

    private fun sanitizeSegment(segment: String): String {
        val cleaned = segment.replace(Regex("[^a-zA-Z0-9._-]"), "_")
        return if (cleaned.isEmpty() || cleaned == "." || cleaned == "..") "default" else cleaned
    }

    private fun parseJson(raw: String): TransferRequestParams {
        val obj = JSONObject(raw)
        val headersObj = obj.optJSONObject("headers")
        val headers = mutableMapOf<String, String>()
        if (headersObj != null) {
            val keys = headersObj.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                if (!headersObj.isNull(k)) headers[k] = headersObj.getString(k)
            }
        }
        val fieldsObj = obj.optJSONObject("fields")
        val fields = if (fieldsObj != null) {
            val map = mutableMapOf<String, String>()
            val keys = fieldsObj.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                if (!fieldsObj.isNull(k)) map[k] = fieldsObj.getString(k)
            }
            map
        } else {
            null
        }

        return TransferRequestParams(
            jobId = obj.getString("jobId"),
            fileUri = obj.getString("fileUri"),
            url = obj.getString("url"),
            method = obj.optString("method", "POST"),
            uploadType = obj.optString("uploadType", "binary"),
            fieldName = if (obj.has("fieldName") && !obj.isNull("fieldName")) obj.getString("fieldName") else null,
            fileName = obj.optString("fileName", "media.bin"),
            mimeType = obj.optString("mimeType", "application/octet-stream"),
            headers = headers,
            fields = fields,
            captureResponse = obj.optBoolean("captureResponse", false),
        )
    }
}
