import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { ApiError, createAurigaI18n } from '@auriga/shared';
import ProvidersView from './ProvidersView.vue';
import { openAuto } from './autoPoolTestHelper';
import KeysView from './KeysView.vue';
import { aiUsageApi } from '../../admin/aiUsageApi';
import RelayView from './RelayView.vue';
import { securityApi } from '../../admin/securityApi';
import UsageView from './UsageView.vue';
import { relayApi, type RelayPool } from '../../admin/relayApi';
import { adminApi } from '../../admin/api';
import { orgApi } from '../../api';
vi.mock('../../admin/securityApi', () => ({
  securityApi: { entries: vi.fn() },
}));
vi.mock('../../admin/aiUsageApi', () => ({ aiUsageApi: { page: vi.fn() } }));
vi.mock('../../admin/relayApi', () => ({
  relayApi: {
    providers: vi.fn(),
    providerModels: vi.fn(),
    pools: vi.fn(),
    keys: vi.fn(),
    saveProvider: vi.fn(),
    credential: vi.fn(),
    savePool: vi.fn(),
    createPool: vi.fn(),
    createKey: vi.fn(),
    updateKey: vi.fn(),
    usage: vi.fn(),
  },
}));
vi.mock('../../admin/api', () => ({ adminApi: { membership: vi.fn() } }));
vi.mock('../../api', () => ({ orgApi: { listMembers: vi.fn() } }));
const routeQuery: Record<string, string> = {};
vi.mock('vue-router', () => ({ useRoute: () => ({ query: routeQuery }) }));
const perms = [
  'ai.providers.read',
  'ai.providers.write',
  'ai.credentials.rotate',
  'ai.usage.admin',
  'org.members.read',
];
const p = {
  id: '019a0000-0000-7000-8000-000000000001',
  configuration: {
    name: '主供应商',
    kind: 'minimax' as const,
    baseUrl: 'https://api.example.com',
    enabled: true,
  },
  hasCredential: true,
};
const global = {
  plugins: [createAurigaI18n('zh-CN')],
  stubs: {
    RouterLink: {
      props: ['to'],
      template: '<a :data-to="JSON.stringify(to)"><slot /></a>',
    },
    ModelsModuleShell: {
      template: '<div class="models-shell-stub"><slot /></div>',
    },
    AdminTableToolbar: {
      template:
        '<div class="toolbar-stub"><div><slot name="filters" /></div><div><slot name="actions" /></div></div>',
    },
    AdminRefreshIcon: { template: '<span />' },
    AdminEntityCell: {
      props: ['name', 'secondary', 'kind'],
      template: '<span>{{ name }}</span>',
    },
    AdminCopyableId: {
      props: ['value', 'compact'],
      template: '<code>{{ value }}</code>',
    },
    AdminDetailDrawer: {
      props: ['open', 'title', 'locked', 'size'],
      template:
        '<div v-if="open" class="drawer-stub"><slot /><div><slot name="footer" /></div></div>',
    },
    ElButton: {
      props: ['disabled', 'type', 'nativeType'],
      emits: ['click'],
      template:
        "<button :disabled=\"disabled\" :type=\"nativeType === 'submit' ? 'submit' : 'button'\" @click=\"$emit('click')\"><slot /></button>",
    },
    ElSwitch: {
      props: ['modelValue', 'name', 'disabled'],
      emits: ['update:modelValue'],
      template:
        '<input type="checkbox" :name="name" :checked="modelValue" :disabled="disabled" @change="$emit(\'update:modelValue\', ($event.target).checked)" />',
    },
    AdminStatus: {
      props: ['label', 'tone'],
      template: '<span class="admin-status-stub">{{ label }}</span>',
    },
    AdminEmptyState: {
      props: ['message'],
      template: '<p class="empty-stub">{{ message }}</p>',
    },
    ElDropdown: {
      template:
        '<div class="dropdown-stub"><slot /><slot name="dropdown" /></div>',
    },
    ElDropdownMenu: { template: '<div><slot /></div>' },
    ElDropdownItem: {
      props: ['disabled'],
      emits: ['click'],
      template:
        '<button :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
    },
    ActionConfirm: {
      props: ['message', 'busy'],
      emits: ['confirm', 'cancel'],
      template:
        '<div v-if="message"><p>{{message}}</p><button data-testid="confirm-action" @click="$emit(\'confirm\')">确认</button></div>',
    },
  },
};
beforeEach(() => {
  vi.mocked(aiUsageApi.page).mockResolvedValue({ items: [] });
  vi.mocked(adminApi.membership).mockResolvedValue({
    permissions: perms,
  } as Awaited<ReturnType<typeof adminApi.membership>>);
  vi.mocked(relayApi.providers).mockResolvedValue({ items: [p] });
  vi.mocked(relayApi.pools).mockResolvedValue({ items: [] });
  vi.mocked(relayApi.keys).mockResolvedValue({ items: [] });
});
afterEach(() => {
  vi.resetAllMocks();
  for (const key of Object.keys(routeQuery)) delete routeQuery[key];
});
it('rejects context one before confirmation while retaining zero as unknown', async () => {
  const auriga = {
    id: 'auriga',
    enabled: true,
    contextWindow: 1,
    maxOutputTokens: 0,
    routes: [{ providerId: p.id, model: 'real', weight: 1 }],
    price: {
      currency: 'USD' as const,
      inputMicrosPerMillionTokens: 1,
      outputMicrosPerMillionTokens: 1,
      version: 'v1',
      effectiveAt: '2026-01-01T00:00:00Z',
    },
  };
  vi.mocked(relayApi.pools).mockResolvedValue({ items: [auriga] });
  const w = mount(ProvidersView, { global });
  await flushPromises();
  await openAuto(w);
  await w.get('[data-testid="pool-form"]').trigger('submit');
  expect(w.find('[data-testid="confirm-action"]').exists()).toBe(false);
  expect(relayApi.savePool).not.toHaveBeenCalled();
  await w.get('[name="contextWindow"]').setValue('0');
  await w.get('[data-testid="pool-form"]').trigger('submit');
  expect(w.find('[data-testid="confirm-action"]').exists()).toBe(true);
  await w.get('[data-testid="confirm-action"]').trigger('click');
  await flushPromises();
  expect(relayApi.savePool).toHaveBeenCalledWith(
    {
      ...auriga,
      audience: 'member',
      contextWindow: 0,
      capabilities: {
        sourceProviderId: p.id,
        sourceModel: 'real',
        contextWindowMode: 'manual',
        maxOutputTokensMode: 'manual',
      },
    },
    expect.any(String),
    expect.any(AbortSignal),
  );
  w.unmount();
});
it('makes member metering explicit while external keys start without traffic limits', async () => {
  const member = {
    id: 'member',
    name: 'member',
    source: 'member' as const,
    accountId: 'member',
    active: true,
    monthlyBudgetMicros: 0,
    requestsPerMinute: 0,
    models: ['auriga'],
    maxConcurrency: 0,
    maxInFlightTokens: 0,
    meteringOnly: true,
    policyOrigin: 'default' as const,
  };
  vi.mocked(relayApi.keys).mockResolvedValue({ items: [member] });
  const w = mount(KeysView, { global });
  await flushPromises();
  await w
    .findAll('button')
    .find((v) => v.text() === '编辑')!
    .trigger('click');
  expect(
    (w.get('[name="memberMeteringOnly"]').element as HTMLInputElement).checked,
  ).toBe(true);
  expect(
    (w.get('[name="keyBudget"]').element as HTMLInputElement).disabled,
  ).toBe(true);
  expect(w.text()).toContain('下面的预算与流量数值保留但不生效');
  await w.get('[data-testid="key-form"]').trigger('submit');
  await w.get('[data-testid="confirm-action"]').trigger('click');
  await flushPromises();
  expect(vi.mocked(relayApi.updateKey).mock.calls[0][1].meteringOnly).toBe(
    true,
  );
  w.unmount();
});
it('saves different models from the same provider in auto and identifies an exact duplicate', async () => {
  const auriga = {
    id: 'auriga',
    enabled: true,
    contextWindow: 1000000,
    maxOutputTokens: 4096,
    routes: [
      { providerId: p.id, model: 'first', weight: 1 },
      { providerId: p.id, model: 'second', weight: 1 },
    ],
    price: {
      currency: 'USD' as const,
      inputMicrosPerMillionTokens: 1,
      outputMicrosPerMillionTokens: 1,
      version: 'v1',
      effectiveAt: '2026-01-01T00:00:00Z',
    },
  };
  vi.mocked(relayApi.pools).mockResolvedValue({ items: [auriga] });
  const w = mount(ProvidersView, { global });
  await flushPromises();
  await openAuto(w);
  await w.get('[data-testid="pool-form"]').trigger('submit');
  expect(w.find('[data-testid="confirm-action"]').exists()).toBe(true);
  await w.get('[data-testid="confirm-action"]').trigger('click');
  await flushPromises();
  expect(relayApi.savePool).toHaveBeenCalledWith(
    {
      ...auriga,
      audience: 'member',
      capabilities: {
        sourceProviderId: p.id,
        sourceModel: 'first',
        contextWindowMode: 'manual',
        maxOutputTokensMode: 'manual',
      },
    },
    expect.any(String),
    expect.any(AbortSignal),
  );
  await openAuto(w);
  await w.get('[name="routeModel1"]').setValue('first');
  await w.get('[data-testid="pool-form"]').trigger('submit');
  expect(w.text()).toContain('第 2 条路由');
  expect(w.text()).toContain('供应商和模型重复');
  await w
    .findAll('button')
    .filter((b) => b.text() === '移除路由')[1]!
    .trigger('click');
  expect(w.find('[name="routeModel1"]').exists()).toBe(false);
  expect(w.text()).not.toContain('供应商和模型重复');
  expect(w.find('[data-testid="confirm-action"]').exists()).toBe(false);
  w.unmount();
});
it('creates auriga through the regular pool form without publishing a fake pool', async () => {
  const w = mount(ProvidersView, { props: { panel: 'pools' }, global });
  await flushPromises();
  expect(w.find('[data-testid="configure-auto"]').exists()).toBe(false);
  await openAuto(w);
  expect(w.text()).toContain('ID 为 auriga 的池即 DSH 默认内置模型');
  const id = w.get('[name="poolId"]').element as HTMLInputElement;
  expect(id.value).toBe('');
  expect(id.disabled).toBe(false);
  expect(relayApi.savePool).not.toHaveBeenCalled();
  w.unmount();
});

