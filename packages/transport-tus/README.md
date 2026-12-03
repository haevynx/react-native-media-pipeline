# @rn-media-pipeline/transport-tus

RFC-compliant **tus.io 1.0.0** resumable, chunked upload coordinator for [`react-native-media-pipeline`](https://github.com/haevynx/react-native-media-pipeline).

Works out of the box with **Supabase Storage**, **Cloudflare Stream**, **Mux**, **Vimeo**, and any tus 1.0.0 server.

## Install

```bash
npm install react-native-media-pipeline @rn-media-pipeline/transport-tus
```

## Features

- **Zero secret persistence:** Dynamic `resolveHeaders()` callback runs before every request.
- **Exact byte-offset resume:** Recovers server `Upload-Offset` via `HEAD` after network drops or app restarts.
- **Automatic `409 Conflict` resync:** Re-queries server offset and continues without failing the upload.
- **Pure JS UTF-8 metadata encoding:** Hermes/JSC/Node safe without Node `Buffer` polyfills.
- **Cancellation & server cleanup:** Supports `AbortSignal` and `DELETE` termination.

## Usage

```ts
import { createTusUploadCoordinator } from '@rn-media-pipeline/transport-tus';

const tus = createTusUploadCoordinator({
  endpoint: 'https://your-project.supabase.co/storage/v1/upload/resumable',
  chunkSizeBytes: 6 * 1024 * 1024, // 6 MiB
  resolveHeaders: async () => ({
    Authorization: `Bearer ${await authStore.getFreshAccessToken()}`,
  }),
});

const result = await tus.uploadFile({
  totalBytes: file.size,
  metadata: {
    bucketName: 'videos',
    objectName: 'clips/demo.mp4',
    contentType: 'video/mp4',
  },
  readChunk: async (offset, length) => readFileSlice(file.uri, offset, length),
  onUploadCreated: async (uploadUrl) => {
    // Persist uploadUrl to resume across restarts
    await saveResumeUrl(job.id, uploadUrl);
  },
  onProgress: ({ fraction }) => {
    console.log(`Uploaded ${Math.round(fraction * 100)}%`);
  },
});
```

## Documentation

Interactive Docs & Architecture Explorer: https://haevynx.github.io/react-native-media-pipeline/
