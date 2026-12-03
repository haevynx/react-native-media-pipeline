import { defineConfig } from 'tsup';

export default defineConfig([
  {
    entry: ['src/index.ts'],
    outDir: 'dist',
    format: ['esm', 'cjs'],
    dts: false,
    sourcemap: true,
    clean: true,
    target: 'es2022',
    external: ['@rn-media-pipeline/core', 'react', 'react-native', /^react-native\/.*/],
  },
  {
    entry: ['plugin/src/index.ts'],
    outDir: 'plugin/build',
    format: ['esm', 'cjs'],
    dts: false,
    sourcemap: true,
    clean: true,
    target: 'es2022',
  },
]);
