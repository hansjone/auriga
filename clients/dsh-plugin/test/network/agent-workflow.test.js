import test from 'node:test';
import assert from 'node:assert/strict';
import { workflow } from '../../src/network/tools/agent-workflow.js';

const agent = 'aur1:1.2.0';
const task = '查版本';
const run = async (req) => req;
test('精确姓名设备，重名及目录不完整拒发，按能力择优须授权且状态新鲜', async () => {
  const row = {
    ownerDisplayName: '张三',
    clientLabel: '开发机',
    systemAddress: agent,
    onlineState: 'online',
    statusObservedAt: new Date().toISOString(),
    selfReported: { observedAt: Date.now(), activeTasks: 2 },
  };
  const other = {
    ...row,
    systemAddress: 'aur1:1.3.0',
    selfReported: { observedAt: Date.now(), activeTasks: 1 },
  };
  const start = (fields, items, complete = true) =>
    workflow('delegate_task', { task, ...fields }, run, async () => ({
      items,
      complete,
    }));
  assert.equal((await start({ agent: '张三的开发机' }, [row])).target, agent);
  for (const [fields, items, complete] of [
    [{ agent: '张三' }, [row, other]],
    [{ agent: '张三' }, [row], false],
    [{ agent: '张' }, [row]],
    [{ capability: '测试' }, [row]],
    [
      { capability: '测试', autoSelect: true },
      [
        { ...row, onlineState: 'offline' },
        { ...other, statusObservedAt: '2020-01-01' },
      ],
    ],
  ]) {
    assert.equal((await start(fields, items, complete)).status, 'choose_agent');
  }
  assert.equal(
    (await start({ capability: '测试', autoSelect: true }, [row, other]))
      .target,
    other.systemAddress,
  );
  assert.equal(
    (
      await start(
        { agent, context: '约束', criteria: '验收', format: '表格' },
        [],
      )
    ).body.text,
    '查版本\n\n背景：约束\n\n验收标准：验收\n\n交付格式：表格',
  );
});
test('短引用和标题必须唯一，追问选择答复、插话或同任务续聊', async () => {
  const ref = '@abcd0000',
    row = {
      taskId: 'abcd0000-1',
      roundId: 'r1',
      title: task,
      status: 'running',
    };
  const reply = (fields = {}, rows = [row], input = {}) =>
    workflow(
      'manage_task',
      { action: 'reply', text: '补充', ref, ...input },
      async (req) =>
        req.action === 'list'
          ? { tasks: rows.map((x) => ({ ...x, ...fields })) }
          : req,
    );
  assert.equal((await reply()).action, 'steer');
  assert.equal((await reply({ questionId: 'q' })).action, 'answer');
  assert.equal(
    (await reply({ status: 'completed' }, [row], { ref: task }))
      .expectedRoundId,
    'r1',
  );
  assert.equal((await reply({ status: 'unknown' })).status, 'check_task');
  assert.equal(
    (await reply({}, [row], { roundId: 'expired' })).status,
    'check_task',
  );
  for (const name of [ref, task])
    assert.equal(
      (await reply({}, [row, { ...row, taskId: 'abcd0000-2' }], { ref: name }))
        .status,
      'choose_task',
    );
});
test('循环、未知依赖、重复键及访问器均在查找前拒绝', async () => {
  const a = { key: 'a', agent, task };
  let calls = 0;
  const bad = () => {
    calls++;
  };
  for (const tasks of [
    [a, a],
    [{ ...a, dependsOn: ['a'] }],
    [{ ...a, dependsOn: ['b'] }],
    [
      {
        ...a,
        get task() {
          bad();
          return task;
        },
      },
    ],
  ]) {
    await assert.rejects(workflow('delegate_task', { tasks }, bad, bad));
  }
  assert.equal(calls, 0);
});
