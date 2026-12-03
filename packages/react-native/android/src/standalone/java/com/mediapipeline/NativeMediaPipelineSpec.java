package com.mediapipeline;

import com.facebook.proguard.annotations.DoNotStrip;
import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.bridge.ReadableArray;
import com.facebook.react.bridge.ReadableMap;
import com.facebook.react.turbomodule.core.interfaces.TurboModule;
import javax.annotation.Nonnull;

/**
 * Standalone-only mirror of the React Native Codegen-generated NativeMediaPipelineSpec.
 * Included ONLY when running standalone unit tests in packages/react-native/android
 * (rootProject == project). When linked into a React Native app, Codegen generates this class.
 */
public abstract class NativeMediaPipelineSpec extends ReactContextBaseJavaModule implements TurboModule {
    public static final String NAME = "MediaPipeline";

    public NativeMediaPipelineSpec(ReactApplicationContext reactContext) {
        super(reactContext);
    }

    @Override
    @Nonnull
    public String getName() {
        return NAME;
    }

    protected final void emitOnTransferProgress(ReadableMap value) {
        if (mEventEmitterCallback != null) {
            mEventEmitterCallback.invoke("onTransferProgress", value);
        }
    }

    protected final void emitOnTransferStateChange(ReadableMap value) {
        if (mEventEmitterCallback != null) {
            mEventEmitterCallback.invoke("onTransferStateChange", value);
        }
    }

    protected final void emitOnStorageRecovered(ReadableMap value) {
        if (mEventEmitterCallback != null) {
            mEventEmitterCallback.invoke("onStorageRecovered", value);
        }
    }

    @ReactMethod
    @DoNotStrip
    public abstract void getCapabilities(Promise promise);

    @ReactMethod
    @DoNotStrip
    public abstract void stageSourceFile(String pipelineId, String jobId, String sourceUri, Promise promise);

    @ReactMethod
    @DoNotStrip
    public abstract void deleteWorkingFile(String workingUri, Promise promise);

    @ReactMethod
    @DoNotStrip
    public abstract void storeInitialize(String pipelineId, String configJson, Promise promise);

    @ReactMethod
    @DoNotStrip
    public abstract void storeInsertJobIfAbsent(String pipelineId, String jobJson, Promise promise);

    @ReactMethod
    @DoNotStrip
    public abstract void storeUpdateJobStatus(String pipelineId, String updateJson, Promise promise);

    @ReactMethod
    @DoNotStrip
    public abstract void storeGetJob(String pipelineId, String id, Promise promise);

    @ReactMethod
    @DoNotStrip
    public abstract void storeListJobs(String pipelineId, String filterJson, Promise promise);

    @ReactMethod
    @DoNotStrip
    public abstract void storeDeleteJobs(String pipelineId, ReadableArray ids, Promise promise);

    @ReactMethod
    @DoNotStrip
    public abstract void storeUpsertTransfer(String pipelineId, String transferJson, Promise promise);

    @ReactMethod
    @DoNotStrip
    public abstract void storeGetLatestTransferForJob(String pipelineId, String jobId, Promise promise);

    @ReactMethod
    @DoNotStrip
    public abstract void storeListTransfersForPipeline(String pipelineId, Promise promise);

    @ReactMethod
    @DoNotStrip
    public abstract void storeRecordAttempt(String pipelineId, String attemptJson, Promise promise);

    @ReactMethod
    @DoNotStrip
    public abstract void storeListAttemptsForJob(String pipelineId, String jobId, Promise promise);

    @ReactMethod
    @DoNotStrip
    public abstract void storePrune(String pipelineId, String retentionJson, double nowMs, Promise promise);

    @ReactMethod
    @DoNotStrip
    public abstract void startTransfer(String pipelineId, ReadableMap request, Promise promise);

    @ReactMethod
    @DoNotStrip
    public abstract void cancelTransfer(String pipelineId, String nativeTaskId, Promise promise);

    @ReactMethod
    @DoNotStrip
    public abstract void getActiveTransfers(String pipelineId, Promise promise);
}
