import { defineConfig } from 'vitest/config';
import { readFileSync } from 'node:fs';

const marketLicense = readFileSync(
  new URL('./DSH-MARKET-LICENSE.txt', import.meta.url),
  'utf8',
);
export default defineConfig({
  esbuild: { legalComments: 'inline' },
  test: { environment: 'jsdom', css: true, clearMocks: true },
  build: {
    rollupOptions: {
      output: { banner: `/*!\n${marketLicense}\n*/` },
    },
    lib: {
      entry: 'src/index.ts',
      formats: ['es'],
      fileName: 'auriga-team-panel',
    },
  },
});
