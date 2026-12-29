import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
const { chromium } = await import(
  process.env.AURIGA_PLAYWRIGHT_MODULE ?? 'playwright'
);
process.chdir(fileURLToPath(new URL('../../', import.meta.url)));

async function readMark(name) {
  const source = (await fs.readFile('assets/brand/' + name, 'utf8'))
    .trim()
    .replace(/>\s+</g, '><');
  const [, transform, d] = source.match(
    /transform="([^"]+)"><path d="([^"]+)"/,
  );
  if (
    !source.includes('viewBox="0 0 240 240"') ||
    /'|<rect|<image|<use/.test(source)
  )
    throw new Error('Unexpected brand artwork: ' + name);
  return { source, transform, d };
}

const normal = await readMark('auriga-dsh-icon.svg');
const small = await readMark('auriga-dsh-small.svg');
const white = (svg) => svg.replaceAll('#000000', '#ffffff');
const adaptive = (svg) =>
  svg.replace(
    '><g ',
    '><style>@media (prefers-color-scheme:dark){g,text{fill:#fff}}</style><g ',
  );
const favicon = adaptive(small.source);
const publicFiles = [
  'favicon.svg',
  'favicon-white.svg',
  'favicon-32.png',
  'favicon-32-white.png',
  'apple-touch-icon.png',
  'apple-touch-icon-white.png',
];
await fs.writeFile('assets/brand/favicon.svg', favicon + '\n');
await fs.writeFile(
  'assets/brand/favicon-white.svg',
  white(small.source) + '\n',
);
const lockup =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 284 64" role="img" aria-label="Auriga DSH">' +
  '<g fill="#000000"><svg width="64" height="64" viewBox="0 0 240 240">' +
  '<path transform="' +
  normal.transform +
  '" d="' +
  normal.d +
  '"/></svg></g>' +
  '<text x="74" y="44" fill="#000000" font-size="36" font-weight="600" font-family="Segoe UI,Arial,sans-serif">Auriga DSH</text></svg>';
await fs.writeFile(
  'assets/brand/auriga-dsh-wordmark.svg',
  adaptive(lockup) + '\n',
);

// Web components and the separately served DSH entries cannot share imports.
// Generate plain path attributes so the host surface controls the ink.
for (const file of [
  'web/shared/src/BrandMark.vue',
  'clients/dsh-plugin/src/client.js',
  'clients/dsh-plugin/src/settings/icons.js',
  'web/shared/src/native-login/index.js',
]) {
  let source = await fs.readFile(file, 'utf8');
  const isLogin = file.endsWith('/native-login/index.js');
  if (!isLogin) {
    for (const [name, { transform, d }] of [
      ['brandPath', normal],
      ['smallBrandPath', small],
    ]) {
      const marker = new RegExp('^( *)const ' + name + ' = \\{[^}]*\\};', 'm');
      if (!marker.test(source)) throw new Error(file + ': ' + name);
      source = source.replace(
        marker,
        (_, pad) =>
          pad +
          'const ' +
          name +
          ' = {\n' +
          pad +
          "  transform: '" +
          transform +
          "',\n" +
          pad +
          "  d: '" +
          d +
          "',\n" +
          pad +
          '};',
      );
    }
  }
  if (isLogin || file.endsWith('/client.js')) {
    const marker = /^( *)const brandSvg =\s*'[^']*';/m;
    if (!marker.test(source)) throw new Error(file);
    source = source.replace(
      marker,
      (_, pad) =>
        pad +
        'const brandSvg =\n' +
        pad +
        "  '" +
        (isLogin ? small.source : favicon) +
        "';",
    );
  }
  await fs.writeFile(file, source);
}

const browser = await chromium.launch({ channel: 'msedge', headless: true });
try {
  const page = await browser.newPage();
  function encodeIcoDib(size, rgba) {
    const xorSize = size * size * 4;
    const andStride = Math.ceil(size / 32) * 4;
    const andSize = andStride * size;
    const buf = Buffer.alloc(40 + xorSize + andSize);
    buf.writeUInt32LE(40, 0);
    buf.writeInt32LE(size, 4);
    buf.writeInt32LE(size * 2, 8);
    buf.writeUInt16LE(1, 12);
    buf.writeUInt16LE(32, 14);
    buf.writeUInt32LE(0, 16);
    buf.writeUInt32LE(xorSize + andSize, 20);
    const xorOffset = 40;
    const andOffset = 40 + xorSize;
    for (let y = 0; y < size; y++) {
      const srcRow = (size - 1 - y) * size * 4;
      const dstXorRow = xorOffset + y * size * 4;
      const dstAndRow = andOffset + y * andStride;
      for (let x = 0; x < size; x++) {
        const s = srcRow + x * 4;
        const d = dstXorRow + x * 4;
        buf[d] = rgba[s + 2];
        buf[d + 1] = rgba[s + 1];
        buf[d + 2] = rgba[s];
        buf[d + 3] = rgba[s + 3];
        if (rgba[s + 3] === 0) {
          buf[dstAndRow + (x >> 3)] |= 1 << (7 - (x & 7));
        }
      }
    }
    return buf;
  }

  for (const inverse of [false, true]) {
    const suffix = inverse ? '-white' : '';
    const frames = [];
    for (const size of [16, 20, 24, 28, 32, 40, 48, 64, 128, 180, 256]) {
      const svg = (size <= 24 ? small : normal).source;
      const { png, rgba } = await page.evaluate(
        async ({ source, dim }) => {
          const image = new globalThis.Image();
          image.src =
            'data:image/svg+xml,' +
            encodeURIComponent(
              source.replace('<svg ', `<svg width="${dim}" height="${dim}" `),
            );
          await image.decode();
          const canvas = globalThis.document.createElement('canvas');
          canvas.width = canvas.height = dim;
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          ctx.drawImage(image, 0, 0, dim, dim);
          return {
            png: canvas.toDataURL('image/png').split(',')[1],
            rgba:
              dim < 180
                ? Array.from(ctx.getImageData(0, 0, dim, dim).data)
                : null,
          };
        },
        { source: inverse ? white(svg) : svg, dim: size },
      );
      const bytes = Buffer.from(png, 'base64');
      const name = {
        32: 'favicon-32',
        180: 'apple-touch-icon',
        256: 'auriga-dsh',
      }[size];
      if (name) await fs.writeFile(`assets/brand/${name}${suffix}.png`, bytes);
      if (size !== 180)
        frames.push({
          size,
          data: size === 256 ? bytes : encodeIcoDib(size, rgba),
        });
    }
    const header = Buffer.alloc(6 + 16 * frames.length);
    header.writeUInt16LE(1, 2);
    header.writeUInt16LE(frames.length, 4);
    let offset = header.length;
    frames.forEach(({ size, data }, i) => {
      const p = 6 + i * 16;
      header[p] = size === 256 ? 0 : size;
      header[p + 1] = header[p];
      header.writeUInt16LE(1, p + 4);
      header.writeUInt16LE(32, p + 6);
      header.writeUInt32LE(data.length, p + 8);
      header.writeUInt32LE(offset, p + 12);
      offset += data.length;
    });
    await fs.writeFile(
      'assets/brand/auriga-dsh' + suffix + '.ico',
      Buffer.concat([header, ...frames.map((f) => f.data)]),
    );
  }
  for (const app of ['portal', 'admin']) {
    const dest = `web/${app}/public/brand`;
    await fs.mkdir(dest, { recursive: true });
    for (const f of publicFiles)
      await fs.copyFile(`assets/brand/${f}`, `${dest}/${f}`);
  }
} finally {
  await browser.close();
}
