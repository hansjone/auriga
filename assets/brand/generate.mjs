import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
const { chromium } = await import(
  process.env.AURIGA_PLAYWRIGHT_MODULE ?? 'playwright'
);
process.chdir(fileURLToPath(new URL('../../', import.meta.url)));
const browser = await chromium.launch({ channel: 'msedge', headless: true });
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  const svg = await fs.readFile('assets/brand/auriga-dsh-icon.svg', 'utf8');
  const compact = svg.trim().replace(/>\s+</g, '><');
  await fs.writeFile('assets/brand/favicon.svg', compact + '\n');
  const wordmark = 'assets/brand/auriga-dsh-wordmark.svg';
  const label = (await fs.readFile(wordmark, 'utf8')).match(
    /<text .*?<\/text>/,
  )[0];
  await fs.writeFile(
    wordmark,
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 330 64" role="img" aria-label="Auriga DSH">' +
      compact.replace('<svg ', '<svg width="64" height="64" ') +
      label +
      '</svg>\n',
  );
  // Self-contained entries run in different hosts without shared asset routes.
  for (const file of [
    'clients/dsh-plugin/src/client.js',
    'clients/dsh-plugin/src/settings/icons.js',
    'web/shared/src/native-login/index.js',
  ]) {
    const source = await fs.readFile(file, 'utf8');
    const marker = /const brandSvg =\s*'[^']*';/;
    if (!marker.test(source) || compact.includes("'")) throw new Error(file);
    await fs.writeFile(
      file,
      source.replace(
        marker,
        () =>
          'const brandSvg =\n' +
          (file.endsWith('/client.js') ? '          ' : '  ') +
          "'" +
          compact +
          "';",
      ),
    );
  }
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

  const frames = [];
  for (const size of [16, 20, 24, 28, 32, 40, 48, 64, 128, 180, 256]) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(
      `<style>html,body{margin:0;width:100%;height:100%;overflow:hidden}svg{display:block;width:100%;height:100%}</style>${svg}`,
    );
    const png = await page.screenshot({ omitBackground: true });
    if (size === 32) await fs.writeFile('assets/brand/favicon-32.png', png);
    if (size === 180)
      await fs.writeFile('assets/brand/apple-touch-icon.png', png);
    if (size !== 180) {
      if (size === 256) {
        frames.push({ size, data: png });
      } else {
        const rgba = await page.evaluate(
          async ({ b64, dim }) => {
            const res = await globalThis.fetch(`data:image/png;base64,${b64}`);
            const bmp = await globalThis.createImageBitmap(await res.blob());
            const canvas = globalThis.document.createElement('canvas');
            canvas.width = dim;
            canvas.height = dim;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(bmp, 0, 0, dim, dim);
            bmp.close();
            return Array.from(ctx.getImageData(0, 0, dim, dim).data);
          },
          { b64: png.toString('base64'), dim: size },
        );
        frames.push({ size, data: encodeIcoDib(size, rgba) });
      }
    }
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
    'assets/brand/auriga-dsh.ico',
    Buffer.concat([header, ...frames.map((f) => f.data)]),
  );
  for (const app of ['portal', 'admin']) {
    const dest = `web/${app}/public/brand`;
    await fs.mkdir(dest, { recursive: true });
    for (const f of ['favicon.svg', 'favicon-32.png', 'apple-touch-icon.png'])
      await fs.copyFile(`assets/brand/${f}`, `${dest}/${f}`);
  }
} finally {
  await browser.close();
}