it('displays the default pool price in USD, validates exact micros and rotates the version only on a rate change', async () => {
  const oldPrice = {
    currency: 'USD',
    inputMicrosPerMillionTokens: 1,
    outputMicrosPerMillionTokens: 1,
    version: 'auriga-placeholder',
    effectiveAt: '2026-01-01T00:00:00Z',
  };
  const saved = {
    id: 'auriga',
    enabled: true,
    contextWindow: 32000,
    maxOutputTokens: 2000,
    routes: [{ providerId: p.id, model: 'valid', weight: 1 }],
    price: { ...oldPrice },
  };
  vi.mocked(relayApi.pools).mockResolvedValue({ items: [saved] });
  const w = mount(ProvidersView, { global });
  try {
    await flushPromises();
    expect(w.text()).toContain('默认占位价');
    await openAuto(w);
    const field = w.get('[name="inputPrice"]'),
      output = w.get('[name="outputPrice"]'),
      form = w.get('[data-testid="pool-form"]');
    expect((field.element as HTMLInputElement).value).toBe('0.000001');
    expect((output.element as HTMLInputElement).value).toBe('0.000001');
    expect(form.text()).toContain('默认占位价');
    expect(form.text()).toContain('每百万输入 Token 价格（USD）');
    expect(form.text()).not.toContain('USD 微单位');
    for (const v of ['0.0000015', '1e3', '0', '1,000', '9007199254.740992']) {
      await field.setValue(v);
      expect(field.attributes('aria-invalid')).toBe('true');
      await form.trigger('submit');
      expect(w.find('[data-testid="confirm-action"]').exists()).toBe(false);
      expect(relayApi.savePool).not.toHaveBeenCalled();
    }
    await field.setValue('1.234567');
    await output.setValue('2');
    await form.trigger('submit');
    const message = w.get('[data-testid="confirm-action"]').element
      .parentElement!.textContent;
    expect(message).toContain('$1.234567');
    expect(message).toContain('$2.00');
    expect(message).toContain('$0.000001');
    expect(message).toContain('新计价版本');
    expect(relayApi.savePool).not.toHaveBeenCalled();
    await w.get('[data-testid="confirm-action"]').trigger('click');
    await flushPromises();
    const price = vi.mocked(relayApi.savePool).mock.calls[0]![0].price;
    expect(price).toMatchObject({
      currency: 'USD',
      inputMicrosPerMillionTokens: 1234567,
      outputMicrosPerMillionTokens: 2000000,
    });
    expect(price.version).not.toBe(oldPrice.version);
    expect(price.effectiveAt).not.toBe(oldPrice.effectiveAt);
    expect(saved.price).toEqual(oldPrice);
  } finally {
    w.unmount();
  }
});

it('auriga entry edits the current auriga routes while retaining legacy pools', async () => {
  const auriga = {
    id: 'auriga',
    enabled: true,
    contextWindow: 32000,
    maxOutputTokens: 2000,
    routes: [{ providerId: p.id, model: 'actual-model', weight: 2 }],
    price: {
      currency: 'USD' as const,
      inputMicrosPerMillionTokens: 1,
      outputMicrosPerMillionTokens: 1,
      version: 'v1',
      effectiveAt: '2026-01-01T00:00:00Z',
    },
  };
  vi.mocked(relayApi.pools).mockResolvedValue({
    items: [auriga, { ...auriga, id: 'legacy' }],
  });
  const w = mount(ProvidersView, { global });
  await flushPromises();
  await openAuto(w);
  expect(w.text()).toContain('legacy');
  expect(
    (w.get('[name="contextWindow"]').element as HTMLInputElement).value,
  ).toBe('32000');
  expect(w.findAll('[data-testid="edit-pool"]')).toHaveLength(2);
  expect(relayApi.savePool).not.toHaveBeenCalled();
  await w.get('[data-testid="pool-form"]').trigger('submit');
  await w.get('[data-testid="confirm-action"]').trigger('click');
  await flushPromises();
  expect(relayApi.savePool).toHaveBeenCalledWith(
    {
      ...auriga,
      audience: 'member',
      capabilities: {
        sourceProviderId: p.id,
        sourceModel: 'actual-model',
        contextWindowMode: 'manual',
        maxOutputTokensMode: 'manual',
      },
    },
    expect.any(String),
    expect.any(AbortSignal),
  );
  expect(relayApi.createPool).not.toHaveBeenCalled();
  w.unmount();
});

