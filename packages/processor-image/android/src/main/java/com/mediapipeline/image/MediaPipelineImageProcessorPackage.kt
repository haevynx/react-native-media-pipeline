package com.mediapipeline.image

import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider

class MediaPipelineImageProcessorPackage : BaseReactPackage() {
    override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? {
        return if (name == NativeMediaPipelineImageProcessorSpec.NAME) {
            MediaPipelineImageProcessorModule(reactContext)
        } else {
            null
        }
    }

    override fun getReactModuleInfoProvider(): ReactModuleInfoProvider {
        return ReactModuleInfoProvider {
            mapOf(
                NativeMediaPipelineImageProcessorSpec.NAME to ReactModuleInfo(
                    NativeMediaPipelineImageProcessorSpec.NAME,
                    MediaPipelineImageProcessorModule::class.java.name,
                    false,
                    false,
                    false,
                    true,
                ),
            )
        }
    }
}
