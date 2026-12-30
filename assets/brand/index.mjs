import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = dirname(fileURLToPath(import.meta.url));
export const artwork = ['auriga-dsh-icon.svg', 'auriga-dsh-small.svg'];
export const publicFiles = [
  'favicon-32.png',
  'favicon-32-white.png',
  'favicon.svg',
  'favicon-white.svg',
  'apple-touch-icon.png',
  'apple-touch-icon-white.png',
];

// The launcher, setup stub, tray and shortcut cache must share these files.
export const desktopIcons = ['', '-white'].map((suffix) => ({
  suffix,
  windows: join(dir, `auriga-dsh${suffix}.ico`),
  linux: join(dir, `auriga-dsh${suffix}.png`),
  installedName: `auriga${suffix}`,
}));
export const [defaultIcon, inverseIcon] = desktopIcons;

export function brandManifest() {
  const files = [
    ...artwork,
    'auriga-dsh-wordmark.svg',
    ...publicFiles,
    ...desktopIcons.flatMap(({ windows, linux }) => [windows, linux]),
  ];
  const hashes = {};
  for (const file of files) {
    const name = basename(file);
    const bytes = readFileSync(join(dir, name));
    hashes[name] = createHash('sha256')
      .update(
        name.endsWith('.svg')
          ? bytes.toString().replaceAll('\r\n', '\n')
          : bytes,
      )
      .digest('hex');
  }
  const version = createHash('sha256')
    .update(JSON.stringify(hashes))
    .digest('hex')
    .slice(0, 12);
  return { version, hashes };
}

export function checkBrandManifest() {
  const expected = JSON.parse(
    readFileSync(join(dir, 'generated.json'), 'utf8'),
  );
  if (JSON.stringify(brandManifest()) !== JSON.stringify(expected)) {
    throw new Error(
      'Brand assets have changed. Run pnpm gen:brand and commit all generated files.',
    );
  }
}
