import { createMemoryHistory, createRouter } from 'vue-router';
import { mount, flushPromises } from '@vue/test-utils';
import { beforeEach, expect, it, vi } from 'vitest';
import { createAurigaI18n, ApiError } from '@auriga/shared';
import View from './PlacementAdministration.vue';
const mock = vi.hoisted(() => ({
  history: vi.fn(),
  candidates: vi.fn(),
  preflight: vi.fn(),
  membership: vi.fn(),
  capacityStatus: vi.fn(),
  maintenanceImpacts: vi.fn(),
  create: vi.fn(),
  plan: vi.fn(),
  update: vi.fn(),
  start: vi.fn(),
  progress: vi.fn(),
  archiveStatus: vi.fn(),
  legacyAction: vi.fn(),
  recoverPool: vi.fn(),
}));
vi.mock('../../admin/api', () => ({
  adminApi: { membership: mock.membership },
}));
vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  placementAdminApi: mock,
}));
const memberId = '11111111-1111-4111-8111-111111111111',
  planId = '22222222-2222-4222-8222-222222222222';
const members = [
  {
    memberId,
    legacyInstanceId: '33333333-3333-4333-8333-333333333333',
    targetMode: 'dedicated' as const,
  },
];
const plan = {
  planId,
  revision: 1,
  state: 'draft',
  reason: 'maintenance',
  members,
};
async function view(query: Record<string, string> = {}, props = {}) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/runtime/maintenance', component: { template: '<div />' } },
      { path: '/:pathMatch(.*)*', component: { template: '<div />' } },
    ],
  });
  await router.push({ path: '/runtime/maintenance', query });
  await router.isReady();
  return mount(View, {
    props: { panel: 'all', wizard: false, ...props },
    global: {
      plugins: [createAurigaI18n('zh-CN'), router],
      stubs: { RouterLink: true },
    },
  });
}
type Wrapper = Awaited<ReturnType<typeof view>>;
async function click(wrapper: Wrapper, label: string) {
  await wrapper
    .findAll('button')
    .find((b) => b.text() === label)!
    .trigger('click');
  await flushPromises();
}
async function load(wrapper: Wrapper) {
  await click(wrapper, '打开计划');
}
beforeEach(() => {
  vi.clearAllMocks();
  mock.history.mockResolvedValue({
    items: [{ ...plan, started: false, memberCount: 1 }],
  });
  mock.candidates.mockResolvedValue({
    total: 2,
    items: [
      {
        memberId,
        displayName: '王芳',
        dedicatedEntitled: true,
        eligibility: 'eligible',
        currentMode: 'legacy',
        legacyInstances: [
          {
            instanceId: members[0].legacyInstanceId,
            name: '研发环境',
            phase: 'running',
            ready: true,
          },
        ],
      },
      {
        memberId: planId,
        displayName: '同名账号',
        currentMode: 'legacy',
        eligibility: 'multiple_legacy_instances',
        eligibilityReason: '存在多个旧实例',
        legacyInstances: [],
      },
    ],
  });
  mock.preflight.mockResolvedValue({
    items: [{ memberId, eligible: true, reason: '可迁移' }],
    capacityStatus: 'unknown',
  });
  mock.membership.mockResolvedValue({
    permissions: ['workspace.placements.read', 'workspace.placements.write'],
  });
  mock.capacityStatus.mockResolvedValue({ pools: [] });
  mock.maintenanceImpacts.mockResolvedValue({ impacts: [] });
  mock.plan.mockResolvedValue({ data: plan, etag: '"opaque-plan"' });
  mock.create.mockResolvedValue(plan);
  mock.update.mockResolvedValue(plan);
  mock.start.mockResolvedValue({
    planId,
    revision: 2,
    state: 'running',
    members: [
      {
        memberId,
        revision: 1,
        state: 'accepted',
        sessionsDiscarded: false,
        workspaceEmpty: false,
      },
    ],
  });
});
it('does not read capacity without permission', async () => {
  mock.membership.mockResolvedValue({ permissions: [] });
  const w = await view();
  await flushPromises();
  expect(mock.capacityStatus).not.toHaveBeenCalled();
  expect(mock.maintenanceImpacts).not.toHaveBeenCalled();
  expect(w.find('[role=alert]').exists()).toBe(false);
  expect(w.find('fieldset').exists()).toBe(false);
  expect(mock.candidates).not.toHaveBeenCalled();
  w.unmount();
});
it('shows migration history alone and opens the wizard without stacking both', async () => {
  const list = await view({}, { panel: 'migration', wizard: false });
  await flushPromises();
  expect(list.find('[aria-label=migration-history]').exists()).toBe(true);
  expect(list.find('#migration-wizard').exists()).toBe(false);
  expect(list.text()).toContain('创建迁移计划');
  list.unmount();
  const wizard = await view(
    { wizard: '1' },
    { panel: 'migration', wizard: true },
  );
  await flushPromises();
  expect(wizard.find('#migration-wizard').exists()).toBe(true);
  expect(wizard.find('[aria-label=migration-history]').exists()).toBe(false);
  expect(wizard.find('.admin-stepper').exists()).toBe(true);
  wizard.unmount();
});
it('keeps capacity error codes in technical details only', async () => {
  mock.capacityStatus.mockRejectedValue(
    new ApiError({
      status: 404,
      title: 'missing',
      code: 'common.not_found',
    }),
  );
  const w = await view({}, { panel: 'capacity' });
  await flushPromises();
  const alert = w.get('[role=alert]');
  expect(alert.text()).toContain('无法加载池容量');
  expect(alert.text()).toContain('容量未知');
  expect(alert.find('.admin-async-state__title').text()).not.toContain(
    'common.not_found',
  );
  expect(alert.find('details').text()).toContain('common.not_found');
  w.unmount();
});
it('renders normal capacity pools when the API returns a fresh snapshot', async () => {
  const now = Math.floor(Date.now() / 1000);
  mock.capacityStatus.mockResolvedValue({
    pools: [
      {
        physicalInstanceId: planId,
        mode: 'shared',
        state: 'ready',
        registered: 2,
        active: 1,
        memory: {
          usedBytes: 1024,
          limitBytes: 4096,
          observedAt: now,
          validUntil: now + 30,
        },
      },
    ],
  });
  const w = await view({}, { panel: 'capacity' });
  await flushPromises();
  expect(w.text()).toContain('登记');
  expect(w.text()).toContain('已就绪');
  expect(w.text()).toContain('1024 / 4096');
  expect(w.find('[role=alert]').exists()).toBe(false);
  w.unmount();
});
it('saves remain-dedicated lists without starting or deleting sessions', async () => {
  const w = await view({ memberId });
  await flushPromises();
  expect(mock.candidates).toHaveBeenCalledWith(
    '',
    0,
    expect.any(AbortSignal),
    memberId,
  );
  expect(w.findAll('input[type=checkbox]')[0].element).toHaveProperty(
    'checked',
    true,
  );
  expect(
    w.findAll('input[type=checkbox]')[1].attributes('disabled'),
  ).toBeDefined();
  await click(w, '目标与预检');
  await w.find('select').setValue('dedicated');
  await click(w, '重新预检');
  expect(w.text()).toContain('共享池容量未知');
  await click(w, '导出与维护窗口');
  await w.find('textarea').setValue('maintenance');
  await w.find('input[type=datetime-local]').setValue('2026-10-01T08:30');
  await click(w, '保存草稿');
  expect(mock.create).toHaveBeenCalledWith(
    {
      reason: 'maintenance',
      members,
      exportUntil: new Date('2026-10-01T08:30').getTime() / 1000,
    },
    expect.any(String),
    expect.any(AbortSignal),
  );
  expect(mock.start).not.toHaveBeenCalled();
  expect(w.text()).toContain('名单已保存');
  w.unmount();
});
it('blocks continuation when authoritative preflight finds changed ownership', async () => {
  mock.preflight.mockResolvedValue({
    items: [{ memberId, eligible: false, reason: '归属已变更' }],
    capacityStatus: 'unknown',
  });
  const w = await view({ memberId });
  await flushPromises();
  await click(w, '目标与预检');
  expect(w.text()).toContain('归属已变更');
  expect(
    w
      .findAll('button')
      .find((b) => b.text() === '导出与维护窗口')!
      .attributes('disabled'),
  ).toBeDefined();
  expect(mock.create).not.toHaveBeenCalled();
  w.unmount();
});
it('requires explicit export confirmation, preserves ETag, and treats 202 only as registered', async () => {
  const w = await view();
  await flushPromises();
  await load(w);
  await w.findAll('.auriga-hint-trigger').at(-1)!.trigger('click');
  expect(w.text()).toContain('审计记在被冒用者名下');
  expect(w.find('details').exists()).toBe(true);
  await click(w, '确认导出并开始重建');
  expect(mock.start).not.toHaveBeenCalled();
  await w.findAll('input[type=checkbox]')[0].setValue(true);
  expect(
    w
      .findAll('button')
      .find((b) => b.text() === '确认导出并开始重建')!
      .attributes('disabled'),
  ).toBeDefined();
  await w.findAll('input[type=checkbox]')[1].setValue(true);
  await click(w, '确认导出并开始重建');
  expect(mock.start).toHaveBeenCalledWith(
    planId,
    '"opaque-plan"',
    expect.any(String),
    expect.any(AbortSignal),
  );
  expect(w.text()).toContain('尚不代表完成');
  mock.progress.mockResolvedValue({
    etag: '"progress"',
    data: {
      planId,
      revision: 3,
      state: 'blocked',
      members: [
        {
          memberId,
          state: 'blocked',
          failureCode: 'stop-unconfirmed',
          revision: 1,
          sessionsDiscarded: false,
          workspaceEmpty: false,
        },
      ],
    },
  });
  await click(w, '读取进度');
  expect(w.text()).toContain('无法确认旧执行已停止');
  w.unmount();
});
it('retries an uncertain start with the same key and label, without automatic resend', async () => {
  mock.start.mockRejectedValueOnce(new Error('network'));
  const w = await view();
  await flushPromises();
  await load(w);
  await w.findAll('input[type=checkbox]')[0].setValue(true);
  expect(
    w
      .findAll('button')
      .find((b) => b.text() === '确认导出并开始重建')!
      .attributes('disabled'),
  ).toBeDefined();
  await w.findAll('input[type=checkbox]')[1].setValue(true);
  await click(w, '确认导出并开始重建');
  const args = mock.start.mock.calls[0];
  expect(mock.start).toHaveBeenCalledTimes(1);
  await click(w, '重试原请求');
  expect(mock.start.mock.calls[1]).toEqual(args);
  w.unmount();
});
it('clears stale ETag on 412 and requires reread before a new write', async () => {
  mock.start.mockRejectedValue(
    new ApiError({
      status: 412,
      title: 'changed',
      code: 'common.precondition_failed',
    }),
  );
  const w = await view();
  await flushPromises();
  await load(w);
  await w.findAll('input[type=checkbox]')[0].setValue(true);
  expect(
    w
      .findAll('button')
      .find((b) => b.text() === '确认导出并开始重建')!
      .attributes('disabled'),
  ).toBeDefined();
  await w.findAll('input[type=checkbox]')[1].setValue(true);
  await click(w, '确认导出并开始重建');
  expect(w.text()).toContain('重新读取权威状态');
  expect(
    w
      .findAll('button')
      .find((b) => b.text() === '确认导出并开始重建')!
      .attributes('disabled'),
  ).toBeDefined();
  w.unmount();
});
it('shows only fresh byte observations and marks stale or missing memory as unknown', async () => {
  const now = Math.floor(Date.now() / 1000);
  const pool = {
    physicalInstanceId: planId,
    registered: 3,
    active: 1,
    mode: 'shared',
    state: 'ready',
  };
  mock.capacityStatus.mockResolvedValueOnce({
    pools: [
      {
        ...pool,
        memory: {
          usedBytes: 0,
          limitBytes: 128,
          observedAt: now,
          validUntil: now + 30,
        },
      },
      {
        ...pool,
        physicalInstanceId: memberId,
        memory: {
          usedBytes: 41,
          limitBytes: 64,
          observedAt: now - 30,
          validUntil: now,
        },
      },
      {
        ...pool,
        physicalInstanceId: members[0].legacyInstanceId,
        mode: 'dedicated',
        state: 'blocked',
      },
    ],
  });
  const w = await view({}, { panel: 'capacity' });
  await flushPromises();
  expect(w.text()).toContain('0 / 128');
  expect(w.text()).not.toContain('41 / 64');
  expect(w.text()).toContain('未知 / 未知');
  expect(w.text()).toContain('暂无可信的最新内存观测');
  expect(w.text()).toContain('已阻塞');
  expect(mock.maintenanceImpacts).not.toHaveBeenCalled();
  w.unmount();
});
it('retains blocked impacts even when capacity fails, and does not couple retries', async () => {
  const impact = {
    operationId: 'op',
    physicalInstanceId: planId,
    reason: 'cancel-timeout',
    state: 'blocked',
    observedAt: 1,
    affected: [{ memberId }],
  };
  mock.capacityStatus.mockRejectedValueOnce(new Error('unavailable'));
  mock.maintenanceImpacts.mockResolvedValueOnce({ impacts: [impact] });
  const w = await view();
  await flushPromises();
  expect(w.text()).toContain('无法读取池状态，容量未知');
  expect(w.text()).toContain('停止未确认');
  await w
    .get('[aria-label=rebuild]')
    .findAll('button')
    .find((button) => button.text() === '刷新')!
    .trigger('click');
  await flushPromises();
  expect(mock.capacityStatus).toHaveBeenCalledTimes(1);
  expect(mock.maintenanceImpacts).toHaveBeenCalledTimes(2);
  expect(w.text()).toContain('停止未确认');
  expect(w.text()).toContain(memberId);
  w.unmount();
});
it('rejects a completed response that omitted the planned member', async () => {
  const w = await view();
  await flushPromises();
  mock.plan.mockResolvedValue({
    data: { ...plan, state: 'running' },
    etag: '"state"',
  });
  mock.progress.mockResolvedValue({
    etag: '"progress"',
    data: {
      planId,
      revision: 4,
      state: 'completed',
      members: [],
    },
  });
  await load(w);
  expect(w.text()).toContain('请求未完成');
  expect(
    w.findAll('[role=status]').some((v) => v.text().includes('全部成功')),
  ).toBe(false);
  w.unmount();
});
it('reads archive evidence separately and prepares an empty workspace without sending cleanup', async () => {
  const operationId = '44444444-4444-4444-8444-444444444444';
  const source = { ...members[0], targetMode: 'shared' };
  mock.plan.mockResolvedValue({
    data: { ...plan, state: 'blocked', members: [source] },
    etag: '"plan"',
  });
  const member = {
    memberId,
    operationId,
    revision: 2,
    state: 'blocked',
    action: 'discard-sessions',
    failureCode: 'recovery-required',
    sessionsDiscarded: false,
    workspaceEmpty: false,
  };
  const snapshot = { planId, state: 'blocked', revision: 2, members: [member] };
  mock.progress.mockResolvedValue({ data: snapshot, etag: '"progress"' });
  mock.archiveStatus.mockResolvedValue({
    planId,
    operationId,
    state: 'unconfirmed',
  });
  mock.legacyAction.mockResolvedValue(snapshot);
  const w = await view();
  await flushPromises();
  await load(w);
  await click(w, '查看归档状态');
  expect(w.text()).toContain('归档尚未确认');
  expect(mock.legacyAction).not.toHaveBeenCalled();
  await click(w, '准备空共享工作区并保留旧数据');
  expect(mock.legacyAction).toHaveBeenCalledExactlyOnceWith(
    planId,
    operationId,
    'fresh-shared',
    source.legacyInstanceId,
    '"progress"',
    expect.any(String),
    expect.any(AbortSignal),
  );
  expect(w.findAll('button').some((b) => b.text() === '确认清理旧实例')).toBe(
    false,
  );
  w.unmount();
});
it.each(['awaiting-entry', 'failed'])(
  'requires separate consent in %s and retries an uncertain purge with its original key',
  async (legacyPurgeState) => {
    const operationId = '44444444-4444-4444-8444-444444444444';
    const source = {
      ...members[0],
      targetMode: 'shared',
      legacyInstanceName: '原工作区',
    };
    mock.plan.mockResolvedValue({
      data: { ...plan, state: 'running', members: [source] },
      etag: '"plan"',
    });
    const member = {
      memberId,
      operationId,
      sessionsDiscarded: true,
      workspaceEmpty: false,
      state: 'preparing',
      revision: 3,
      legacyPurgeState,
    };
    const snapshot = {
      planId,
      revision: 2,
      state: 'running',
      members: [member],
    };
    mock.progress.mockResolvedValue({ data: snapshot, etag: '"progress-3"' });
    mock.legacyAction
      .mockRejectedValueOnce(new Error('unconfirmed'))
      .mockResolvedValue(snapshot);
    const w = await view();
    await flushPromises();
    await load(w);
    const controls = w.get('[aria-label="旧工作区处置"]');
    expect(controls.text()).toContain('原工作区');
    expect(controls.get('button').attributes('disabled')).toBeDefined();
    expect(mock.legacyAction).not.toHaveBeenCalled();
    await controls.get('input').setValue(true);
    await click(w, '确认清理旧实例');
    const args = mock.legacyAction.mock.calls[0];
    expect(args).toEqual([
      planId,
      operationId,
      'confirm-legacy-purge',
      source.legacyInstanceId,
      '"progress-3"',
      expect.any(String),
      expect.any(AbortSignal),
    ]);
    await click(w, '重试原请求');
    expect(mock.legacyAction.mock.calls[1]).toEqual(args);
    expect(mock.legacyAction).toHaveBeenCalledTimes(2);
    w.unmount();
  },
);
it('uses unknown text for an unrecognized impact reason and state', async () => {
  mock.maintenanceImpacts.mockResolvedValue({
    impacts: [
      {
        operationId: 'op',
        physicalInstanceId: planId,
        reason: 'future-reason',
        state: 'future-state',
        observedAt: 1,
        affected: [],
      },
    ],
  });
  const w = await view();
  await flushPromises();
  expect(w.text()).not.toContain('reasons.future-reason');
  expect(w.text()).not.toContain('impactStates.future-state');
  expect(w.text()).toContain('未知');
  w.unmount();
});
it('restores mixed progress from history and polls the running member without resending a write', async () => {
  const secondId = '44444444-4444-4444-8444-444444444444';
  const second = {
    memberId: secondId,
    legacyInstanceId: '55555555-5555-4555-8555-555555555555',
    targetMode: 'shared',
    displayName: '林悦',
  };
  mock.plan.mockResolvedValue({
    data: {
      ...plan,
      state: 'blocked',
      members: [{ ...members[0], displayName: '王芳' }, second],
    },
    etag: '"restored"',
  });
  const first = {
    memberId,
    state: 'blocked',
    failureCode: 'stop-unconfirmed',
    revision: 2,
    sessionsDiscarded: false,
    workspaceEmpty: false,
  };
  mock.progress.mockResolvedValue({
    etag: '"progress"',
    data: {
      planId,
      state: 'blocked',
      revision: 2,
      members: [
        first,
        {
          memberId: secondId,
          state: 'accepted',
          revision: 2,
          sessionsDiscarded: false,
          workspaceEmpty: false,
        },
      ],
    },
  });
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const w = await view();
  try {
    await flushPromises();
    await load(w);
    expect(w.text()).toContain('林悦');
    expect(w.text()).toContain('无法确认旧执行已停止');
    expect(mock.progress).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000);
    await flushPromises();
    expect(mock.progress).toHaveBeenCalledTimes(2);
    expect(mock.start).not.toHaveBeenCalled();
  } finally {
    w.unmount();
    vi.useRealTimers();
  }
});
it('keeps future drafts locked even after both acknowledgements', async () => {
  mock.plan.mockResolvedValue({
    data: { ...plan, exportUntil: Math.floor(Date.now() / 1000) + 3600 },
    etag: '"future"',
  });
  const w = await view();
  await flushPromises();
  await load(w);
  for (const box of w.findAll('input[type=checkbox]')) await box.setValue(true);
  expect(w.text()).toContain('尚未到达导出截止时间');
  expect(
    w
      .findAll('button')
      .find((b) => b.text() === '确认导出并开始重建')!
      .attributes('disabled'),
  ).toBeDefined();
  expect(mock.start).not.toHaveBeenCalled();
  w.unmount();
});
