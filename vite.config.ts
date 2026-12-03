import { resolve } from 'node:path';
import { defineConfig } from 'vite';

const root = import.meta.dirname;

export default defineConfig({
  root: resolve(root, 'src/renderer'),
  publicDir: resolve(root, 'assets'),
  base: './',
  build: { outDir: resolve(root, 'dist'), emptyOutDir: true, chunkSizeWarningLimit: 2000 },
});
