import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(
  new URL('../src/client.js', import.meta.url),
  'utf8',
);

test('models use only native DSH settings, with no competing Auriga discovery or management card', () => {
  assert.doesNotMatch(
    source,
    /auriga-desktop-models|settings\.models\.footer|settings\.models\.provider-card|function DesktopModels|function ModelsSync/,
  );
  assert.doesNotMatch(
    source,
    /remote\.llm\.discoverModels|remote\.settings\.mutate/,
  );
});
