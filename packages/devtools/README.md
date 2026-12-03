# @rn-media-pipeline/devtools

Opt-in, local-only, redacted diagnostics collector for [`react-native-media-pipeline`](https://www.npmjs.com/package/react-native-media-pipeline).

- Bounded in-memory event ring buffer (`maxEvents`, default `200`)
- Automatically strips `Authorization`, cookies, and presigned URL query parameters from exported snapshots

```ts
import { createDiagnosticsCollector } from '@rn-media-pipeline/devtools';

const diagnostics = createDiagnosticsCollector(pipeline, { maxEvents: 200 });
const snapshot = await diagnostics.exportSnapshot();
```

## License

MIT