it('keeps pool editing disabled until a successful current pool snapshot is available', async () => {
  let complete!: (value: Awaited<ReturnType<typeof relayApi.pools>>) => void;
  vi.mocked(relayApi.pools).mockReturnValue(
    new Promise((resolve) => {
      complete = resolve;
    }),
  );
  const w = mount(ProvidersView, { global });
  await flushPromises();
  const button = w.get('[data-testid="add-pool"]');
  expect((button.element as HTMLButtonElement).disabled).toBe(true);
  await button.trigger('click');
  expect(w.find('[name="poolId"]').exists()).toBe(false);
  complete({
    items: [
      {
        id: 'auriga',
        enabled: true,
        contextWindow: 64000,
        maxOutputTokens: 8192,
        routes: [{ providerId: p.id, model: 'real-auto', weight: 1 }],
        price: {
          currency: 'USD',
          inputMicrosPerMillionTokens: 1,
          outputMicrosPerMillionTokens: 1,
          version: 'v1',
          effectiveAt: '2026-01-01T00:00:00Z',
        },
      },
    ],
  });
  await flushPromises();
  expect(w.find('[name="poolId"]').exists()).toBe(false);
  await openAuto(w);
  expect(
    (w.get('[name="contextWindow"]').element as HTMLInputElement).value,
  ).toBe('64000');
  expect(w.text()).toContain('real-auto');
  expect(relayApi.savePool).not.toHaveBeenCalled();
  w.unmount();
});

it('never treats a failed pool snapshot as proof that auto is absent', async () => {
  vi.mocked(relayApi.pools).mockRejectedValue(new Error('offline-fixture'));
  const w = mount(ProvidersView, { global });
  await flushPromises();
  const button = w.get('[data-testid="add-pool"]');
  expect((button.element as HTMLButtonElement).disabled).toBe(true);
  await button.trigger('click');
  expect(w.find('[name="poolId"]').exists()).toBe(false);
  expect(relayApi.savePool).not.toHaveBeenCalled();
  expect(relayApi.createPool).not.toHaveBeenCalled();
  w.unmount();
});

it('invalidates an Auto draft before reloading, and a failed reload never leaves a saveable stale draft', async () => {
  const w = mount(ProvidersView, { global });
  await flushPromises();
  await openAuto(w);
  await w.get('[name="poolId"]').setValue('auriga');
  expect(w.find('[name="poolId"]').exists()).toBe(true);
  vi.mocked(relayApi.pools).mockRejectedValue(new Error('reload-fixture'));
  await w
    .findAll('button')
    .find((b) => b.text().includes('刷新'))!
    .trigger('click');
  await flushPromises();
  expect(w.find('[data-testid="pool-form"]').exists()).toBe(false);
  expect(
    (w.get('[data-testid="add-pool"]').element as HTMLButtonElement).disabled,
  ).toBe(true);
  expect(relayApi.savePool).not.toHaveBeenCalled();
  w.unmount();
});

it('creates a genuinely absent Auto through create-only protection and never falls back to an overwrite', async () => {
  vi.mocked(relayApi.createPool).mockRejectedValue({
    status: 409,
    problem: { code: 'common.conflict' },
  });
  const w = mount(ProvidersView, { global });
  await flushPromises();
  await openAuto(w);
  await w.get('[name="poolId"]').setValue('auriga');
  await w
    .findAll('button')
    .find((button) => button.text() === '添加池路由')!
    .trigger('click');
  await w.get('[name="routeProvider0"]').setValue(p.id);
  await w.get('[name="routeModel0"]').setValue('real-auto');
  await w.get('[name="inputPrice"]').setValue('1');
  await w.get('[name="outputPrice"]').setValue('1');
  await w.get('[data-testid="pool-form"]').trigger('submit');
  await w.get('[data-testid="confirm-action"]').trigger('click');
  await flushPromises();
  expect(relayApi.createPool).toHaveBeenCalledWith(
    expect.objectContaining({
      id: 'auriga',
      routes: [{ providerId: p.id, model: 'real-auto', weight: 1 }],
    }),
    expect.any(String),
    expect.any(AbortSignal),
  );
  expect(relayApi.savePool).not.toHaveBeenCalled();
  expect(w.find('[data-testid="pool-form"]').exists()).toBe(true);
  w.unmount();
});

