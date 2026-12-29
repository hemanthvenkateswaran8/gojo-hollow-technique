import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    // MediaPipe WASM/model are served as static files from public/.
    assetsInlineLimit: 0,
  },
  server: {
    host: true,
  },
});
