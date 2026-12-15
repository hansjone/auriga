import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Buffer } from 'node:buffer';
import {
  publishArtifact,
  receiveArtifact,
  downloadArtifact,
  artifactList,
  attachmentInput,
} from '../../src/network/remote/artifacts.js';
async function collect(input) {
  const parts = [];
  const meta = await publishArtifact(
    { action: 'attach', name: '现场结果.zip', ...input },
    async (eventId, text) => {
      parts.push({ eventId, text });
    },
  );
  return { meta, parts };
}
test('跨帧结果仅在校验完整内容后可见，乱序、重复和轮次隔离', async () => {
  const data = randomBytes(512 * 1024).toString('base64');
  const { parts, meta } = await collect({ data });
  const row = {};
  const last = parts.shift();
  for (const part of parts.reverse()) {
    assert.ok(Buffer.byteLength(part.text) < 15000);
    receiveArtifact(row, part);
    receiveArtifact(row, part);
  }
  assert.deepEqual(artifactList(row), []);
  assert.throws(() => downloadArtifact(row, meta.id));
  receiveArtifact(row, last);
  assert.deepEqual(artifactList(row), [meta]);
  assert.deepEqual(downloadArtifact(row, meta.id), { name: meta.name, data });
  assert.throws(() => downloadArtifact({}, meta.id));
  const other = await collect({ text: 'extra' });
  assert.throws(() => receiveArtifact(row, other.parts[0]), /quota/);
});
test('附件输入不读取本机路径、访问器，拒绝不兼容的名称、非规范编码及损坏内容', async () => {
  let calls = 0;
  const input = { action: 'attach', name: '报告.txt', text: '报告' };
  for (const name of [
    '../file.txt',
    'log\\a.txt',
    'NUL.txt',
    'a.js',
    'a\u202etxt.zip',
    'name.zip:zone.txt',
    'data.exe',
    'a..',
  ])
    assert.throws(() => attachmentInput({ ...input, name }));
  assert.throws(() =>
    attachmentInput({
      ...input,
      get text() {
        calls++;
        return 'x';
      },
    }),
  );
  assert.equal(calls, 0);
  for (const data of [
    '',
    'Zg',
    'ZA==\n',
    randomBytes(512 * 1024 + 1).toString('base64'),
  ])
    assert.throws(() =>
      attachmentInput({ action: 'attach', name: input.name, data }),
    );
  const { parts, meta } = await collect(input);
  const row = {};
  assert.throws(() =>
    receiveArtifact(
      {},
      {
        text: JSON.stringify({
          ...JSON.parse(parts[0].text),
          data: 'AAAAAQAA',
        }),
      },
    ),
  );
  receiveArtifact(row, parts[0]);
  assert.equal(
    Buffer.from(downloadArtifact(row, meta.id).data, 'base64').toString(),
    '报告',
  );
  row.attachments[0].parts[0] = 'AAAAAAAA';
  assert.throws(() => downloadArtifact(row, meta.id));
});
