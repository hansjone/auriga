import { createPrivateKey, sign } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { canonical } from '../runtime/release.mjs';
import {
  SITE_TRUST_TYPE,
  siteRootPem,
  validateSiteTrust,
} from '../runtime/platform-site-trust.mjs';

try {
  const [origin, version, output, ...files] = process.argv.slice(2);
  const keyFile = process.env.AURIGA_DESKTOP_SIGNING_KEY_FILE;
  if (
    !keyFile ||
    !origin ||
    !version ||
    !output ||
    files.length < 1 ||
    files.length > 3
  )
    throw new Error(
      'Set AURIGA_DESKTOP_SIGNING_KEY_FILE and pass origin, version, output.json and one to three CA PEM files',
    );
  const body = {
    type: SITE_TRUST_TYPE,
    origin,
    version,
    roots: files.map((file) => siteRootPem(readFileSync(file, 'utf8'))),
  };
  validateSiteTrust(body);
  const key = createPrivateKey(readFileSync(keyFile));
  if (key.asymmetricKeyType !== 'ed25519')
    throw new Error('an Ed25519 Desktop release key is required');
  const signature = sign(null, Buffer.from(canonical(body)), key).toString(
    'base64url',
  );
  writeFileSync(output, JSON.stringify({ ...body, signature }) + '\n', {
    flag: 'wx',
    mode: 0o600,
  });
} catch (error) {
  console.error(
    error?.code ? 'Desktop site trust signing failed' : error.message,
  );
  process.exitCode = 1;
}
