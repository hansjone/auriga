import { readFileSync } from 'node:fs';

const { version } = JSON.parse(
  readFileSync(
    new URL('../../../assets/brand/generated.json', import.meta.url),
    'utf8',
  ),
) as { version: string };

export const brandLinks = [
  'favicon-32.png',
  'favicon-32-white.png',
  'favicon.svg',
  'favicon-white.svg',
  'apple-touch-icon.png',
  'apple-touch-icon-white.png',
].map((name) => `/brand/${name}?v=${version}`);
