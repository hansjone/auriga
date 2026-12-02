import { defineConfig } from 'vitest/config';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const marketLicense = readFileSync(
  new URL('./DSH-MARKET-LICENSE.txt', import.meta.url),
  'utf8',
);
export default defineConfig({
  esbuild: { legalComments: 'inline' },
  test: { environment: 'jsdom', css: true, clearMocks: true },
  build: {
    rollupOptions: {
      // The host loads this module directly. Preserve its exports and emit a
      // compact production file under the stable name used by signed packages.
      input: fileURLToPath(new URL('./src/index.ts', import.meta.url)),
      preserveEntrySignatures: 'strict',
      output: {
        format: 'es',
        entryFileNames: 'auriga-team-panel.js',
        banner: `/*!\n${marketLicense}\n*/`,
      },
    },
  },
});
