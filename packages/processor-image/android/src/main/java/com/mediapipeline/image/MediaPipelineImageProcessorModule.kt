package com.mediapipeline.image

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.module.annotations.ReactModule
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

@ReactModule(name = NativeMediaPipelineImageProcessorSpec.NAME)
class MediaPipelineImageProcessorModule(
    reactContext: ReactApplicationContext,
) : NativeMediaPipelineImageProcessorSpec(reactContext) {

    private val engine = ImageProcessorEngine(reactContext.applicationContext)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    override fun processImage(request: ReadableMap, promise: Promise) {
        scope.launch {
            try {
                val pipelineId = request.getString("pipelineId")
                    ?: throw ImageProcessorNativeException.invalidSource("Missing pipelineId")
                val jobId = request.getString("jobId")
                    ?: throw ImageProcessorNativeException.invalidSource("Missing jobId")
                val inputUri = request.getString("inputUri")
                    ?: throw ImageProcessorNativeException.invalidSource("Missing inputUri")
                val outputFileName = request.getString("outputFileName")
                    ?: throw ImageProcessorNativeException.invalidSource("Missing outputFileName")

                val allowedList = if (request.hasKey("allowedMimeTypes") && !request.isNull("allowedMimeTypes")) {
                    val arr = request.getArray("allowedMimeTypes")
                    if (arr != null) (0 until arr.size()).mapNotNull { arr.getString(it) } else null
                } else {
                    null
                }

                val nativeReq = NativeProcessImageRequest(
                    pipelineId = pipelineId,
                    jobId = jobId,
                    inputUri = inputUri,
                    outputFileName = outputFileName,
                    format = request.getString("format") ?: "jpeg",
                    quality = if (request.hasKey("quality")) request.getDouble("quality") else 0.82,
                    exifPolicy = request.getString("exifPolicy") ?: "strip",
                    maxWidth = if (request.hasKey("maxWidth") && !request.isNull("maxWidth")) request.getInt("maxWidth") else null,
                    maxHeight = if (request.hasKey("maxHeight") && !request.isNull("maxHeight")) request.getInt("maxHeight") else null,
                    maxInputBytes = if (request.hasKey("maxInputBytes") && !request.isNull("maxInputBytes")) {
                        request.getDouble("maxInputBytes").toLong()
                    } else {
                        null
                    },
                    allowedMimeTypes = allowedList,
                )

                val result = engine.processImage(nativeReq)
                val map = Arguments.createMap().apply {
                    putString("workingUri", result.workingUri)
                    putString("mimeType", result.mimeType)
                    putString("fileName", result.fileName)
                    putDouble("sizeBytes", result.sizeBytes.toDouble())
                    putInt("width", result.width)
                    putInt("height", result.height)
                    putBoolean("metadataModified", result.metadataModified)
                }
                promise.resolve(map)
            } catch (err: ImageProcessorNativeException) {
                promise.reject(err.code, err.message, err)
            } catch (err: Throwable) {
                promise.reject("PROCESSING_FAILED", err.message ?: "Image processing failed", err)
            }
        }
    }

    override fun cancelProcessing(pipelineId: String, jobId: String, promise: Promise) {
        engine.cancelProcessing(pipelineId, jobId)
        promise.resolve(null)
    }

    override fun getImageMetadata(inputUri: String, promise: Promise) {
        scope.launch {
            try {
                val meta = engine.getImageMetadata(inputUri)
                val map = Arguments.createMap().apply {
                    putString("mimeType", meta.mimeType)
                    putInt("width", meta.width)
                    putInt("height", meta.height)
                    putDouble("sizeBytes", meta.sizeBytes.toDouble())
                    putBoolean("hasExif", meta.hasExif)
                    if (meta.orientation != null) {
                        putInt("orientation", meta.orientation)
                    }
                }
                promise.resolve(map)
            } catch (err: ImageProcessorNativeException) {
                promise.reject(err.code, err.message, err)
            } catch (err: Throwable) {
                promise.reject("PROCESSING_FAILED", err.message ?: "Metadata extraction failed", err)
            }
        }
    }

    override fun invalidate() {
        super.invalidate()
        scope.cancel()
    }
}