it('restores provider editing with confirmation and fresh permission check', async () => {
  const w = mount(ProvidersView, { global });
  await flushPromises();
  await w.get('[data-testid="edit-provider"]').trigger('click');
  await w.get('[name="providerName"]').setValue('新名称');
  await w.get('[data-testid="save-provider"]').trigger('submit');
  expect(relayApi.saveProvider).not.toHaveBeenCalled();
  await w.get('[data-testid="confirm-action"]').trigger('click');
  await flushPromises();
  expect(relayApi.saveProvider).toHaveBeenCalledWith(
    p.id,
    expect.objectContaining({ name: '新名称' }),
    expect.any(String),
    expect.any(AbortSignal),
  );
  expect(adminApi.membership).toHaveBeenCalledTimes(3);
  w.unmount();
});
it('blocks writes when the current permission was revoked after opening the editor', async () => {
  const w = mount(ProvidersView, { global });
  await flushPromises();
  await w.get('[data-testid="edit-provider"]').trigger('click');
  await w.get('[data-testid="save-provider"]').trigger('submit');
  vi.mocked(adminApi.membership).mockResolvedValue({
    permissions: ['ai.providers.read'],
  } as Awaited<ReturnType<typeof adminApi.membership>>);
  await w.get('[data-testid="confirm-action"]').trigger('click');
  await flushPromises();
  expect(relayApi.saveProvider).not.toHaveBeenCalled();
  expect(w.text()).toContain('没有此操作所需权限');
  w.unmount();
});
it('explains missing key fields inside the drawer and clears only the dismissed draft warning', async () => {
  const w = mount(KeysView, { global });
  await flushPromises();
  const open = w.get('[data-testid="new-key"]');
  await open.trigger('click');
  const form = w.get('[data-testid="key-form"]');
  await form.trigger('submit');
  expect(form.get('[role="alert"]').text()).toContain('请填写密钥名称');
  expect(w.findAll('[role="alert"]')).toHaveLength(1);
  await w.get('[name="keyName"]').setValue('offline-check');
  expect(form.find('[role="alert"]').exists()).toBe(false);
  await form.trigger('submit');
  expect(form.get('[role="alert"]').text()).toContain('至少选择一个模型');
  expect(w.find('[data-testid="confirm-action"]').exists()).toBe(false);
  const cancel = w
    .get('.drawer-stub')
    .findAll('button')
    .find((b) => b.text() === '取消')!;
  await cancel.trigger('click');
  expect(w.find('[role="alert"]').exists()).toBe(false);
  await open.trigger('click');
  expect(w.find('[role="alert"]').exists()).toBe(false);
  expect(relayApi.createKey).not.toHaveBeenCalled();
  w.unmount();
});
it('retains failed key-list reads after re-edit and cancellation until a successful refresh', async () => {
  vi.mocked(relayApi.keys)
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue({ items: [] });
  const w = mount(KeysView, { global });
  await flushPromises();
  const alert = () => w.get('[role="alert"]').text();
  expect(alert()).toContain('请求失败');
  await w.get('[data-testid="new-key"]').trigger('click');
  const form = w.get('[data-testid="key-form"]');
  expect(form.find('[role="alert"]').exists()).toBe(false);
  await form.trigger('submit');
  expect(alert()).toContain('请填写密钥名称');
  await w.get('[name="keyName"]').setValue('draft');
  await w
    .get('.drawer-stub')
    .findAll('button')
    .find((b) => b.text() === '取消')!
    .trigger('click');
  expect(alert()).toContain('请求失败');
  expect(w.text()).not.toContain('暂无数据');
  expect(relayApi.keys).toHaveBeenCalledTimes(1);
  await w
    .findAll('button')
    .find((b) => b.text() === '刷新')!
    .trigger('click');
  await flushPromises();
  expect(relayApi.keys).toHaveBeenCalledTimes(2);
  expect(w.find('[role=alert]').exists()).toBe(false);
  expect(w.text()).toContain('暂无数据');
  w.unmount();
});
it('preserves provider-list read errors when the editor closes, with no empty-pool claim', async () => {
  vi.mocked(relayApi.providers).mockRejectedValueOnce(new Error('offline'));
  const w = mount(ProvidersView, { global });
  await flushPromises();
  expect(w.get('[role=alert]').text()).toContain('请求失败');
  expect(w.text()).not.toContain('还没有公开模型');
  await w.get('[data-testid="add-provider"]').trigger('click');
  await w
    .findAll('button')
    .find((b) => b.text() === '取消')!
    .trigger('click');
  expect(w.get('[role=alert]').text()).toContain('请求失败');
  expect(relayApi.providers).toHaveBeenCalledTimes(1);
  await w.get('[data-testid="relay-refresh"]').trigger('click');
  await flushPromises();
  expect(w.find('[role=alert]').exists()).toBe(false);
  expect(w.text()).toContain('还没有公开模型');
  w.unmount();
});
it('clears missing model feedback when selecting visible models without an input event', async () => {
  vi.mocked(relayApi.pools).mockResolvedValue({
    items: [
      {
        id: 'alpha',
        enabled: true,
        contextWindow: 0,
        maxOutputTokens: 0,
        routes: [],
        price: {
          currency: 'USD',
          inputMicrosPerMillionTokens: 1,
          outputMicrosPerMillionTokens: 1,
          version: 'v1',
          effectiveAt: '2026-01-01T00:00:00Z',
        },
      },
    ],
  });
  const w = mount(KeysView, { global });
  await flushPromises();
  await w.get('[data-testid="new-key"]').trigger('click');
  await w.get('[name="keyName"]').setValue('external-test');
  const form = w.get('[data-testid="key-form"]');
  await form.trigger('submit');
  expect(form.get('[role=alert]').text()).toContain('至少选择一个模型');
  await form
    .findAll('button')
    .find((b) => b.text() === '全选当前结果')!
    .trigger('click');
  expect(
    (form.get('[name="keyModels"]').element as HTMLInputElement).checked,
  ).toBe(true);
  expect(form.find('[role=alert]').exists()).toBe(false);
  expect(relayApi.createKey).not.toHaveBeenCalled();
  w.unmount();
});
it('shows one key-list read failure even without rows', async () => {
  vi.mocked(relayApi.keys).mockRejectedValue(new Error('offline'));
  const w = mount(KeysView, { global });
  await flushPromises();
  expect(w.findAll('[role="alert"]')).toHaveLength(1);
  expect(w.find('[data-testid="key-form"]').exists()).toBe(false);
  w.unmount();
});
it('keeps provider validation by the active form without echoing what was typed', async () => {
  const w = mount(ProvidersView, { global });
  await flushPromises();
  await w.get('[data-testid="add-provider"]').trigger('click');
  const form = w.get('[data-testid="save-provider"]');
  await w.get('[name="providerName"]').setValue(' untrimmed-fixture');
  await form.trigger('submit');
  expect(form.get('[role="alert"]').text()).toContain('请填写供应商名称');
  expect(form.get('[role="alert"]').text()).not.toContain('untrimmed-fixture');
  expect(w.findAll('[role="alert"]')).toHaveLength(1);
  expect(w.find('[data-testid="confirm-action"]').exists()).toBe(false);
  expect(relayApi.saveProvider).not.toHaveBeenCalled();
  w.unmount();
});
it('shows an issued external key once and preserves it after failed readback', async () => {
  vi.mocked(relayApi.createKey).mockResolvedValue({
    secret: 'sk-bf-test-secret',
    key: {
      id: 'new',
      name: '对外应用',
      source: 'external',
      accountId: '',
      active: true,
      models: ['*'],
      monthlyBudgetMicros: 0,
      requestsPerMinute: 60,
    },
  });
  const w = mount(KeysView, { global });
  await flushPromises();
  await w.get('[data-testid="new-key"]').trigger('click');
  await w.get('[name="keyName"]').setValue('对外应用');
  await w.get('[name="keyConcurrency"]').setValue('8');
  await w.get('[name="keyInFlightTokens"]').setValue('33554432');
  await w.get('[name="allModels"]').setValue(true);
  await w.get('[data-testid="key-form"]').trigger('submit');
  vi.mocked(relayApi.keys).mockRejectedValue(
    new Error('secret backend detail'),
  );
  await w.get('[data-testid="confirm-action"]').trigger('click');
  await flushPromises();
  expect(
    w.get('[data-testid="issued-key"]').attributes('value') ??
      (w.get('[data-testid="issued-key"]').element as HTMLInputElement).value,
  ).toBe('sk-bf-test-secret');
  expect(w.text()).toContain('不要重复提交');
  expect(relayApi.createKey).toHaveBeenCalledWith(
    expect.objectContaining({ maxConcurrency: 8, maxInFlightTokens: 33554432 }),
    expect.any(String),
    expect.any(AbortSignal),
  );
  expect(w.text()).not.toContain('secret backend detail');
  await w.get('[data-testid="hide-key"]').trigger('click');
  expect(w.find('[data-testid="issued-key"]').exists()).toBe(false);
  w.unmount();
});
it('queries tenant usage first, switches to manual identity and clears stale rows', async () => {
  const w = mount(UsageView, { global });
  await flushPromises();
  expect(aiUsageApi.page).toHaveBeenCalledOnce();
  expect(relayApi.usage).not.toHaveBeenCalled();
  await w.get('[name="usageTarget"]').setValue('__manual');
  await w.get('[name="usageId"]').setValue(p.id);
  vi.mocked(relayApi.usage).mockResolvedValue({ items: [] });
  await w.get('form').trigger('submit');
  await flushPromises();
  expect(relayApi.usage).toHaveBeenCalledWith(
    'accountId',
    p.id,
    undefined,
    expect.any(AbortSignal),
  );
  await w.get('[name="usageKind"]').setValue('keyId');
  expect(w.find('[data-testid="usage-snapshot"]').exists()).toBe(false);
  w.unmount();
});
it('clears provider catalog and credential draft when read access is revoked', async () => {
  const w = mount(ProvidersView, { global });
  await flushPromises();
  await w.get('[data-testid="rotate-credential"]').trigger('click');
  await w
    .get('[name="providerSecret"]')
    .setValue(globalThis.crypto.randomUUID());
  vi.mocked(adminApi.membership).mockResolvedValue({
    permissions: [] as string[],
  } as Awaited<ReturnType<typeof adminApi.membership>>);
  await w
    .findAll('button')
    .find((b) => b.text().includes('刷新'))!
    .trigger('click');
  await flushPromises();
  expect(w.find('[name="providerSecret"]').exists()).toBe(false);
  expect(w.text()).not.toContain('主供应商');
  expect(relayApi.credential).not.toHaveBeenCalled();
  w.unmount();
});
it('preserves member concurrency and in-flight limits when editing a budget', async () => {
  const member = {
    id: p.id,
    name: 'auriga-member:fixture',
    source: 'member' as const,
    accountId: p.id,
    active: true,
    models: ['*'],
    monthlyBudgetMicros: 100,
    requestsPerMinute: 60,
    maxConcurrency: 8,
    maxInFlightTokens: 33554432,
  };
  vi.mocked(relayApi.keys).mockResolvedValue({ items: [member] });
  vi.mocked(relayApi.updateKey).mockResolvedValue(member);
  const w = mount(KeysView, { global });
  await flushPromises();
  await w.get('[data-testid="edit-key"]').trigger('click');
  expect(w.get('[name="keyName"]').attributes('disabled')).toBeDefined();
  await w.get('[name="keyBudget"]').setValue('2.5');
  await w.get('[data-testid="key-form"]').trigger('submit');
  await w.get('[data-testid="confirm-action"]').trigger('click');
  await flushPromises();
  expect(relayApi.updateKey).toHaveBeenCalledWith(
    member.id,
    expect.objectContaining({
      monthlyBudgetMicros: 2_500_000,
      maxConcurrency: 8,
      maxInFlightTokens: 33554432,
    }),
    expect.any(AbortSignal),
  );
  w.unmount();
});

