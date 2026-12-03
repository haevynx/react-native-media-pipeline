package com.mediapipeline

import android.os.Build
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.module.annotations.ReactModule
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.json.JSONObject

@ReactModule(name = NativeMediaPipelineSpec.NAME)
class MediaPipelineModule(
    reactContext: ReactApplicationContext,
) : NativeMediaPipelineSpec(reactContext) {

    private val workScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val stager = FileStager(reactContext.applicationContext)
    private val backgroundScheduler = WorkManagerTransferScheduler(reactContext.applicationContext)

    private val store: SQLiteStore = SQLiteStore(
        context = reactContext.applicationContext,
        onStorageRecovered = { event ->
            val map = Arguments.createMap().apply {
                putString("pipelineId", event.pipelineId)
                putString("reason", event.reason)
                if (event.backupPath != null) {
                    putString("backupPath", event.backupPath)
                }
            }
            emitOnStorageRecovered(map)
        },
    )

    private val engine: HttpTransferEngine = HttpTransferEngine(
        store = store,
        onProgress = { event ->
            val map = Arguments.createMap().apply {
                putString("pipelineId", event.pipelineId)
                putString("jobId", event.jobId)
                putString("nativeTaskId", event.nativeTaskId)
                putDouble("bytesSent", event.bytesSent.toDouble())
                putDouble("totalBytes", event.totalBytes.toDouble())
            }
            emitOnTransferProgress(map)
        },
        onStateChange = { event ->
            val map = Arguments.createMap().apply {
                putString("pipelineId", event.pipelineId)
                putString("jobId", event.jobId)
                putString("nativeTaskId", event.nativeTaskId)
                putString("status", event.status)
                if (event.httpStatus != null) {
                    putInt("httpStatus", event.httpStatus)
                }
                if (event.responseHeadersJson != null) {
                    putString("responseHeadersJson", event.responseHeadersJson)
                }
                if (event.responseBody != null) {
                    putString("responseBody", event.responseBody)
                }
                if (event.errorCode != null) {
                    putString("errorCode", event.errorCode)
                }
                if (event.errorMessage != null) {
                    putString("errorMessage", event.errorMessage)
                }
            }
            emitOnTransferStateChange(map)
        },
    )

    override fun invalidate() {
        super.invalidate()
        engine.shutdown()
        workScope.cancel()
        store.close()
    }

    override fun getCapabilities(promise: Promise) {
        val map = Arguments.createMap().apply {
            putString("platform", "android")
            putString("osVersion", Build.VERSION.RELEASE ?: Build.VERSION.SDK_INT.toString())
            putBoolean("supportsBackground", true)
            putBoolean("supportsPause", false)
            putBoolean("supportsMultipart", true)
            putInt("maxRecommendedConcurrency", 3)
        }
        promise.resolve(map)
    }

    override fun stageSourceFile(
        pipelineId: String,
        jobId: String,
        sourceUri: String,
        promise: Promise,
    ) {
        workScope.launch {
            try {
                val result = stager.stageSourceFile(pipelineId, jobId, sourceUri)
                val map = Arguments.createMap().apply {
                    putString("workingUri", result.workingUri)
                    putDouble("sizeBytes", result.sizeBytes.toDouble())
                }
                promise.resolve(map)
            } catch (e: Exception) {
                rejectPromise(promise, e)
            }
        }
    }

    override fun deleteWorkingFile(workingUri: String, promise: Promise) {
        workScope.launch {
            try {
                stager.deleteWorkingFile(workingUri)
                promise.resolve(null)
            } catch (e: Exception) {
                rejectPromise(promise, e)
            }
        }
    }

    override fun storeInitialize(pipelineId: String, configJson: String, promise: Promise) {
        workScope.launch {
            try {
                store.initialize(pipelineId, configJson)
                promise.resolve(null)
            } catch (e: Exception) {
                rejectPromise(promise, e)
            }
        }
    }

    override fun storeInsertJobIfAbsent(pipelineId: String, jobJson: String, promise: Promise) {
        workScope.launch {
            try {
                promise.resolve(store.insertJobIfAbsent(pipelineId, jobJson))
            } catch (e: Exception) {
                rejectPromise(promise, e)
            }
        }
    }

    override fun storeUpdateJobStatus(pipelineId: String, updateJson: String, promise: Promise) {
        workScope.launch {
            try {
                promise.resolve(store.updateJobStatus(pipelineId, updateJson))
            } catch (e: Exception) {
                rejectPromise(promise, e)
            }
        }
    }

    override fun storeGetJob(pipelineId: String, id: String, promise: Promise) {
        workScope.launch {
            try {
                promise.resolve(store.getJob(pipelineId, id))
            } catch (e: Exception) {
                rejectPromise(promise, e)
            }
        }
    }

    override fun storeListJobs(pipelineId: String, filterJson: String, promise: Promise) {
        workScope.launch {
            try {
                promise.resolve(store.listJobs(pipelineId, filterJson))
            } catch (e: Exception) {
                rejectPromise(promise, e)
            }
        }
    }

    override fun storeDeleteJobs(pipelineId: String, ids: ReadableArray, promise: Promise) {
        val idList = buildList(ids.size()) {
            for (i in 0 until ids.size()) {
                ids.getString(i)?.let { add(it) }
            }
        }
        workScope.launch {
            try {
                store.deleteJobs(pipelineId, idList)
                promise.resolve(null)
            } catch (e: Exception) {
                rejectPromise(promise, e)
            }
        }
    }

    override fun storeUpsertTransfer(pipelineId: String, transferJson: String, promise: Promise) {
        workScope.launch {
            try {
                store.upsertTransfer(pipelineId, transferJson)
                promise.resolve(null)
            } catch (e: Exception) {
                rejectPromise(promise, e)
            }
        }
    }

    override fun storeGetLatestTransferForJob(
        pipelineId: String,
        jobId: String,
        promise: Promise,
    ) {
        workScope.launch {
            try {
                promise.resolve(store.getLatestTransferForJob(pipelineId, jobId))
            } catch (e: Exception) {
                rejectPromise(promise, e)
            }
        }
    }

    override fun storeListTransfersForPipeline(pipelineId: String, promise: Promise) {
        workScope.launch {
            try {
                promise.resolve(store.listTransfersForPipeline(pipelineId))
            } catch (e: Exception) {
                rejectPromise(promise, e)
            }
        }
    }

    override fun storeRecordAttempt(pipelineId: String, attemptJson: String, promise: Promise) {
        workScope.launch {
            try {
                store.recordAttempt(pipelineId, attemptJson)
                promise.resolve(null)
            } catch (e: Exception) {
                rejectPromise(promise, e)
            }
        }
    }

    override fun storeListAttemptsForJob(pipelineId: String, jobId: String, promise: Promise) {
        workScope.launch {
            try {
                promise.resolve(store.listAttemptsForJob(pipelineId, jobId))
            } catch (e: Exception) {
                rejectPromise(promise, e)
            }
        }
    }

    override fun storePrune(
        pipelineId: String,
        retentionJson: String,
        nowMs: Double,
        promise: Promise,
    ) {
        workScope.launch {
            try {
                val deleted = store.prune(pipelineId, retentionJson, nowMs.toLong())
                promise.resolve(deleted)
            } catch (e: Exception) {
                rejectPromise(promise, e)
            }
        }
    }

    override fun startTransfer(pipelineId: String, request: ReadableMap, promise: Promise) {
        val params = try {
            parseTransferRequest(request)
        } catch (e: Exception) {
            rejectPromise(promise, e)
            return
        }
        val useBackground = request.hasKey("background") &&
            !request.isNull("background") &&
            request.getBoolean("background")
        val notifChannelId = if (request.hasKey("androidNotificationChannelId") && !request.isNull("androidNotificationChannelId")) {
            request.getString("androidNotificationChannelId")
        } else null
        val notifTitle = if (request.hasKey("androidNotificationTitle") && !request.isNull("androidNotificationTitle")) {
            request.getString("androidNotificationTitle")
        } else null
        val notifText = if (request.hasKey("androidNotificationText") && !request.isNull("androidNotificationText")) {
            request.getString("androidNotificationText")
        } else null

        workScope.launch {
            try {
                val nativeTaskId = if (useBackground) {
                    backgroundScheduler.enqueue(pipelineId, params, notifChannelId, notifTitle, notifText)
                } else {
                    engine.startTransfer(pipelineId, params)
                }
                val map = Arguments.createMap().apply {
                    putString("nativeTaskId", nativeTaskId)
                }
                promise.resolve(map)
            } catch (e: Exception) {
                rejectPromise(promise, e)
            }
        }
    }

    override fun cancelTransfer(pipelineId: String, nativeTaskId: String, promise: Promise) {
        workScope.launch {
            try {
                if (nativeTaskId.startsWith("android-bg-")) {
                    backgroundScheduler.cancel(pipelineId, nativeTaskId)
                } else {
                    engine.cancelTransfer(pipelineId, nativeTaskId)
                }
                promise.resolve(null)
            } catch (e: Exception) {
                rejectPromise(promise, e)
            }
        }
    }

    override fun getActiveTransfers(pipelineId: String, promise: Promise) {
        workScope.launch {
            try {
                val transfers = engine.getActiveTransfers(pipelineId) +
                    backgroundScheduler.getActiveTransfers(pipelineId)
                val array = Arguments.createArray()
                for (t in transfers) {
                    val map = Arguments.createMap().apply {
                        putString("pipelineId", t.pipelineId)
                        putString("jobId", t.jobId)
                        putString("nativeTaskId", t.nativeTaskId)
                        putString("nativeStatus", t.nativeStatus)
                        putDouble("bytesSent", t.bytesSent.toDouble())
                        putDouble("totalBytes", t.totalBytes.toDouble())
                        if (t.httpStatus != null) putInt("httpStatus", t.httpStatus)
                        if (t.responseHeadersJson != null) putString("responseHeadersJson", t.responseHeadersJson)
                        if (t.responseBody != null) putString("responseBody", t.responseBody)
                        if (t.errorCode != null) putString("errorCode", t.errorCode)
                        if (t.errorMessage != null) putString("errorMessage", t.errorMessage)
                    }
                    array.pushMap(map)
                }
                promise.resolve(array)
            } catch (e: Exception) {
                rejectPromise(promise, e)
            }
        }
    }

    private fun parseTransferRequest(map: ReadableMap): TransferRequestParams {
        val jobId = map.getString("jobId")
            ?: throw MediaPipelineNativeException.invalidSource("Missing jobId")
        val fileUri = map.getString("fileUri")
            ?: throw MediaPipelineNativeException.invalidSource("Missing fileUri")
        val url = map.getString("url")
            ?: throw MediaPipelineNativeException.invalidSource("Missing url")
        val method = map.getString("method") ?: "POST"
        val uploadType = map.getString("uploadType") ?: "binary"
        val fieldName = if (map.hasKey("fieldName") && !map.isNull("fieldName")) {
            map.getString("fieldName")
        } else {
            null
        }
        val fileName = map.getString("fileName") ?: "media.bin"
        val mimeType = map.getString("mimeType") ?: "application/octet-stream"
        val headersJson = if (map.hasKey("headersJson") && !map.isNull("headersJson")) {
            map.getString("headersJson")
        } else {
            null
        }
        val fieldsJson = if (map.hasKey("fieldsJson") && !map.isNull("fieldsJson")) {
            map.getString("fieldsJson")
        } else {
            null
        }
        val captureResponse = map.hasKey("captureResponse") &&
            !map.isNull("captureResponse") &&
            map.getBoolean("captureResponse")

        return TransferRequestParams(
            jobId = jobId,
            fileUri = fileUri,
            url = url,
            method = method,
            uploadType = uploadType,
            fieldName = fieldName,
            fileName = fileName,
            mimeType = mimeType,
            headers = parseStringMap(headersJson),
            fields = fieldsJson?.let { parseStringMap(it) },
            captureResponse = captureResponse,
        )
    }

    private fun parseStringMap(rawJson: String?): Map<String, String> {
        if (rawJson.isNullOrBlank()) return emptyMap()
        val obj = JSONObject(rawJson)
        val result = mutableMapOf<String, String>()
        val keys = obj.keys()
        while (keys.hasNext()) {
            val k = keys.next()
            if (!obj.isNull(k)) {
                result[k] = obj.getString(k)
            }
        }
        return result
    }

    private fun rejectPromise(promise: Promise, error: Exception) {
        if (error is MediaPipelineNativeException) {
            promise.reject(error.code, error.message, error)
        } else {
            promise.reject("UNKNOWN", error.message ?: "Unknown native error", error)
        }
    }
}
