import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError, createAurigaI18n } from '@auriga/shared';
import ModelImportPanel from './ModelImportPanel.vue';
import { relayApi, type RelayPool } from '../../admin/relayApi';
import { adminApi } from '../../admin/api';
vi.mock('../../admin/relayApi', () => ({
  relayApi: { providerModels: vi.fn(), pools: vi.fn(), createPool: vi.fn() },
}));
vi.mock('../../admin/api', () => ({ adminApi: { membership: vi.fn() } }));
const permissions = ['ai.providers.read', 'ai.providers.write'];
const provider = {
  id: 'p',
  configuration: {
    name: 'Provider',
    kind: 'openai' as const,
    baseUrl: 'https://api.example.com',
    enabled: true,
  },
  hasCredential: true,
};
const global = { plugins: [createAurigaI18n('zh-CN')] };
const make = () =>
  mount(ModelImportPanel, {
    global,
    props: { providers: [provider], pools: [], providerId: 'p', permissions },
  });
let saved: RelayPool[];
beforeEach(() => {
  saved = [];
  vi.mocked(adminApi.membership).mockResolvedValue({ permissions } as Awaited<
    ReturnType<typeof adminApi.membership>
  >);
  vi.mocked(relayApi.providerModels).mockResolvedValue({
    items: [
      { id: 'a', contextWindow: 64000, maxOutputTokens: 8192 },
      { id: 'b' },
    ],
  });
  vi.mocked(relayApi.pools).mockImplementation(async () => ({
    items: [...saved],
  }));
  vi.mocked(relayApi.createPool).mockImplementation(async (body) => {
    saved.push(JSON.parse(JSON.stringify(body)));
    return body;
  });
});
afterEach(() => vi.resetAllMocks());
it('shows the upstream returned values separately from adopted recommendations and manual import overrides', async () => {
  const w = make();
  try {
    await flushPromises();
    await w.get('input[value="a"]').setValue(true);
    await w.get('input[value="b"]').setValue(true);
    await w.get('[data-testid="import-preview"]').trigger('click');
    await w.get('[name="importRecommendedContext"]').setValue('1000000');
    await w.get('[name="importRecommendedOutput"]').setValue('64000');
    expect(w.get('[data-testid="import-context-upstream-0"]').text()).toContain(
      '64,000',
    );
    expect(w.get('[data-testid="import-output-upstream-1"]').text()).toContain(
      '未提供',
    );
    expect(
      w.get('[data-testid="import-context-effective-1"]').text(),
    ).toContain('管理员推荐值');
    await w.get('[name="importContext0"]').setValue('50000');
    expect(
      w.get('[data-testid="import-context-effective-0"]').text(),
    ).toContain('50,000');
    expect(
      w.get('[data-testid="import-context-effective-0"]').text(),
    ).toContain('手动覆盖');
    expect(w.get('[data-testid="import-context-upstream-0"]').text()).toContain(
      '64,000',
    );
  } finally {
    w.unmount();
  }
});
it.each([
  ['upstream_timeout', '超时'],
  ['upstream_dns', '解析'],
  ['upstream_tls', 'TLS'],
  ['upstream_connect', '连接'],
  ['upstream_unauthorized', '供应商拒绝'],
  ['upstream_auth_rejected', '供应商未接受认证（401）'],
  ['upstream_forbidden', '供应商拒绝访问模型目录（403）'],
  ['upstream_rate_limited', '频繁'],
  ['catalog_too_large', '超出'],
  ['unexpected private detail', '暂时无法获取'],
])(
  'explains a catalog failure without showing empty success: %s',
  async (reason, expected) => {
    vi.mocked(relayApi.providerModels).mockRejectedValueOnce(
      new ApiError({
        status: 503,
        code: 'common.unavailable',
        title: 'unexpected private detail',
        params: { reason },
      }),
    );
    const w = make();
    try {
      await flushPromises();
      expect(w.get('[role="alert"]').text()).toContain(expected);
      if (reason === 'upstream_connect') {
        expect(w.get('[role="alert"]').text()).toContain('请稍后重试');
        expect(w.get('[role="alert"]').text()).toContain('服务器的出网连接');
        expect(w.get('[role="alert"]').text()).not.toContain('密钥');
        expect(relayApi.providerModels).toHaveBeenCalledTimes(1);
      }
      if (reason === 'upstream_forbidden') {
        expect(w.text()).toContain('访问限制');
        expect(w.text()).not.toContain('检查已配置的密钥');
      }
      expect(w.text()).not.toContain('unexpected private detail');
      expect(w.text()).not.toContain('供应商没有返回');
      await w
        .findAll('button')
        .find((b) => b.text() === '获取供应商模型')!
        .trigger('click');
      await flushPromises();
      expect(w.find('[role="alert"]').exists()).toBe(false);
      expect(w.findAll('.relay-catalog-row')).toHaveLength(2);
      expect(relayApi.providerModels).toHaveBeenCalledTimes(2);
      expect(relayApi.createPool).not.toHaveBeenCalled();
    } finally {
      w.unmount();
    }
  },
);

