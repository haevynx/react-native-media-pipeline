# @rn-media-pipeline/transport-s3

S3-compatible presigned PUT/POST resolver, `ETag` verifier, and multipart upload coordinator for [`react-native-media-pipeline`](https://www.npmjs.com/package/react-native-media-pipeline).

- Never embeds AWS credentials or secrets inside mobile apps
- Supports Presigned PUT (`binary`), Presigned POST (`multipart` with policy `fields`), and S3 multipart uploads (≥ 5 MiB part size rule)

```ts
import { createS3PresignedResolver, verifyS3Response } from '@rn-media-pipeline/transport-s3';

const resolveRequest = createS3PresignedResolver({
  getPresignedUpload: async (job) => fetchPresignedUploadFromBackend(job),
});
```

## License

MIT
