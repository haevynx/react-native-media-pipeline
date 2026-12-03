# @rn-media-pipeline/processor-image

Optional OS-native image validation, downsampling, compression, and privacy-first EXIF processor for [`react-native-media-pipeline`](https://www.npmjs.com/package/react-native-media-pipeline).

- **iOS (Swift):** `ImageIO` (`CGImageSourceCreateThumbnailAtIndex` + `CGImageDestination`)
- **Android (Kotlin):** `BitmapFactory.Options.inSampleSize` + `android.media.ExifInterface` + `Bitmap.compress`
- Validates real file **magic bytes** (JPEG, PNG, WebP, HEIC/HEIF)
- Default `exifPolicy: 'strip'` rotates pixels upright and strips GPS/EXIF metadata
- Zero third-party native image library dependencies

```ts
import { createImageProcessor } from '@rn-media-pipeline/processor-image';

const processor = createImageProcessor({
  maxWidth: 1920,
  maxHeight: 1920,
  quality: 0.82,
  format: 'jpeg',
  exifPolicy: 'strip',
});
```

## License

MIT
