import type { FileStagerAdapter, StagedFileResult } from '@rn-media-pipeline/core';
import NativeMediaPipeline, {
  type Spec as NativeMediaPipelineSpec,
} from '../specs/NativeMediaPipeline';

export class NativeFileStager implements FileStagerAdapter {
  private readonly nativeModule: NativeMediaPipelineSpec;

  constructor(nativeModule: NativeMediaPipelineSpec = NativeMediaPipeline) {
    this.nativeModule = nativeModule;
  }

  async stageSourceFile(
    pipelineId: string,
    jobId: string,
    sourceUri: string,
  ): Promise<StagedFileResult> {
    const result = await this.nativeModule.stageSourceFile(pipelineId, jobId, sourceUri);
    return {
      workingUri: result.workingUri,
      sizeBytes: result.sizeBytes,
    };
  }

  async deleteWorkingFile(workingUri: string): Promise<void> {
    await this.nativeModule.deleteWorkingFile(workingUri);
  }
}
