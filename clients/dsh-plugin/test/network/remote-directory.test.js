import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { registerDirectoryTool } from '../../src/network/tools/directory.js';

function directory(list, profile) {
  const id = randomUUID();
  const session = { id, header: { id, cwd: '/work' } };
  const agent = { id, session };
  const ctx = {
    tools: { register: (entry) => entry },
    agents: new Map([[id, agent]]),
    sessions: new Map([[id, session]]),
    sessionPersistence: { identity: Symbol() },
    workspaceRegistry: { archivedSessionIds: [] },
  };
  const tool = registerDirectoryTool({
    ctx,
    realm: '1',
    list,
    profile,
    current() {},
  });
  return { id, ctx, lookup: (input) => tool.execute(input, { agent }) };
}
const windows = {
  systemAddress: 'aur1:1.1.0',
  displayName: 'Windows 测试机',
  ownerDisplayName: '李四',
  onlineState: 'online',
  statusObservedAt: '2026-12-15T10:00:00Z',
};
const other = {
  systemAddress: 'aur1:1.2.0',
  displayName: '总部',
  ownerDisplayName: '张三',
  onlineState: 'online',
  statusObservedAt: null,
};
const hq = {
  systemAddress: 'aur1:1.3.0',
  displayName: '运营助手',
  role: 'headquarters',
  description: '资源协调、系统测试',
  onlineState: 'unknown',
  statusObservedAt: null,
};
const card = {
  capabilities: '日志分析、系统测试',
  activeTasks: 1,
  observedAt: 1700000000000,
};
test('capability lookup combines device labels, verified system role descriptions and parent-bound self reports', async () => {
  const { id, lookup } = directory(
    async () => ({ items: [windows, other, hq] }),
    (address, parent) => {
      assert.equal(parent, id);
      return address === other.systemAddress
        ? { ...card, role: 'headquarters', secret: 'private' }
        : undefined;
    },
  );
  const machine = await lookup({ capability: 'windows' });
  assert.equal(machine.complete, true);
  assert.deepEqual(machine.items, [{ ...windows, onlineSource: 'directory' }]);
  const service = await lookup({ capability: '系统测试' });
  assert.equal(service.items.length, 2);
  assert.deepEqual(service.items[0], {
    ...other,
    onlineState: 'unknown',
    onlineSource: 'unknown',
    selfReported: card,
  });
  assert.deepEqual(service.items[1], { ...hq, onlineSource: 'unknown' });
  for (const input of [
    { query: '总部' },
    { role: 'headquarters' },
    { query: 'headquarters' },
  ]) {
    const filtered = await lookup({ ...input, capability: '系统测试' });
    assert.deepEqual(
      filtered.items.map((x) => x.systemAddress),
      [hq.systemAddress],
    );
  }
  assert.deepEqual(
    (await lookup({ query: '李四', capability: '日志分析' })).items,
    [],
  );
  assert.equal(
    (await lookup({ query: '张三', capability: '日志分析' })).items.length,
    1,
  );
  assert.deepEqual((await lookup({ capability: '张三' })).items, []);
});
test('capability search preserves incomplete results and late binding across pages', async () => {
  let visible = true;
  const { lookup } = directory(
    async (cursor) => {
      if (!cursor) return { items: [other], nextCursor: 'next' };
      visible = false;
      return { items: [hq] };
    },
    () => (visible ? card : undefined),
  );
  assert.deepEqual(await lookup({ capability: '日志' }), {
    items: [],
    complete: true,
  });
  let pages = 0;
  const bounded = directory(async () => ({
    items: ++pages === 1 ? [windows] : [],
    nextCursor: String(pages),
  }));
  const partial = await bounded.lookup({ capability: 'windows' });
  assert.equal(pages, 8);
  assert.equal(partial.complete, false);
  assert.equal(partial.items.length, 1);
  const many = directory(async () => ({
    items: Array.from({ length: 25 }, (_, i) => ({
      ...windows,
      systemAddress: 'aur1:1.' + (i + 1).toString(16) + '.0',
    })),
  }));
  const limit = await many.lookup({ capability: '测试机' });
  assert.equal(limit.complete, false);
  assert.equal(limit.items.length, 20);
});
test('capability lookups validate filters and avoid stale or malformed peer claims', async () => {
  let calls = 0;
  const { lookup, ctx, id } = directory(
    async () => {
      calls++;
      return { items: [windows] };
    },
    () => ({ ...card, capabilities: '日志\n分析' }),
  );
  for (const input of [
    { capability: ' ' },
    { capability: 5, query: 'Windows' },
    { capability: 'x'.repeat(161) },
    { capability: '测试', role: null },
    { capability: '测试', sessionId: id },
  ]) {
    assert.equal((await lookup(input)).code, 'common.validation_failed');
  }
  assert.equal(calls, 0);
  assert.deepEqual((await lookup({ capability: '日志' })).items, []);
  ctx.workspaceRegistry.archivedSessionIds.push(id);
  await assert.rejects(lookup({ capability: '日志' }));
});
