import { Buffer } from 'node:buffer';
import { createPrivateKey, sign } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { canonical } from '../runtime/release.mjs';
import { validateMigrationPolicy } from '../runtime/platform-migration-policy.mjs';

try {
  const [policyFile, outputFile, ...rest] = process.argv.slice(2);
  const keyFile = process.env.AURIGA_DESKTOP_SIGNING_KEY_FILE;
  if (!keyFile || !policyFile || !outputFile || rest.length)
    throw new Error(
      'Set AURIGA_DESKTOP_SIGNING_KEY_FILE and pass the unsigned policy path and the output path',
    );
  const body = validateMigrationPolicy(
    JSON.parse(readFileSync(policyFile, 'utf8')),
  );
  const key = createPrivateKey(readFileSync(keyFile));
  if (key.asymmetricKeyType !== 'ed25519')
    throw new Error('an Ed25519 Desktop release key is required');
  const signature = sign(null, Buffer.from(canonical(body)), key).toString(
    'base64url',
  );
  writeFileSync(outputFile, JSON.stringify({ ...body, signature }) + '\n', {
    flag: 'wx',
    mode: 0o600,
  });
} catch (error) {
  console.error(
    error?.code
      ? 'Desktop HTTPS migration signing failed while accessing its inputs or output'
      : error.message,
  );
  process.exitCode = 1;
}