it.each([
  ['chat-x', '1', '2'],
  ['chat-x', '3', '4'],
  ['auriga', '3', '4'],
])(
  'blocks adding an existing %s at %s / %s without queuing an update',
  async (id, input, output) => {
    const saved: RelayPool = {
      id,
      enabled: true,
      contextWindow: 0,
      maxOutputTokens: 0,
      routes: [{ providerId: p.id, model: 'original', weight: 1 }],
      price: {
        currency: 'USD',
        inputMicrosPerMillionTokens: 1000000,
        outputMicrosPerMillionTokens: 2000000,
        version: 'v-old',
        effectiveAt: '2026-01-01T00:00:00Z',
      },
    };
    const snapshot = structuredClone(saved);
    vi.mocked(relayApi.pools).mockResolvedValue({ items: [saved] });
    const w = mount(ProvidersView, { global });
    await flushPromises();
    await w.get('[data-testid="add-pool"]').trigger('click');
    await w
      .findAll('button')
      .find((b) => b.text() === '添加池路由')!
      .trigger('click');
    await w.get('[name="routeProvider0"]').setValue(p.id);
    await w.get('[name="routeModel0"]').setValue(id);
    await w.get('[name="routeModel0"]').trigger('change');
    const field = w.get('[name="poolId"]');
    expect((field.element as HTMLInputElement).value).toBe(id);
    await w.get('[name="inputPrice"]').setValue(input);
    await w.get('[name="outputPrice"]').setValue(output);
    const form = w.get('[data-testid="pool-form"]');
    await form.trigger('submit');
    expect(w.find('[data-testid="confirm-action"]').exists()).toBe(false);
    expect(form.text()).toContain('公开 ID 已存在');
    expect(field.attributes('aria-invalid')).toBe('true');
    expect((field.element as HTMLInputElement).disabled).toBe(false);
    expect(
      w.get('[data-testid="save-pool"]').attributes('disabled'),
    ).toBeDefined();
    expect(relayApi.savePool).not.toHaveBeenCalled();
    expect(relayApi.createPool).not.toHaveBeenCalled();
    await field.setValue('new-id');
    expect(form.text()).not.toContain('公开 ID 已存在');
    await form.trigger('submit');
    expect(w.find('[data-testid="confirm-action"]').exists()).toBe(true);
    expect(saved).toEqual(snapshot);
    w.unmount();
  },
);
it('uses create-only for a regular ID claimed concurrently, with no update fallback', async () => {
  vi.mocked(relayApi.createPool)
    .mockRejectedValueOnce(
      new ApiError({
        status: 412,
        code: 'common.precondition_failed',
        title: 'Precondition Failed',
      }),
    )
    .mockImplementation(async (body) => body);
  const w = mount(ProvidersView, { global });
  await flushPromises();
  await w.get('[data-testid="add-pool"]').trigger('click');
  await w.get('[name="poolId"]').setValue('race');
  await w
    .findAll('button')
    .find((b) => b.text() === '添加池路由')!
    .trigger('click');
  await w.get('[name="routeProvider0"]').setValue(p.id);
  await w.get('[name="routeModel0"]').setValue('source');
  await w.get('[name="inputPrice"]').setValue('1');
  await w.get('[name="outputPrice"]').setValue('1');
  await w.get('[data-testid="pool-form"]').trigger('submit');
  await w.get('[data-testid="confirm-action"]').trigger('click');
  await flushPromises();
  expect(relayApi.createPool).toHaveBeenCalledTimes(1);
  expect(relayApi.savePool).not.toHaveBeenCalled();
  expect((w.get('[name="poolId"]').element as HTMLInputElement).value).toBe(
    'race',
  );
  const form = w.get('[data-testid="pool-form"]');
  expect(form.get('[role="alert"]').text()).toContain('公开 ID 已存在');
  expect(w.findAll('[role="alert"]')).toHaveLength(1);
  expect(form.get('[role=alert]').text()).toContain('刷新');
  expect(w.find('[data-testid="relay-write-uncertain"]').exists()).toBe(false);
  const field = form.get('[name="poolId"]');
  expect((field.element as HTMLInputElement).disabled).toBe(false);
  expect(
    (form.get('[name="routeModel0"]').element as HTMLInputElement).value,
  ).toBe('source');
  expect(
    (form.get('[name="inputPrice"]').element as HTMLInputElement).value,
  ).toBe('1');
  await field.setValue('second-alias');
  expect(form.find('[role="alert"]').exists()).toBe(false);
  await form.trigger('submit');
  await w.get('[data-testid="confirm-action"]').trigger('click');
  await flushPromises();
  const actions = vi.mocked(relayApi.createPool).mock.calls;
  expect(actions.map(([pool]) => pool.id)).toEqual(['race', 'second-alias']);
  expect(actions[0][1]).not.toBe(actions[1][1]);
  expect(relayApi.savePool).not.toHaveBeenCalled();
  expect(w.find('[data-testid="pool-form"]').exists()).toBe(false);
  w.unmount();
});
it('fetches searchable upstream IDs, retains manual input and saves a public alias', async () => {
  vi.mocked(relayApi.providerModels).mockResolvedValue({
    items: [{ id: 'gpt-real' }, { id: 'other-real' }],
  });
  const w = mount(ProvidersView, { global });
  await flushPromises();
  await w
    .findAll('button')
    .find((b) => b.text() === '添加模型池')!
    .trigger('click');
  await w
    .findAll('button')
    .find((b) => b.text() === '添加池路由')!
    .trigger('click');
  await w.get('[name="routeProvider0"]').setValue(p.id);
  await w.get('[data-testid="fetch-provider-models-0"]').trigger('click');
  await flushPromises();
  expect(relayApi.providerModels).toHaveBeenCalledWith(
    p.id,
    expect.any(AbortSignal),
  );
  expect(
    w.findAll('datalist option').map((v) => v.attributes('value')),
  ).toEqual(['gpt-real', 'other-real']);
  await w.get('[name="routeModel0"]').setValue('gpt-real');
  await w.get('[name="routeModel0"]').trigger('change');
  expect((w.get('[name="poolId"]').element as HTMLInputElement).value).toBe(
    'gpt-real',
  );
  await w.get('[name="poolId"]').setValue('deepseek-public');
  await w.get('[name="routeModel0"]').setValue('manually-entered-real');
  await w.get('[name="routeModel0"]').trigger('change');
  expect(w.get('[data-testid="model-mapping"]').text()).toBe(
    'manually-entered-real → deepseek-public',
  );
  await w.get('[name="inputPrice"]').setValue('1');
  await w.get('[name="outputPrice"]').setValue('0.000001');
  await w.get('[data-testid="pool-form"]').trigger('submit');
  await w.get('[data-testid="confirm-action"]').trigger('click');
  await flushPromises();
  expect(relayApi.savePool).not.toHaveBeenCalled();
  expect(relayApi.createPool).toHaveBeenCalledWith(
    expect.objectContaining({
      id: 'deepseek-public',
      price: expect.objectContaining({
        inputMicrosPerMillionTokens: 1000000,
        outputMicrosPerMillionTokens: 1,
      }),
      routes: [{ providerId: p.id, model: 'manually-entered-real', weight: 1 }],
    }),
    expect.any(String),
    expect.any(AbortSignal),
  );
  w.unmount();
});
it('retains manual input on catalog failure and discards late results after close', async () => {
  let finish!: (value: { items: { id: string }[] }) => void;
  vi.mocked(relayApi.providerModels).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const w = mount(ProvidersView, { global });
  await flushPromises();
  await w
    .findAll('button')
    .find((b) => b.text() === '添加模型池')!
    .trigger('click');
  await w
    .findAll('button')
    .find((b) => b.text() === '添加池路由')!
    .trigger('click');
  await w.get('[name="routeProvider0"]').setValue(p.id);
  await w.get('[data-testid="fetch-provider-models-0"]').trigger('click');
  await w
    .findAll('button')
    .find((b) => b.text() === '取消')!
    .trigger('click');
  finish({ items: [{ id: 'late-model' }] });
  await flushPromises();
  expect(w.text()).not.toContain('late-model');
  vi.mocked(relayApi.providerModels).mockRejectedValue(new Error('upstream'));
  await w
    .findAll('button')
    .find((b) => b.text() === '添加模型池')!
    .trigger('click');
  await w
    .findAll('button')
    .find((b) => b.text() === '添加池路由')!
    .trigger('click');
  await w.get('[name="routeProvider0"]').setValue(p.id);
  await w.get('[data-testid="fetch-provider-models-0"]').trigger('click');
  await flushPromises();
  expect(w.text()).toContain('暂时无法获取供应商模型');
  await w.get('[name="routeModel0"]').setValue('manual-still-works');
  expect(
    (w.get('[name="routeModel0"]').element as HTMLInputElement).value,
  ).toBe('manual-still-works');
  w.unmount();
});

