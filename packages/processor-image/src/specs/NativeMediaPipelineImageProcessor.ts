import type { TurboModule } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

export interface NativeProcessImageRequest {
  pipelineId: string;
  jobId: string;
  inputUri: string;
  outputFileName: string;
  format: string;
  quality: number;
  exifPolicy: string;
  maxWidth?: number;
  maxHeight?: number;
  maxInputBytes?: number;
  allowedMimeTypes?: string[];
}

export interface NativeProcessImageResult {
  workingUri: string;
  mimeType: string;
  fileName: string;
  sizeBytes: number;
  width: number;
  height: number;
  metadataModified: boolean;
}

export interface NativeImageMetadataResult {
  mimeType: string;
  width: number;
  height: number;
  sizeBytes: number;
  orientation?: number;
  hasExif: boolean;
}

export interface Spec extends TurboModule {
  processImage(request: NativeProcessImageRequest): Promise<NativeProcessImageResult>;
  cancelProcessing(pipelineId: string, jobId: string): Promise<void>;
  getImageMetadata(inputUri: string): Promise<NativeImageMetadataResult>;
}

export default TurboModuleRegistry.getEnforcing<Spec>('MediaPipelineImageProcessor');