it('keeps local permission errors separate from provider authentication', async () => {
  vi.mocked(relayApi.providerModels).mockRejectedValueOnce(
    new ApiError({
      status: 403,
      code: 'common.forbidden',
      title: 'Forbidden',
      params: { reason: 'upstream_unauthorized' },
    }),
  );
  const w = make();
  try {
    await flushPromises();
    expect(w.get('[role="alert"]').text()).toContain('没有此操作所需权限');
    expect(w.text()).not.toContain('供应商拒绝');
    expect(w.text()).not.toContain('手动填写');
  } finally {
    w.unmount();
  }
});

it('distinguishes a filter miss from an empty catalog', async () => {
  const w = make();
  try {
    await flushPromises();
    await w.get('[name="importSearch"]').setValue('not-present');
    expect(w.text()).toContain('没有匹配');
    expect(w.text()).not.toContain('供应商没有返回');
    vi.mocked(relayApi.providerModels).mockResolvedValueOnce({ items: [] });
    await w
      .findAll('button')
      .find((b) => b.text() === '获取供应商模型')!
      .trigger('click');
    await flushPromises();
    expect(w.text()).toContain('供应商没有返回');
    expect(w.text()).not.toContain('没有匹配');
    expect(w.find('[role="alert"]').exists()).toBe(false);
  } finally {
    w.unmount();
  }
});