const publicPool = (id: string, enabled = true) => ({
  id,
  enabled,
  contextWindow: 64000,
  maxOutputTokens: 8192,
  routes: [{ providerId: p.id, model: 'real', weight: 1 }],
  price: {
    currency: 'USD' as const,
    inputMicrosPerMillionTokens: 1,
    outputMicrosPerMillionTokens: 1,
    version: 'v',
    effectiveAt: '2026-01-01T00:00:00Z',
  },
});
it('selects external key models with visible checkboxes and keeps current selection distinct from future wildcard access', async () => {
  vi.mocked(relayApi.pools).mockResolvedValue({
    items: [
      publicPool('alpha'),
      publicPool('beta'),
      publicPool('disabled', false),
    ],
  });
  vi.mocked(relayApi.createKey).mockResolvedValue({
    secret: 'test-fixture-key',
    key: {
      id: 'key',
      name: 'test',
      source: 'external',
      accountId: '',
      active: true,
      models: ['alpha', 'beta'],
      monthlyBudgetMicros: 100,
      requestsPerMinute: 60,
    },
  });
  const w = mount(KeysView, { global });
  await flushPromises();
  await w.get('[data-testid="new-key"]').trigger('click');
  expect(w.text()).toContain('预算为0，将禁止调用');
  await w.get('[name="keyModelSearch"]').setValue('alp');
  await w.get('[data-testid="key-select-visible"]').trigger('click');
  await w.get('[name="keyModelSearch"]').setValue('beta');
  await w.get('[name="keyModels"][value="beta"]').setValue(true);
  expect(w.find('input[value="disabled"]').exists()).toBe(false);
  await w.get('[name="keyName"]').setValue('test');
  await w.get('[name="keyBudget"]').setValue('100');
  await w.get('[data-testid="key-form"]').trigger('submit');
  await w.get('[data-testid="confirm-action"]').trigger('click');
  await flushPromises();
  expect(relayApi.createKey).toHaveBeenCalledWith(
    expect.objectContaining({ models: ['alpha', 'beta'] }),
    expect.any(String),
    expect.any(AbortSignal),
  );
  w.unmount();
});
it('preserves historical key grants until explicitly removed and clears wildcard when switching to explicit model selection', async () => {
  const key = {
    id: 'key',
    name: 'test',
    source: 'external' as const,
    accountId: '',
    active: true,
    models: ['old-model'],
    monthlyBudgetMicros: 100,
    requestsPerMinute: 60,
  };
  vi.mocked(relayApi.keys).mockResolvedValue({ items: [key] });
  vi.mocked(relayApi.pools).mockResolvedValue({ items: [publicPool('alpha')] });
  vi.mocked(relayApi.updateKey).mockResolvedValue(key);
  const w = mount(KeysView, { global });
  await flushPromises();
  await w.get('[data-testid="edit-key"]').trigger('click');
  expect(w.text()).toContain('历史授权');
  await w.get('[data-testid="key-form"]').trigger('submit');
  await w.get('[data-testid="confirm-action"]').trigger('click');
  await flushPromises();
  expect(relayApi.updateKey).toHaveBeenCalledWith(
    'key',
    expect.objectContaining({ models: ['old-model'] }),
    expect.any(AbortSignal),
  );
  w.unmount();
  vi.mocked(relayApi.keys).mockResolvedValue({
    items: [{ ...key, models: ['*'] }],
  });
  const wildcard = mount(KeysView, { global });
  await flushPromises();
  await wildcard.get('[data-testid="edit-key"]').trigger('click');
  await wildcard.get('[data-testid="key-models-selected"]').trigger('click');
  await wildcard.get('[data-testid="key-models-selected"]').trigger('change');
  await wildcard.get('[name="keyModels"][value="alpha"]').setValue(true);
  await wildcard.get('[data-testid="key-form"]').trigger('submit');
  await wildcard.get('[data-testid="confirm-action"]').trigger('click');
  await flushPromises();
  expect(vi.mocked(relayApi.updateKey).mock.calls.at(-1)?.[1].models).toEqual([
    'alpha',
  ]);
  wildcard.unmount();
});
it('explicitly refreshes larger upstream capabilities and rejects zero prices before confirmation', async () => {
  vi.mocked(relayApi.providerModels).mockResolvedValue({
    items: [{ id: 'real', contextWindow: 128000, maxOutputTokens: 8192 }],
  });
  const w = mount(ProvidersView, { global });
  await flushPromises();
  await w.get('[data-testid="add-pool"]').trigger('click');
  await w
    .findAll('button')
    .find((v) => v.text() === '添加池路由')!
    .trigger('click');
  await w.get('[name="routeProvider0"]').setValue(p.id);
  await w.get('[name="routeModel0"]').setValue('real');
  await w.get('[data-testid="fetch-provider-models-0"]').trigger('click');
  await flushPromises();
  await w.get('[data-testid="apply-capabilities"]').trigger('click');
  expect(
    (w.get('[name="contextWindow"]').element as HTMLInputElement).value,
  ).toBe('128000');
  await w.get('[name="contextCapabilityMode"]').setValue('manual');
  await w.get('[name="outputCapabilityMode"]').setValue('manual');
  await w.get('[name="contextWindow"]').setValue('16000');
  await w.get('[name="maxOutputTokens"]').setValue('1024');
  await w.get('[data-testid="apply-capabilities"]').trigger('click');
  await flushPromises();
  expect(
    (w.get('[name="contextWindow"]').element as HTMLInputElement).value,
  ).toBe('16000');
  expect(
    (w.get('[name="maxOutputTokens"]').element as HTMLInputElement).value,
  ).toBe('1024');
  await w.get('[name="contextCapabilityMode"]').setValue('inherit');
  await w.get('[name="outputCapabilityMode"]').setValue('inherit');
  expect(
    (w.get('[name="contextWindow"]').element as HTMLInputElement).value,
  ).toBe('128000');
  expect(
    (w.get('[name="maxOutputTokens"]').element as HTMLInputElement).value,
  ).toBe('8192');
  await w.get('[data-testid="pool-form"]').trigger('submit');
  expect(w.find('[data-testid="confirm-action"]').exists()).toBe(false);
  expect(relayApi.savePool).not.toHaveBeenCalled();
  w.unmount();
});

