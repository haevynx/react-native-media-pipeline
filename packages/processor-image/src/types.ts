export type ImageOutputFormat = 'jpeg' | 'png' | 'webp' | 'original';

export type ExifPolicy = 'strip' | 'keep_orientation' | 'keep_all';

export const DEFAULT_ALLOWED_IMAGE_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
] as const;

export const DEFAULT_IMAGE_QUALITY = 0.82;
export const DEFAULT_EXIF_POLICY: ExifPolicy = 'strip';
export const DEFAULT_IMAGE_FORMAT: ImageOutputFormat = 'jpeg';

export interface ImageProcessorOptions {
  maxWidth?: number;
  maxHeight?: number;
  quality?: number;
  format?: ImageOutputFormat;
  exifPolicy?: ExifPolicy;
  maxInputBytes?: number;
  allowedMimeTypes?: readonly string[];
}

export interface ImageMetadata {
  mimeType: string;
  width: number;
  height: number;
  sizeBytes: number;
  orientation?: number;
  hasExif: boolean;
}
