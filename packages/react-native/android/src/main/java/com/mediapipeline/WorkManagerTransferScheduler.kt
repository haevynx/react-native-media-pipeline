package com.mediapipeline

import android.content.Context
import androidx.work.Constraints
import androidx.work.Data
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkInfo
import androidx.work.WorkManager
import java.util.UUID

class WorkManagerTransferScheduler(private val context: Context) {
    private val handoff = BackgroundRequestHandoff(context)

    companion object {
        fun pipelineTag(pipelineId: String): String = "media-pipeline:$pipelineId"
        fun taskTag(nativeTaskId: String): String = "media-pipeline-task:$nativeTaskId"
        fun jobTag(jobId: String): String = "media-pipeline-job:$jobId"
    }

    fun enqueue(
        pipelineId: String,
        params: TransferRequestParams,
        notificationChannelId: String?,
        notificationTitle: String?,
        notificationText: String?,
    ): String {
        val nativeTaskId = "android-bg-${UUID.randomUUID()}"
        handoff.write(pipelineId, nativeTaskId, params)

        // WorkManager Data contains ONLY non-sensitive identifiers and display strings
        val inputData = Data.Builder()
            .putString(MediaUploadWorker.KEY_PIPELINE_ID, pipelineId)
            .putString(MediaUploadWorker.KEY_JOB_ID, params.jobId)
            .putString(MediaUploadWorker.KEY_NATIVE_TASK_ID, nativeTaskId)
            .apply {
                if (notificationChannelId != null) {
                    putString(MediaUploadWorker.KEY_NOTIF_CHANNEL_ID, notificationChannelId)
                }
                if (notificationTitle != null) {
                    putString(MediaUploadWorker.KEY_NOTIF_TITLE, notificationTitle)
                }
                if (notificationText != null) {
                    putString(MediaUploadWorker.KEY_NOTIF_TEXT, notificationText)
                }
            }
            .build()

        val constraints = Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build()

        val request = OneTimeWorkRequestBuilder<MediaUploadWorker>()
            .setConstraints(constraints)
            .setInputData(inputData)
            .addTag(pipelineTag(pipelineId))
            .addTag(taskTag(nativeTaskId))
            .addTag(jobTag(params.jobId))
            .build()

        WorkManager.getInstance(context).enqueue(request)
        return nativeTaskId
    }

    fun cancel(pipelineId: String, nativeTaskId: String) {
        val wm = WorkManager.getInstance(context)
        val pTag = pipelineTag(pipelineId)
        val tTag = taskTag(nativeTaskId)
        val infos = wm.getWorkInfosByTag(tTag).get()
        for (info in infos) {
            if (info.tags.contains(pTag)) {
                wm.cancelWorkById(info.id)
                handoff.delete(pipelineId, nativeTaskId)
            }
        }
    }

    fun getActiveTransfers(pipelineId: String): List<NativeActiveTransferSnapshot> {
        val wm = WorkManager.getInstance(context)
        val infos = wm.getWorkInfosByTag(pipelineTag(pipelineId)).get()
        val active = mutableListOf<NativeActiveTransferSnapshot>()

        for (info in infos) {
            if (info.state == WorkInfo.State.ENQUEUED || info.state == WorkInfo.State.RUNNING) {
                val nativeTaskId = info.tags
                    .firstOrNull { it.startsWith("media-pipeline-task:") }
                    ?.removePrefix("media-pipeline-task:")
                    ?: continue
                val jobId = info.tags
                    .firstOrNull { it.startsWith("media-pipeline-job:") }
                    ?.removePrefix("media-pipeline-job:")
                    ?: continue

                active.add(
                    NativeActiveTransferSnapshot(
                        pipelineId = pipelineId,
                        jobId = jobId,
                        nativeTaskId = nativeTaskId,
                        nativeStatus = "running",
                        bytesSent = 0L,
                        totalBytes = 0L,
                    ),
                )
            }
        }
        return active
    }
}
