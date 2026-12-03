# @rn-media-pipeline/core

Platform-independent TypeScript orchestration engine for [`react-native-media-pipeline`](https://www.npmjs.com/package/react-native-media-pipeline).

- Zero React Native or native module dependencies (runs in plain Node.js)
- Deterministic 10-state job state machine
- Bounded upload (`concurrency`) and preparation (`prepareConcurrency`) scheduling
- Exponential backoff with full jitter and `Retry-After` support
- Startup reconciliation (Cases A–E) with strict `pipelineId` isolation
- Built-in secret redaction for headers, URLs, and error messages

## Documentation

See the main repository: https://github.com/haevynx/react-native-media-pipeline

## License

MIT
