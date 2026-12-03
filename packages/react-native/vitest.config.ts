import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      react: fileURLToPath(new URL('./src/__tests__/__mocks__/react.ts', import.meta.url)),
    },
  },
});
