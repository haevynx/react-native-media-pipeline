# @rn-media-pipeline/transport-s3

S3-compatible presigned PUT/POST resolver, configurable response & SHA-256 checksum validator, and resumable multipart upload coordinator for [`react-native-media-pipeline`](https://www.npmjs.com/package/react-native-media-pipeline).

- Never embeds AWS credentials or secrets inside mobile apps
- Supports Presigned PUT (`mode: 'put'`) and Presigned POST (`mode: 'post'` with policy `fields`) via `createS3PresignedResolver`
- Configurable response validation via `createS3ResponseVerifier` (`requireEtag`, optional `expectedChecksumSha256` against `x-amz-checksum-sha256`, and `customVerify`)
- Resumable S3 multipart coordinator (`createS3MultipartCoordinator`, ≥ 5 MiB part size rule): pass a `sessionStore` (`load` / `save` / `remove`) to persist `uploadId` and completed part ETags across retries or app restarts, or omit `sessionStore` for single-run execution with automatic `abort()` on failure.

```ts
import {
  createS3PresignedResolver,
  createS3ResponseVerifier,
} from '@rn-media-pipeline/transport-s3';

const resolveRequest = createS3PresignedResolver({
  getPresignedUpload: async (job) => {
    const res = await fetchPresignedUploadFromBackend(job);
    return { mode: 'put', url: res.url, headers: res.headers };
  },
});

const verifyResponse = createS3ResponseVerifier({
  requireEtag: true, // set false if CORS does not expose ETag
  expectedChecksumSha256: async (ctx) => ctx.job.metadata?.sha256 as string | undefined,
});
```

## License

MIT
