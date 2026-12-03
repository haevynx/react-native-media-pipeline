package com.mediapipeline.image;

import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReadableMap;
import com.facebook.react.turbomodule.core.interfaces.TurboModule;
import javax.annotation.Nonnull;

/**
 * Standalone compile-time mirror of the React Native Codegen spec for
 * NativeMediaPipelineImageProcessor. Only included when rootProject == project.
 */
public abstract class NativeMediaPipelineImageProcessorSpec extends ReactContextBaseJavaModule
    implements TurboModule {

  public static final String NAME = "MediaPipelineImageProcessor";

  public NativeMediaPipelineImageProcessorSpec(ReactApplicationContext reactContext) {
    super(reactContext);
  }

  @Override
  @Nonnull
  public String getName() {
    return NAME;
  }

  public abstract void processImage(ReadableMap request, Promise promise);

  public abstract void cancelProcessing(String pipelineId, String jobId, Promise promise);

  public abstract void getImageMetadata(String inputUri, Promise promise);
}
