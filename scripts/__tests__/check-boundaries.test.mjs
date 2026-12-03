import assert from 'node:assert/strict';
import test from 'node:test';
import { checkCoreImports } from '../check-boundaries.mjs';

test('fails when a file under packages/core/src/ imports react-native', () => {
  const result = checkCoreImports([
    {
      path: 'packages/core/src/pipeline.ts',
      content: "import { Platform } from 'react-native';\nexport const os = Platform.OS;\n",
    },
  ]);

  assert.equal(result.ok, false);
  assert.equal(result.violations.length, 1);
  assert.match(result.violations[0].specifier, /react-native/);
});

test('fails when a file under packages/core/src/ imports @rn-media-pipeline/react-native', () => {
  const result = checkCoreImports([
    {
      path: 'packages/core/src/index.ts',
      content: "export { createMediaPipeline } from '@rn-media-pipeline/react-native';\n",
    },
  ]);

  assert.equal(result.ok, false);
  assert.equal(result.violations.length, 1);
  assert.match(result.violations[0].specifier, /@rn-media-pipeline\/react-native/);
});

test('fails on sqlite, @aws-sdk, concrete adapters, and dynamic/require imports', () => {
  const result = checkCoreImports([
    {
      path: 'packages/core/src/storage.ts',
      content: [
        "import * as SQLite from 'expo-sqlite';",
        "import { S3Client } from '@aws-sdk/client-s3';",
        "const adapter = require('@rn-media-pipeline/transport-s3');",
        "const proc = await import('@rn-media-pipeline/processor-image');",
      ].join('\n'),
    },
  ]);

  assert.equal(result.ok, false);
  assert.equal(result.violations.length, 4);
});

test('passes on pure TypeScript and relative imports (ignoring comments)', () => {
  const result = checkCoreImports([
    {
      path: 'packages/core/src/state-machine.ts',
      content: [
        '// Never import react-native or @rn-media-pipeline/react-native here.',
        '/* Also ignore sqlite and @aws-sdk/client-s3 in comments */',
        "import type { MediaJob, JobStatus } from './types.js';",
        "import { InvalidStateTransitionError } from './errors.js';",
        'export const isReady = (s: JobStatus): boolean => s === "ready";',
      ].join('\n'),
    },
  ]);

  assert.equal(result.ok, true);
  assert.deepEqual(result.violations, []);
});

test('forbids @rn-media-pipeline/testing in core production source but allows it in core __tests__', () => {
  const prodResult = checkCoreImports([
    {
      path: 'packages/core/src/pipeline.ts',
      content: "import { FakeClock } from '@rn-media-pipeline/testing';\n",
    },
  ]);
  assert.equal(prodResult.ok, false);
  assert.equal(prodResult.violations.length, 1);

  const testResult = checkCoreImports([
    {
      path: 'packages/core/src/__tests__/pipeline.test.ts',
      content: "import { FakeClock } from '@rn-media-pipeline/testing';\n",
    },
  ]);
  assert.equal(testResult.ok, true);
  assert.deepEqual(testResult.violations, []);
});