it('shows retained recommendations when returning to selection and rebuilding the preview', async () => {
  const w = make();
  await flushPromises();
  await w.get('input[value="b"]').setValue(true);
  await w.get('[data-testid="import-preview"]').trigger('click');
  await w.get('[name="importRecommendedContext"]').setValue('1000000');
  await w.get('[name="importRecommendedOutput"]').setValue('64000');
  await w
    .findAll('button')
    .find((button) => button.text() === '返回选择')!
    .trigger('click');
  await w.get('[data-testid="import-preview"]').trigger('click');
  expect(
    (w.get('[name="importContext0"]').element as HTMLInputElement).value,
  ).toBe('1000000');
  expect(
    (w.get('[name="importOutput0"]').element as HTMLInputElement).value,
  ).toBe('64000');
  w.unmount();
});
it('validates a changed model against retained recommendations before freezing a body and allows correcting the row', async () => {
  vi.mocked(relayApi.providerModels).mockResolvedValue({
    items: [{ id: 'b' }, { id: 'small', contextWindow: 32768 }],
  });
  const w = make();
  await flushPromises();
  await w.get('input[value="b"]').setValue(true);
  await w.get('[data-testid="import-preview"]').trigger('click');
  await w.get('[name="importRecommendedContext"]').setValue('1000000');
  await w.get('[name="importRecommendedOutput"]').setValue('64000');
  await w
    .findAll('button')
    .find((button) => button.text() === '返回选择')!
    .trigger('click');
  await w.get('input[value="b"]').setValue(false);
  await w.get('input[value="small"]').setValue(true);
  await w.get('[data-testid="import-preview"]').trigger('click');
  await w.get('[name="importInputPrice"]').setValue('1');
  await w.get('[name="importOutputPrice"]').setValue('1');
  await goConfirm(w);
  expect(w.get('[data-testid="import-output-effective-0"]').text()).toContain(
    '64,000',
  );
  await w.get('[name="importConfirmed"]').setValue(true);
  expect(
    (w.get('[data-testid="import-run"]').element as HTMLButtonElement).disabled,
  ).toBe(true);
  await w.get('[data-testid="import-run"]').trigger('click');
  await flushPromises();
  expect(relayApi.createPool).not.toHaveBeenCalled();
  await w
    .findAll('button')
    .find((button) => button.text() === '返回配置')!
    .trigger('click');
  await w.get('[name="importOutput0"]').setValue('4096');
  await goConfirm(w);
  await w.get('[name="importConfirmed"]').setValue(true);
  await w.get('[data-testid="import-run"]').trigger('click');
  await flushPromises();
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({
    contextWindow: 32768,
    maxOutputTokens: 4096,
    capabilities: { maxOutputTokensMode: 'manual' },
  });
  w.unmount();
});
it('persists inherited metadata and configured recommendations while treating a typed row value as an explicit override', async () => {
  vi.mocked(relayApi.providerModels).mockResolvedValue({
    items: [
      { id: 'a', contextWindow: 2000000, maxOutputTokens: 128000 },
      { id: 'b' },
    ],
  });
  const w = make();
  await flushPromises();
  await w.get('input[value="a"]').setValue(true);
  await w.get('input[value="b"]').setValue(true);
  await w.get('[data-testid="import-preview"]').trigger('click');
  await w.get('[name="importRecommendedContext"]').setValue('1000000');
  await w.get('[name="importRecommendedOutput"]').setValue('64000');
  expect(
    (w.get('[name="importContext0"]').element as HTMLInputElement).value,
  ).toBe('2000000');
  expect(
    (w.get('[name="importContext1"]').element as HTMLInputElement).value,
  ).toBe('1000000');
  await w.get('[name="importContext0"]').setValue('750000');
  expect(
    (w.get('[name="importContextMode0"]').element as HTMLSelectElement).value,
  ).toBe('manual');
  await w.get('[name="importInputPrice"]').setValue('1');
  await w.get('[name="importOutputPrice"]').setValue('1');
  await goConfirm(w);
  await w.get('[name="importConfirmed"]').setValue(true);
  await w.get('[data-testid="import-run"]').trigger('click');
  await flushPromises();
  expect(saved[0]).toMatchObject({
    contextWindow: 750000,
    maxOutputTokens: 128000,
    capabilities: {
      sourceModel: 'a',
      contextWindowMode: 'manual',
      maxOutputTokensMode: 'inherit',
      upstream: {
        model: { id: 'a', contextWindow: 2000000, maxOutputTokens: 128000 },
      },
    },
  });
  expect(saved[1]).toMatchObject({
    contextWindow: 1000000,
    maxOutputTokens: 64000,
    capabilities: {
      sourceModel: 'b',
      contextWindowMode: 'inherit',
      maxOutputTokensMode: 'inherit',
      recommendedContextWindow: 1000000,
      recommendedMaxOutputTokens: 64000,
      upstream: { model: { id: 'b' } },
    },
  });
  w.unmount();
});
it('disables bulk selection when all public IDs are taken and keeps individual alias previews available', async () => {
  const w = make();
  try {
    await w.setProps({ pools: [{ id: 'a' }, { id: 'b' }] as RelayPool[] });
    await flushPromises();
    const pick = w.findAll('button').find((b) => b.text() === '勾选未重名项')!;
    expect(pick.attributes('disabled')).toBeDefined();
    expect(w.text()).toContain('有 2 个模型与已发布的公开 ID 重名');
    expect(w.text()).toContain('批量勾选会跳过它们');
    await w.get('input[value="b"]').setValue(true);
    expect(w.text()).toContain('已选 1 个');
    await w.get('[data-testid="import-preview"]').trigger('click');
    expect(w.text()).toContain('公开 ID 已存在');
    expect(
      (w.get('[name="importAlias0"]').element as HTMLInputElement).value,
    ).toBe('b');
    expect(relayApi.createPool).not.toHaveBeenCalled();
  } finally {
    w.unmount();
  }
});

