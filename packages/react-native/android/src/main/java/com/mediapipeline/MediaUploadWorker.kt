package com.mediapipeline

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.content.pm.ServiceInfo
import android.os.Build
import androidx.work.CoroutineWorker
import androidx.work.ForegroundInfo
import androidx.work.WorkerParameters
import kotlinx.coroutines.CompletableDeferred
import kotlin.math.abs

class MediaUploadWorker(
    appContext: Context,
    params: WorkerParameters,
) : CoroutineWorker(appContext, params) {

    companion object {
        const val KEY_PIPELINE_ID = "pipelineId"
        const val KEY_JOB_ID = "jobId"
        const val KEY_NATIVE_TASK_ID = "nativeTaskId"
        const val KEY_NOTIF_CHANNEL_ID = "notificationChannelId"
        const val KEY_NOTIF_TITLE = "notificationTitle"
        const val KEY_NOTIF_TEXT = "notificationText"
        private const val DEFAULT_CHANNEL_ID = "media_pipeline_uploads"
    }

    override suspend fun doWork(): Result {
        val pipelineId = inputData.getString(KEY_PIPELINE_ID) ?: return Result.failure()
        val jobId = inputData.getString(KEY_JOB_ID) ?: return Result.failure()
        val nativeTaskId = inputData.getString(KEY_NATIVE_TASK_ID) ?: return Result.failure()

        val handoff = BackgroundRequestHandoff(applicationContext)
        val params = handoff.consumeAndDelete(pipelineId, nativeTaskId)
        if (params == null) {
            // Handoff was already consumed or cleared on process death; mark failed for JS reconciliation
            val store = SQLiteStore(applicationContext)
            try {
                store.initialize(pipelineId, "{}")
                store.upsertNativeTransferState(
                    pipelineId = pipelineId,
                    jobId = jobId,
                    nativeTaskId = nativeTaskId,
                    nativeStatus = "failed",
                    bytesSent = 0L,
                    totalBytes = 0L,
                    httpStatus = null,
                    responseHeadersSafeJson = null,
                    responseBodySafe = null,
                    errorCode = "NATIVE_TASK_NOT_FOUND",
                    errorMessageSafe = "Ephemeral request handoff unavailable after process restart",
                    nowMs = System.currentTimeMillis(),
                )
            } finally {
                store.close()
            }
            return Result.failure()
        }

        // Best-effort promotion to Foreground Service when notification options are provided
        val notifTitle = inputData.getString(KEY_NOTIF_TITLE)
        if (!notifTitle.isNullOrBlank()) {
            try {
                setForeground(
                    buildForegroundInfo(
                        channelId = inputData.getString(KEY_NOTIF_CHANNEL_ID) ?: DEFAULT_CHANNEL_ID,
                        title = notifTitle,
                        text = inputData.getString(KEY_NOTIF_TEXT) ?: "Uploading media...",
                        notificationId = abs(nativeTaskId.hashCode()).coerceAtLeast(1),
                    ),
                )
            } catch (_: Throwable) {
                // Continue as normal WorkManager task if FGS permission/quota is unavailable
            }
        }

        val store = SQLiteStore(applicationContext)
        val terminal = CompletableDeferred<String>()
        val engine = HttpTransferEngine(
            store = store,
            onProgress = {},
            onStateChange = { event ->
                if (!terminal.isCompleted) {
                    terminal.complete(event.status)
                }
            },
        )

        return try {
            store.initialize(pipelineId, "{}")
            engine.startTransfer(pipelineId, params)
            val status = terminal.await()
            if (status == "completed") Result.success() else Result.failure()
        } catch (_: Throwable) {
            Result.failure()
        } finally {
            engine.shutdown()
            store.close()
        }
    }

    private fun buildForegroundInfo(
        channelId: String,
        title: String,
        text: String,
        notificationId: Int,
    ): ForegroundInfo {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = applicationContext.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            if (nm != null && nm.getNotificationChannel(channelId) == null) {
                nm.createNotificationChannel(
                    NotificationChannel(channelId, "Media Uploads", NotificationManager.IMPORTANCE_LOW),
                )
            }
        }

        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(applicationContext, channelId)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(applicationContext)
        }
        val notification = builder
            .setContentTitle(title)
            .setContentText(text)
            .setSmallIcon(android.R.drawable.stat_sys_upload)
            .setOngoing(true)
            .build()

        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ForegroundInfo(notificationId, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } else {
            ForegroundInfo(notificationId, notification)
        }
    }
}