it('offers relay keys by member name and queries the selected key', async () => {
  const member = {
    id: p.id,
    name: 'auriga-member:fixture',
    source: 'member' as const,
    accountId: p.id,
    active: true,
    models: ['*'],
    monthlyBudgetMicros: 0,
    requestsPerMinute: 0,
  };
  vi.mocked(relayApi.keys).mockResolvedValue({ items: [member] });
  vi.mocked(orgApi.listMembers).mockResolvedValue({
    items: [{ id: p.id, displayName: '张三' }],
  } as unknown as Awaited<ReturnType<typeof orgApi.listMembers>>);
  vi.mocked(relayApi.usage).mockResolvedValue({ items: [], total: 0 });
  const w = mount(UsageView, { global });
  await flushPromises();
  expect(w.get('[name="usageTarget"]').text()).toContain('张三');
  expect(w.find('[name="usageId"]').exists()).toBe(false);
  await w.get('[name="usageTarget"]').setValue(p.id);
  await w.get('form').trigger('submit');
  await flushPromises();
  expect(relayApi.usage).toHaveBeenCalledWith(
    'keyId',
    p.id,
    undefined,
    expect.any(AbortSignal),
  );
  expect(w.get('[data-testid="usage-snapshot"]').text()).toContain('0');
  expect(w.get('.admin-pagination__summary').text()).toBe('共 0 条');
  w.unmount();
});
it('queries usage immediately for a key linked from the key list', async () => {
  routeQuery.key = p.id;
  vi.mocked(relayApi.usage).mockResolvedValue({ items: [] });
  const w = mount(UsageView, { global });
  await flushPromises();
  expect(relayApi.usage).toHaveBeenCalledWith(
    'keyId',
    p.id,
    undefined,
    expect.any(AbortSignal),
  );
  w.unmount();
});
it('shows key budgets in dollars and links each key to its usage', async () => {
  const key = {
    id: 'key',
    name: 'partner',
    source: 'external' as const,
    accountId: '',
    active: true,
    models: ['*'],
    monthlyBudgetMicros: 12_500_000,
    requestsPerMinute: 60,
  };
  vi.mocked(relayApi.keys).mockResolvedValue({ items: [key] });
  const w = mount(KeysView, { global });
  await flushPromises();
  expect(w.text()).toContain('$12.50');
  expect(w.get('[data-testid="key-usage"]').attributes('data-to')).toContain(
    '"key":"key"',
  );
  await w.get('[data-testid="edit-key"]').trigger('click');
  expect((w.get('[name="keyBudget"]').element as HTMLInputElement).value).toBe(
    '12.5',
  );
  w.unmount();
});

it('marks the auriga pool as the default model', async () => {
  vi.mocked(relayApi.pools).mockResolvedValue({
    items: [
      {
        id: 'auriga',
        enabled: true,
        contextWindow: 0,
        maxOutputTokens: 0,
        routes: [{ providerId: p.id, model: 'real', weight: 1 }],
        price: {
          currency: 'USD',
          inputMicrosPerMillionTokens: 1,
          outputMicrosPerMillionTokens: 1,
          version: 'v1',
          effectiveAt: '2026-01-01T00:00:00Z',
        },
      },
    ],
  });
  const w = mount(ProvidersView, { global });
  await flushPromises();
  const row = w.get('tr[data-pool="auriga"]');
  expect(row.text()).toContain('默认');
  expect(row.get('a').attributes('data-to')).toBe('"/models/pools/auriga"');
  await openAuto(w);
  const id = w.get('[name="poolId"]').element as HTMLInputElement;
  expect(id.value).toBe('auriga');
  expect(id.disabled).toBe(true);
  w.unmount();
});

