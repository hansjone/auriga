import assert from 'node:assert/strict';
import { crc32 } from 'node:zlib';

export function unzip(zip) {
  const end = zip.length - 22;
  assert.equal(zip.readUInt32LE(end), 0x06054b50);
  const directory = zip.readUInt32LE(end + 16);
  assert.equal(directory + zip.readUInt32LE(end + 12), end);
  const count = zip.readUInt16LE(end + 10);
  assert.equal(zip.readUInt16LE(end + 8), count);
  const entries = new Map();
  let offset = directory;
  for (let i = 0; i < count; i++) {
    assert.equal(zip.readUInt32LE(offset), 0x02014b50);
    const local = zip.readUInt32LE(offset + 42);
    assert.equal(zip.readUInt32LE(local), 0x04034b50);
    assert.equal(zip.readUInt16LE(local + 8), 0);
    const nameLength = zip.readUInt16LE(offset + 28);
    const filename = zip.toString(
      'ascii',
      offset + 46,
      offset + 46 + nameLength,
    );
    assert.equal(
      zip.toString('ascii', local + 30, local + 30 + nameLength),
      filename,
    );
    assert.equal(zip.readUInt16LE(local + 26), nameLength);
    const size = zip.readUInt32LE(offset + 24);
    assert.equal(size, zip.readUInt32LE(local + 22));
    assert.equal(size, zip.readUInt32LE(offset + 20));
    const body = zip.subarray(
      local + 30 + nameLength,
      local + 30 + nameLength + size,
    );
    assert.equal(crc32(body), zip.readUInt32LE(local + 14));
    assert.equal(crc32(body), zip.readUInt32LE(offset + 16));
    assert.ok(!entries.has(filename));
    entries.set(filename, body);
    offset += 46 + nameLength;
  }
  assert.equal(offset, end);
  return entries;
}
