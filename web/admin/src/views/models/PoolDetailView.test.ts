import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createAurigaI18n } from '@auriga/shared';
import PoolDetailView from './PoolDetailView.vue';
import { relayApi } from '../../admin/relayApi';
import { adminApi } from '../../admin/api';

vi.mock('../../admin/relayApi', () => ({
  relayApi: {
    providers: vi.fn(),
    pools: vi.fn(),
  },
}));
vi.mock('../../admin/api', () => ({ adminApi: { membership: vi.fn() } }));

const providerId = '019a0000-0000-7000-8000-000000000001';
const provider = {
  id: providerId,
  configuration: {
    name: '主供应商',
    kind: 'openai' as const,
    baseUrl: 'https://api.example.com',
    enabled: true,
  },
  hasCredential: true,
};

const pool = {
  id: 'gpt-public',
  enabled: true,
  contextWindow: 128000,
  maxOutputTokens: 4096,
  routes: [{ providerId, model: 'gpt-real', weight: 1 }],
  capabilities: {
    sourceProviderId: providerId,
    sourceModel: 'gpt-real',
    contextWindowMode: 'inherit' as const,
    maxOutputTokensMode: 'manual' as const,
    recommendedContextWindow: 64000,
    recommendedMaxOutputTokens: 2048,
    upstream: {
      providerId,
      model: {
        id: 'gpt-real',
        contextWindow: 128000,
        maxOutputTokens: 8192,
      },
    },
  },
  price: {
    currency: 'USD' as const,
    inputMicrosPerMillionTokens: 2_500_000,
    outputMicrosPerMillionTokens: 10_000_000,
    version: 'v1',
    effectiveAt: '2026-01-01T00:00:00Z',
  },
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
    AdminRefreshIcon: { template: '<span />' },
    AdminStatus: {
      props: ['label', 'tone'],
      template: '<span>{{ label }}</span>',
    },
    ElButton: { template: '<button><slot /></button>' },
  },
};

beforeEach(() => {
  vi.mocked(adminApi.membership).mockResolvedValue({
    permissions: ['ai.providers.read'],
  } as Awaited<ReturnType<typeof adminApi.membership>>);
  vi.mocked(relayApi.providers).mockResolvedValue({ items: [provider] });
  vi.mocked(relayApi.pools).mockResolvedValue({ items: [pool] });
});

afterEach(() => {
  vi.resetAllMocks();
});

it('renders pool detail tabs with real capability and price fields', async () => {
  const w = mount(PoolDetailView, {
    props: { poolId: 'gpt-public' },
    global,
  });
  await flushPromises();

  expect(w.get('[data-testid="pool-detail"]').text()).toContain('gpt-public');
  expect(w.get('[data-testid="pool-panel-overview"]').text()).toContain(
    '128,000',
  );
  expect(w.get('[data-testid="pool-route-0"]').text()).toContain('主供应商');
  expect(w.get('[data-testid="pool-route-0"]').text()).toContain('gpt-real');

  await w.get('[data-testid="pool-tab-capabilities"]').trigger('click');
  const context = w.get('[data-testid="pool-capability-context"]').text();
  expect(context).toContain('128,000');
  expect(context).toContain('64,000');
  expect(context).toContain('当前来源：上游目录');

  const output = w.get('[data-testid="pool-capability-output"]').text();
  expect(output).toContain('8,192');
  expect(output).toContain('4,096');
  expect(output).toContain('当前来源：手动覆盖');

  expect(w.get('[data-testid="pool-detail-crumb"]').text()).toContain(
    '模型与用量',
  );

  await w.get('[data-testid="pool-tab-pricing"]').trigger('click');
  const pricing = w.get('[data-testid="pool-panel-pricing"]').text();
  expect(pricing).toContain('$2.50');
  expect(pricing).toContain('$10.00');
  expect(pricing).toContain('USD / 百万 Token');
  expect(pricing).not.toContain('USD 微单位');
  expect(pricing).not.toContain('默认占位价');
  w.unmount();
});

it('distinguishes the default placeholder from a configured low price', async () => {
  for (const [version, input, output, isPlaceholder] of [
    ['auriga-placeholder', 1, 1, true],
    ['v2', 1, 1, false],
    ['auriga-placeholder', 1, 450000, false],
    ['auriga-placeholder', 250000, 1, false],
  ] as const) {
    vi.mocked(relayApi.pools).mockResolvedValue({
      items: [
        {
          ...pool,
          id: 'auriga',
          price: {
            ...pool.price,
            inputMicrosPerMillionTokens: input,
            outputMicrosPerMillionTokens: output,
            version,
          },
        },
      ],
    });
    const w = mount(PoolDetailView, { props: { poolId: 'auriga' }, global });
    try {
      await flushPromises();
      expect(
        w
          .get('[data-testid="pool-panel-overview"]')
          .text()
          .includes('默认占位价'),
      ).toBe(isPlaceholder);
      await w.get('[data-testid="pool-tab-pricing"]').trigger('click');
      const text = w.get('[data-testid="pool-panel-pricing"]').text();
      expect(text).toContain('$0.000001');
      expect(text.includes('默认占位价')).toBe(isPlaceholder);
    } finally {
      w.unmount();
    }
  }
});
it('shows an empty error when the pool id is missing', async () => {
  const w = mount(PoolDetailView, {
    props: { poolId: 'missing' },
    global,
  });
  await flushPromises();
  expect(w.text()).toContain('未找到该模型池');
  w.unmount();
});