function grant(permissions: string[]) {
  vi.mocked(adminApi.membership).mockResolvedValue({ permissions } as Awaited<
    ReturnType<typeof adminApi.membership>
  >);
}
it('uses the member portal origin, never the admin origin, for the relay endpoint', async () => {
  grant([...perms, 'org.policies.read']);
  vi.mocked(securityApi.entries).mockResolvedValue({
    portalOrigin: 'https://portal.example.test:8443/',
  } as Awaited<ReturnType<typeof securityApi.entries>>);
  const w = mount(RelayView, { global });
  await flushPromises();
  expect(w.text()).toContain('https://portal.example.test:8443/ai/v1');
  w.unmount();
  grant(perms);
  const fallback = mount(RelayView, { global });
  await flushPromises();
  expect(securityApi.entries).toHaveBeenCalledOnce();
  expect(fallback.find('.relay-endpoint__row').exists()).toBe(false);
  expect(fallback.text()).toContain('成员门户');
  fallback.unmount();
});
it('limits key drilldown links to granted actions and warns about restoring old secrets', async () => {
  grant(['ai.providers.read', 'ai.providers.write', 'audit.events.read']);
  const key = {
    id: p.id,
    name: 'partner',
    source: 'external' as const,
    accountId: '',
    active: true,
    models: ['*'],
    monthlyBudgetMicros: 0,
    requestsPerMinute: 60,
  };
  vi.mocked(relayApi.keys).mockResolvedValue({ items: [key] });
  const w = mount(KeysView, { global });
  await flushPromises();
  expect(w.find('[data-testid="key-usage"]').exists()).toBe(false);
  expect(w.get('a[data-to]').attributes('data-to')).toEqual(
    JSON.stringify({ path: '/audit', query: { q: key.id } }),
  );
  await w.get('[data-testid="revoke-key"]').trigger('click');
  expect(w.text()).toContain('原密钥会恢复访问');
  await w.get('[data-testid="confirm-action"]').trigger('click');
  await flushPromises();
  expect(relayApi.updateKey).toHaveBeenCalledWith(
    key.id,
    expect.objectContaining({ active: false }),
    expect.any(AbortSignal),
  );
  w.unmount();
});
it('does not access the ledger or directories without usage permission', async () => {
  grant(['ai.providers.read', 'org.members.read']);
  const w = mount(UsageView, { global });
  await flushPromises();
  expect(aiUsageApi.page).not.toHaveBeenCalled();
  expect(relayApi.keys).not.toHaveBeenCalled();
  expect(orgApi.listMembers).not.toHaveBeenCalled();
  expect(w.find('[role="alert"]').exists()).toBe(true);
  w.unmount();
});
it('counts gateway attempts and filters outcomes without charging zero-token failures', async () => {
  const now = '2026-03-13T12:00:00Z';
  const yesterday = '2026-03-12T12:00:00Z';
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(now));
  onTestFinished(() => {
    clock.mockRestore();
  });
  const items = (
    [
      'failed',
      'completed',
      'failed',
      'failed',
      'completed',
      'cancelled',
      'unknown',
    ] as const
  ).map((outcome, i) => ({
    requestId: String(i),
    accountId: p.id,
    modelId: i < 5 ? 'auriga' : 'other',
    outcome,
    usageQuality:
      outcome === 'unknown' ? ('unknown' as const) : ('confirmed' as const),
    inputTokens: i === 1 ? 12583 : i === 4 ? 13011 : 0,
    outputTokens: i === 1 ? 20 : i === 4 ? 9 : 0,
    costMicros: outcome === 'completed' ? 1 : 0,
    frozenMicros: outcome === 'unknown' ? 3 : 0,
    frozenTokens: 0,
    currency: 'USD',
    // Request 2 was admitted before midnight and settled the following day.
    dayPeriodStart: i < 2 ? '2026-03-13T00:00:00Z' : '2026-03-12T00:00:00Z',
    monthPeriodStart: '2026-03-01T00:00:00Z',
    priceVersion: '1',
    createdAt: i < 2 ? now : i === 2 ? '2026-03-13T00:00:01Z' : yesterday,
  }));
  vi.mocked(aiUsageApi.page).mockResolvedValueOnce({ items });
  const w = mount(UsageView, { global });
  await flushPromises();
  expect(w.text()).toContain('重试产生新记录时才另计');
  expect(w.text()).toContain('模型池单价');
  expect(w.get('[data-test="completed"] dd').text()).toBe('2');
  expect(w.get('[data-test="failed"] dd').text()).toBe('3');
  expect(w.get('[data-test="cancelled"] dd').text()).toBe('1');
  expect(w.get('[data-test="outcome-unknown"] dd').text()).toBe('1');
  await w.get('[name="usageModel"]').setValue('auriga');
  const summary = () => w.get('.usage-summary').text();
  expect(summary()).toContain('请求数5');
  const daily = () => w.findAll('details tbody td').map((cell) => cell.text());
  expect(daily()).toEqual(['0', '0', '0', '0', '0', '2', '3']);
  expect(summary()).toContain('0.000002');
  expect(w.get('[data-test="input-total"]').text()).toBe('25594');
  expect(w.get('[data-test="output-total"]').text()).toBe('29');
  expect(w.find('[data-test="cancelled"]').exists()).toBe(false);
  await w.get('[name="usageOutcome"]').setValue('failed');
  expect(summary()).toContain('请求数3');
  expect(w.get('[data-test="completed"] dd').text()).toBe('0');
  expect(w.get('[data-test="input-total"]').text()).toBe('0');
  expect(w.get('[data-test="output-total"]').text()).toBe('0');
  expect(summary()).not.toContain('0.000002');
  expect(daily()).toEqual(['0', '0', '0', '0', '0', '1', '2']);
  expect(w.get('[data-testid="usage-snapshot"]').text()).toContain('3');
  await w.get('[name="usageOutcome"]').setValue('cancelled');
  expect(w.find('.usage-summary').exists()).toBe(false);
  expect(w.find('table').exists()).toBe(false);
  expect(w.text()).toContain('没有符合条件的记录');
  await w.get('[name="usageModel"]').setValue('');
  expect(summary()).toContain('请求数1');
  expect(w.get('[data-test="cancelled"] dd').text()).toBe('1');
  await w.get('[name="usageOutcome"]').setValue('unknown');
  expect(summary()).toContain('0.000003');
  expect(w.get('[data-test="input-total"]').text()).toContain('未知');
  await w.get('[name="usageOutcome"]').setValue('');
  expect(summary()).toContain('请求数7');
  expect(aiUsageApi.page).toHaveBeenCalledTimes(1);
  w.unmount();
});
it('separates tenant window totals from page counts and filters by public model', async () => {
  const now = new Date().toISOString();
  const items = Array.from({ length: 51 }, (_, i) => ({
    requestId: String(i),
    accountId: p.id,
    modelId: i ? 'auriga' : 'custom',
    outcome: 'completed' as const,
    usageQuality: 'confirmed' as const,
    inputTokens: i ? 1 : null,
    outputTokens: null,
    costMicros: i ? 1 : null,
    frozenMicros: 0,
    frozenTokens: 0,
    currency: 'USD',
    dayPeriodStart: now,
    monthPeriodStart: now,
    priceVersion: '1',
    createdAt: now,
  }));
  vi.mocked(aiUsageApi.page)
    .mockResolvedValueOnce({ items: items.slice(0, 50), nextCursor: 'more' })
    .mockResolvedValueOnce({ items: items.slice(50) });
  const w = mount(UsageView, { global });
  await flushPromises();
  expect(w.get('[data-testid="usage-snapshot"]').text()).toContain('50');
  expect(w.get('.usage-summary').text()).toContain('请求数51');
  expect(w.get('.usage-summary').text()).toContain('0.000050');
  expect(w.get('[data-test="output-total"]').text()).toContain('未知');
  expect(w.get('details').text()).toContain('51');
  const next = w.findAll('button').find((b) => b.text() === '下一页');
  expect(next).toBeDefined();
  await next!.trigger('click');
  expect(w.get('[data-testid="usage-snapshot"]').text()).toContain('1 条');
  await w.get('[name="usageOutcome"]').setValue('completed');
  expect(w.get('[data-testid="usage-snapshot"]').text()).toContain('50 条');
  expect(w.get('[data-test="completed"] dd').text()).toBe('51');
  await w.get('[name="usageModel"]').setValue('custom');
  expect(w.get('[data-testid="usage-snapshot"]').text()).toContain('1');
  expect(w.get('.usage-summary').text()).not.toContain('0.000050');
  expect(w.get('[data-test="input-total"]').text()).toContain('未知');
  w.unmount();
});
it('copies the portal base chosen by the server for the current entry', async () => {
  grant([...perms, 'org.policies.read']);
  const endpoint = 'https://team.example:8443/ai/v1';
  vi.mocked(securityApi.entries).mockResolvedValue({
    portalOrigin: 'http://portal.internal:8080',
    adminOrigin: 'http://admin.internal:8081',
    relayPublicUrl: endpoint,
  } as Awaited<ReturnType<typeof securityApi.entries>>);
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const w = mount(RelayView, { global });
  onTestFinished(() => w.unmount());
  await flushPromises();
  const row = w.get('.relay-endpoint__row');
  expect(row.get('code').text()).toBe(endpoint);
  expect(w.text()).not.toMatch(/portal\.internal|admin\.internal/);
  await row.get('button').trigger('click');
  await flushPromises();
  expect(writeText).toHaveBeenCalledExactlyOnceWith(endpoint);
});
it.each([
  'https://admin.internal/ai/v1',
  'https://user@team.example/ai/v1',
  'https://team.example/ai/v1?debug=1',
  'https://team.example/ai/v1#extra',
  'https://team.example/other',
  'http://portal.internal:8080/ai/v1',
  'not-a-url',
  '',
  undefined,
])(
  'does not offer an unusable base URL or fall back to a private origin behind a proxy (%s)',
  async (relayPublicUrl) => {
    vi.stubGlobal(
      'location',
      new URL('https://admin.team.example/models/relay'),
    );
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    grant([...perms, 'org.policies.read']);
    vi.mocked(securityApi.entries).mockResolvedValue({
      portalOrigin: 'http://portal.internal:8080',
      adminOrigin: 'https://admin.internal',
      relayPublicUrl,
    } as Awaited<ReturnType<typeof securityApi.entries>>);
    const w = mount(RelayView, { global });
    onTestFinished(() => w.unmount());
    await flushPromises();
    expect(w.find('.relay-endpoint__row').exists()).toBe(false);
    expect(w.text()).toContain('成员门户');
    expect(w.text().includes('成员门户的模型地址使用 HTTP')).toBe(
      relayPublicUrl === 'http://portal.internal:8080/ai/v1',
    );
  },
);
it('retains the configured member base for direct installations on HTTP', async () => {
  vi.stubGlobal('location', new URL('http://team.host:8081/models/relay'));
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  grant([...perms, 'org.policies.read']);
  vi.mocked(securityApi.entries).mockResolvedValue({
    portalOrigin: 'http://team.host:8080',
    adminOrigin: 'http://team.host:8081',
  } as Awaited<ReturnType<typeof securityApi.entries>>);
  const w = mount(RelayView, { global });
  onTestFinished(() => w.unmount());
  await flushPromises();
  expect(w.get('.relay-endpoint__row code').text()).toBe(
    'http://team.host:8080/ai/v1',
  );
});
it('explains mixed transport for direct legacy consoles without offering a copy button', async () => {
  vi.stubGlobal('location', new URL('https://admin.team.example/models/relay'));
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  grant([...perms, 'org.policies.read']);
  vi.mocked(securityApi.entries).mockResolvedValue({
    portalOrigin: 'http://member.example',
    adminOrigin: 'https://admin.team.example',
  } as Awaited<ReturnType<typeof securityApi.entries>>);
  const w = mount(RelayView, { global });
  onTestFinished(() => w.unmount());
  await flushPromises();
  expect(w.find('.relay-endpoint__row').exists()).toBe(false);
  expect(w.text()).toContain('成员门户的模型地址使用 HTTP');
  expect(w.text()).toContain('HTTPS');
  expect(w.text()).not.toContain('http://member.example');
});