it('only adds new search matches and preserves selections outside the current search', async () => {
  const w = make();
  try {
    await w.setProps({ pools: [{ id: 'a' } as RelayPool] });
    await flushPromises();
    const button = (name: string) =>
      w.findAll('button').find((b) => b.text() === name)!;
    const add = button('勾选未重名项');
    const clear = button('清除结果中的勾选');
    const query = w.get('[name="importSearch"]');
    expect(clear.attributes('disabled')).toBeDefined();
    expect(add.attributes('disabled')).toBeUndefined();
    await add.trigger('click');
    expect(
      (w.get('input[value="a"]').element as HTMLInputElement).checked,
    ).toBe(false);
    expect(
      (w.get('input[value="b"]').element as HTMLInputElement).checked,
    ).toBe(true);
    expect(add.attributes('disabled')).toBeDefined();
    await query.setValue('a');
    expect(clear.attributes('disabled')).toBeDefined();
    expect(add.attributes('disabled')).toBeDefined();
    await w.get('input[value="a"]').setValue(true);
    expect(w.text()).toContain('已选 2 个');
    await clear.trigger('click');
    expect(w.text()).toContain('已选 1 个');
    await query.setValue('no-match');
    expect(add.attributes('disabled')).toBeDefined();
    expect(clear.attributes('disabled')).toBeDefined();
    expect(w.text()).not.toContain('批量勾选会跳过');
    await query.setValue('b');
    expect(
      (w.get('input[value="b"]').element as HTMLInputElement).checked,
    ).toBe(true);
    expect(clear.attributes('disabled')).toBeUndefined();
    expect(relayApi.createPool).not.toHaveBeenCalled();
  } finally {
    w.unmount();
  }
});

