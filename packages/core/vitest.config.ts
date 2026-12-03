import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const currentDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@rn-media-pipeline/testing': path.resolve(currentDir, '../testing/src/index.ts'),
    },
  },
});
