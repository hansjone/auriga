import { defineConfig } from 'vitest/config';
import vue from '@vitejs/plugin-vue';
export default defineConfig({
  plugins: [vue()],
  // Coalesce small shared modules without pulling whole views into the entry.
  build: {
    rollupOptions: { output: { experimentalMinChunkSize: 4096 } },
  },
  test: { environment: 'jsdom', clearMocks: true },
});