it('clears every selected search result including a manually selected existing model', async () => {
  const w = make();
  await w.setProps({ pools: [{ id: 'a' } as RelayPool] });
  await flushPromises();
  await w.get('input[value="a"]').setValue(true);
  await w
    .findAll('button')
    .find((button) => button.text() === '清除结果中的勾选')!
    .trigger('click');
  expect((w.get('input[value="a"]').element as HTMLInputElement).checked).toBe(
    false,
  );
  w.unmount();
});
it('allows an already published upstream model to receive a new alias without overwriting its existing public ID', async () => {
  const w = make();
  await w.setProps({ pools: [{ id: 'a' } as RelayPool] });
  await flushPromises();
  expect(w.get('input[value="a"]').attributes('disabled')).toBeUndefined();
  await w.get('input[value="a"]').setValue(true);
  await w.get('[data-testid="import-preview"]').trigger('click');
  expect(w.text()).toContain('公开 ID 已存在');
  await w.get('[name="importAlias0"]').setValue('new-alias');
  await w.get('[name="importInputPrice"]').setValue('1');
  await w.get('[name="importOutputPrice"]').setValue('1');
  await goConfirm(w);
  await w.get('[name="importConfirmed"]').setValue(true);
  await w.get('[data-testid="import-run"]').trigger('click');
  await flushPromises();
  expect(vi.mocked(relayApi.createPool).mock.calls[0]?.[0]).toMatchObject({
    id: 'new-alias',
    routes: [{ providerId: 'p', model: 'a', weight: 1 }],
  });
  w.unmount();
});
async function goConfirm(w: ReturnType<typeof make>) {
  await w.get('[data-testid="import-next-confirm"]').trigger('click');
}
async function prepare(w: ReturnType<typeof make>) {
  await flushPromises();
  await w.get('input[type="checkbox"][value="a"]').setValue(true);
  await w.get('input[type="checkbox"][value="b"]').setValue(true);
  await w.get('[data-testid="import-preview"]').trigger('click');
  await w.get('[data-testid="import-use-suggested"]').trigger('click');
  await w.get('[name="importInputPrice"]').setValue('1');
  await w.get('[name="importOutputPrice"]').setValue('1');
  await goConfirm(w);
  await w.get('[name="importConfirmed"]').setValue(true);
}
it('uses USD labels, rejects sub-micro precision and sends the exact reviewed prices in the batch', async () => {
  const w = make();
  try {
    await flushPromises();
    await w.get('input[type="checkbox"][value="a"]').setValue(true);
    await w.get('[data-testid="import-preview"]').trigger('click');
    await w.get('[data-testid="import-use-suggested"]').trigger('click');
    expect(w.text()).toContain('每百万输入 Token 价格（USD）');
    expect(w.text()).not.toContain('USD 微单位');
    await w.get('[name="importInputPrice"]').setValue('0.0000017');
    await w.get('[name="importOutputPrice"]').setValue('1.25');
    expect(w.get('[name="importInputPrice"]').attributes('aria-invalid')).toBe(
      'true',
    );
    await goConfirm(w);
    await w.get('[name="importConfirmed"]').setValue(true);
    expect(
      w.get('[data-testid="import-run"]').attributes('disabled'),
    ).toBeDefined();
    expect(relayApi.createPool).not.toHaveBeenCalled();
    await w
      .findAll('button')
      .find((b) => b.text() === '返回配置')!
      .trigger('click');
    await w.get('[name="importInputPrice"]').setValue('0.000001');
    await goConfirm(w);
    expect(w.text()).toContain('$0.000001');
    expect(w.text()).toContain('$1.25');
    await w.get('[name="importConfirmed"]').setValue(true);
    await w.get('[data-testid="import-run"]').trigger('click');
    await flushPromises();
    expect(saved).toHaveLength(1);
    expect(saved[0]!.price).toMatchObject({
      inputMicrosPerMillionTokens: 1,
      outputMicrosPerMillionTokens: 1250000,
    });
  } finally {
    w.unmount();
  }
});
it('previews and imports on HTTP without crypto.randomUUID, and requires fresh confirmation', async () => {
  vi.stubGlobal('crypto', {
    getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto),
  });
  const w = make();
  try {
    await prepare(w);
    await w
      .findAll('button')
      .find((button) => button.text() === '返回配置')!
      .trigger('click');
    await w.get('[name="importOutput0"]').setValue('4096');
    await goConfirm(w);
    const submit = w.get('[data-testid="import-run"]');
    expect(submit.attributes('disabled')).toBeDefined();
    await submit.trigger('click');
    expect(relayApi.createPool).not.toHaveBeenCalled();
    await w.get('[name="importConfirmed"]').setValue(true);
    expect(submit.attributes('disabled')).toBeUndefined();
    await submit.trigger('click');
    await flushPromises();
    const writes = vi.mocked(relayApi.createPool).mock.calls;
    expect(writes).toHaveLength(2);
    const uuid =
      /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;
    expect(writes[0][1]).toMatch(uuid);
    expect(writes[1][1]).toMatch(uuid);
    expect(writes[0][1]).not.toBe(writes[1][1]);
    expect(saved[0].price.version).toMatch(uuid);
    expect(saved[0].maxOutputTokens).toBe(4096);
    expect(saved[0].price.inputMicrosPerMillionTokens).toBe(1_000_000);
    expect(w.text()).toContain('已保存 2 / 2');
  } finally {
    w.unmount();
    vi.unstubAllGlobals();
  }
});
it('previews independent public aliases, inherits known capabilities and leaves unknown values uncapped with positive pricing', async () => {
  const w = make();
  await flushPromises();
  await w.get('input[value="a"]').setValue(true);
  await w.get('input[value="b"]').setValue(true);
  await w.get('[data-testid="import-preview"]').trigger('click');
  expect(
    (w.get('[name="importContext0"]').element as HTMLInputElement).value,
  ).toBe('64000');
  expect(
    (w.get('[name="importOutput0"]').element as HTMLInputElement).value,
  ).toBe('8192');
  expect(
    (w.get('[name="importContext1"]').element as HTMLInputElement).value,
  ).toBe('0');
  await w.get('[data-testid="import-use-suggested"]').trigger('click');
  await w.get('[name="importInputPrice"]').setValue('0');
  await w.get('[name="importOutputPrice"]').setValue('1');
  await goConfirm(w);
  await w.get('[name="importConfirmed"]').setValue(true);
  expect(
    w.get('[data-testid="import-run"]').attributes('disabled'),
  ).toBeDefined();
  await w
    .findAll('button')
    .find((button) => button.text() === '返回配置')!
    .trigger('click');
  await w.get('[name="importInputPrice"]').setValue('1');
  await w.get('[name="importAlias0"]').setValue('public-a');
  await goConfirm(w);
  await w.get('[name="importConfirmed"]').setValue(true);
  await w.get('[data-testid="import-run"]').trigger('click');
  await flushPromises();
  expect(saved.map((v) => v.id)).toEqual(['public-a', 'b']);
  expect(saved[0].routes).toEqual([{ providerId: 'p', model: 'a', weight: 1 }]);
  expect(saved[1].contextWindow).toBe(0);
  expect(saved[1].maxOutputTokens).toBe(0);
  expect(w.text()).toContain('已保存 2 / 2');
  w.unmount();
});
it('retries only failed items with the same key and never replays successful items', async () => {
  let attempts = 0;
  vi.mocked(relayApi.createPool).mockImplementation(async (body) => {
    if (body.id === 'b' && ++attempts === 1) throw Error('network');
    saved.push(JSON.parse(JSON.stringify(body)));
    return body;
  });
  const w = make();
  await prepare(w);
  await w.get('[data-testid="import-run"]').trigger('click');
  await flushPromises();
  expect(saved.map((v) => v.id)).toEqual(['a']);
  const key = vi.mocked(relayApi.createPool).mock.calls[1][1];
  await w.get('[data-testid="import-run"]').trigger('click');
  await flushPromises();
  expect(vi.mocked(relayApi.createPool).mock.calls.map((v) => v[0].id)).toEqual(
    ['a', 'b', 'b'],
  );
  expect(vi.mocked(relayApi.createPool).mock.calls[2][1]).toBe(key);
  w.unmount();
});
it('recovers a persisted but interrupted save by exact readback without another write', async () => {
  vi.mocked(relayApi.createPool).mockImplementation(async (body) => {
    saved.push(JSON.parse(JSON.stringify(body)));
    if (body.id === 'b') throw Error('connection lost');
    return body;
  });
  const w = make();
  await prepare(w);
  await w.get('[data-testid="import-run"]').trigger('click');
  await flushPromises();
  await w.get('[data-testid="import-run"]').trigger('click');
  await flushPromises();
  expect(relayApi.createPool).toHaveBeenCalledTimes(2);
  expect(w.text()).toContain('已保存 2 / 2');
  w.unmount();
});
it('never overwrites an existing or concurrently created public ID', async () => {
  vi.mocked(relayApi.createPool).mockRejectedValue(
    new ApiError({
      status: 412,
      code: 'common.precondition_failed',
      title: 'Precondition failed',
    }),
  );
  const w = make();
  await prepare(w);
  await w.get('[data-testid="import-run"]').trigger('click');
  await flushPromises();
  expect(w.text()).toContain('已跳过');
  expect(relayApi.createPool).toHaveBeenCalledTimes(2);
  expect(saved).toEqual([]);
  w.unmount();
});
it('allows correcting a preflight conflict to a new alias and preserves the original pool', async () => {
  const original: RelayPool = {
    id: 'a',
    enabled: true,
    contextWindow: 64000,
    maxOutputTokens: 8192,
    routes: [{ providerId: 'original', model: 'original-model', weight: 1 }],
    price: {
      currency: 'USD',
      inputMicrosPerMillionTokens: 1,
      outputMicrosPerMillionTokens: 1,
      version: 'original',
      effectiveAt: '2026-01-01T00:00:00Z',
    },
  };
  const before = structuredClone(original);
  vi.mocked(relayApi.pools).mockResolvedValue({ items: [original] });
  const w = make();
  await flushPromises();
  await w.get('input[value="a"]').setValue(true);
  await w.get('[data-testid="import-preview"]').trigger('click');
  await w.get('[name="importInputPrice"]').setValue('1');
  await w.get('[name="importOutputPrice"]').setValue('1');
  await goConfirm(w);
  await w.get('[name="importConfirmed"]').setValue(true);
  await w.get('[data-testid="import-run"]').trigger('click');
  await flushPromises();
  expect(relayApi.createPool).not.toHaveBeenCalled();
  expect(w.text()).toContain('已跳过');
  await w
    .findAll('button')
    .find((button) => button.text() === '返回配置')!
    .trigger('click');
  await w.get('[name="importAlias0"]').setValue('new-public');
  await goConfirm(w);
  await w.get('[name="importConfirmed"]').setValue(true);
  expect(
    w.get('[data-testid="import-run"]').attributes('disabled'),
  ).toBeUndefined();
  await w.get('[data-testid="import-run"]').trigger('click');
  await flushPromises();
  expect(vi.mocked(relayApi.createPool).mock.calls[0][0].id).toBe('new-public');
  expect(original).toEqual(before);
  expect(w.text()).toContain('已保存 1 / 1');
  w.unmount();
});
it.each([
  // Import mints effectiveAt at Date.now()-60s; samePool allows ≤2m clamp skew.
  ['2025-12-31T23:59:00.12Z', true],
  ['2025-12-31T23:56:59.120Z', false],
] as const)(
  'handles interrupted-save readback timestamp %s without resending',
  async (effectiveAt, same) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-01T00:00:00.120Z'));
    try {
      vi.mocked(relayApi.createPool).mockImplementation(async (body) => {
        const persisted = JSON.parse(JSON.stringify(body)) as RelayPool;
        persisted.price.effectiveAt = effectiveAt;
        saved.push(persisted);
        if (body.id === 'b') throw Error('connection lost');
        return body;
      });
      const w = make();
      await prepare(w);
      await w.get('[data-testid="import-run"]').trigger('click');
      await flushPromises();
      await w.get('[data-testid="import-run"]').trigger('click');
      await flushPromises();
      expect(relayApi.createPool).toHaveBeenCalledTimes(2);
      expect(w.text()).toContain(same ? '已保存 2 / 2' : '已跳过');
      w.unmount();
    } finally {
      vi.useRealTimers();
    }
  },
);
it.each([
  ['iam.step_up_required', '请完成管理员身份验证后重试'],
  ['common.forbidden', '没有此操作所需权限'],
])(
  'shows the actionable response to %s and stops subsequent writes',
  async (code, message) => {
    vi.mocked(relayApi.createPool).mockRejectedValue(
      new ApiError({ status: 403, code, title: 'Forbidden' }),
    );
    const w = make();
    await prepare(w);
    await w.get('[data-testid="import-run"]').trigger('click');
    await flushPromises();
    expect(w.text()).toContain(message);
    expect(relayApi.createPool).toHaveBeenCalledTimes(1);
    w.unmount();
  },
);
it('shows a concrete message for rejected effectiveAt and remints on retry', async () => {
  vi.mocked(relayApi.createPool).mockRejectedValue(
    new ApiError({
      status: 400,
      code: 'common.validation_failed',
      title: 'Bad Request',
      params: { field: '/price/effectiveAt' },
    }),
  );
  const w = make();
  await prepare(w);
  await w.get('[data-testid="import-run"]').trigger('click');
  await flushPromises();
  expect(w.text()).toContain('计价生效时间不被服务器接受');
  expect(w.text()).not.toContain('未确认保存结果');
  const first = vi.mocked(relayApi.createPool).mock.calls[0][0].price
    .effectiveAt;
  expect(first).toEqual(expect.any(String));
  const submitted = Date.parse(first);
  expect(Date.now() - submitted).toBeGreaterThanOrEqual(50_000);
  expect(Date.now() - submitted).toBeLessThan(120_000);
  await w.get('[name="importConfirmed"]').setValue(true);
  await w.get('[data-testid="import-run"]').trigger('click');
  await flushPromises();
  // prepare() selects two models; each run attempts both after reminting bodies.
  expect(relayApi.createPool).toHaveBeenCalledTimes(4);
  const attempts = vi.mocked(relayApi.createPool).mock.calls;
  expect(new Set(attempts.map(([, key]) => key)).size).toBe(4);
  expect(attempts[2][0].price.version).not.toBe(attempts[0][0].price.version);
  const retried = vi.mocked(relayApi.createPool).mock.calls[2][0].price
    .effectiveAt;
  expect(Date.now() - Date.parse(retried)).toBeGreaterThanOrEqual(50_000);
  expect(Date.now() - Date.parse(retried)).toBeLessThan(120_000);
  w.unmount();
});
it('shows generic invalid for other definite 400 rejections', async () => {
  vi.mocked(relayApi.createPool).mockRejectedValue(
    new ApiError({
      status: 400,
      code: 'common.validation_failed',
      title: 'Bad Request',
    }),
  );
  const w = make();
  await prepare(w);
  await w.get('[data-testid="import-run"]').trigger('click');
  await flushPromises();
  expect(w.text()).toContain('请检查填写内容');
  expect(w.text()).not.toContain('未确认保存结果');
  w.unmount();
});
it('stops subsequent writes when fresh permissions are revoked', async () => {
  vi.mocked(adminApi.membership)
    .mockResolvedValueOnce({ permissions } as Awaited<
      ReturnType<typeof adminApi.membership>
    >)
    .mockResolvedValueOnce({ permissions: [] } as unknown as Awaited<
      ReturnType<typeof adminApi.membership>
    >);
  const w = make();
  await prepare(w);
  await w.get('[data-testid="import-run"]').trigger('click');
  await flushPromises();
  expect(relayApi.createPool).toHaveBeenCalledTimes(1);
  expect(w.text()).toContain('没有此操作所需权限');
  w.unmount();
});
it('stop aborts an in-flight request and does not dispatch later models', async () => {
  vi.mocked(relayApi.createPool).mockImplementation(
    (_body, _key, signal) =>
      new Promise((_resolve, reject) =>
        signal!.addEventListener('abort', () =>
          reject(new DOMException('Aborted', 'AbortError')),
        ),
      ),
  );
  const w = make();
  await prepare(w);
  await w.get('[data-testid="import-run"]').trigger('click');
  await flushPromises();
  await w.get('[data-testid="import-stop"]').trigger('click');
  await flushPromises();
  expect(relayApi.createPool).toHaveBeenCalledTimes(1);
  expect(w.text()).toContain('未确认保存结果');
  w.unmount();
});
