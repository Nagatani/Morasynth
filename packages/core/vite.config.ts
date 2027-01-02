import { defineConfig } from 'vite';
import { resolve } from 'node:path';

export default defineConfig({
  build: {
    lib: {
      entry: {
        index: resolve(import.meta.dirname, 'src/index.ts'),
        synth: resolve(import.meta.dirname, 'src/synth.ts'),
      },
      formats: ['es'],
      fileName: (_format, entryName) => `${entryName}.js`,
    },
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: true,
    target: 'es2022',
    rollupOptions: {
      output: {
        // Keep synth.js completely independent of NLP/kuromoji chunks
        manualChunks(id) {
          if (id.includes('@patdx/kuromoji') || id.includes('/nlp/')) {
            return undefined;
          }
          return undefined;
        },
      },
    },
  },
});
