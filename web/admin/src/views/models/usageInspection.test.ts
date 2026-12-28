import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, expect, it, vi } from 'vitest';
import { createAurigaI18n } from '@auriga/shared';
import { aiUsageApi, type TenantUsage } from '../../admin/aiUsageApi';
import UsageView from './UsageView.vue';
import UsageSummary from './UsageSummary.vue';

vi.mock('../../admin/aiUsageApi', () => ({ aiUsageApi: { page: vi.fn() } }));
vi.mock('../../admin/api', () => ({
  adminApi: { membership: async () => ({ permissions: ['ai.usage.admin'] }) },
}));
vi.mock('vue-router', () => ({ useRoute: () => ({ query: {} }) }));

const accountId = '01234567-0000-4000-8000-000000000001';
const now = new Date().toISOString();
function makeRow(i: number, patch: Partial<TenantUsage> = {}): TenantUsage {
  return {
    requestId: '7bcdef02-0000-4000-8000-' + String(i).padStart(12, '0'),
    accountId,
    modelId: 'example-pool',
    outcome: 'completed',
    usageQuality: 'confirmed',
    inputTokens: 7,
    outputTokens: 2,
    frozenMicros: 0,
    costMicros: 1,
    frozenTokens: 0,
    currency: 'USD',
    createdAt: now,
    dayPeriodStart: '2026-01-02T00:00:00Z',
    monthPeriodStart: '2026-01-01T00:00:00Z',
    priceVersion: 'rate-at-admission',
    ...patch,
  };
}
function ui(language: 'zh-CN' | 'en' = 'zh-CN') {
  return {
    plugins: [createAurigaI18n(language)],
    stubs: {
      ModelsModuleShell: { template: '<div><slot /></div>' },
      AdminDetailDrawer: {
        props: ['open'],
        template: '<section v-if="open" class="drawer"><slot /></section>',
      },
    },
  };
}
afterEach(() => {
  vi.resetAllMocks();
});
it('finds a request in the full window, opens only that record and closes it on filter or scope changes', async () => {
  const rows = Array.from({ length: 50 }, (_, i) => makeRow(i));
  const fail = makeRow(9123, {
    outcome: 'failed',
    inputTokens: 0,
    outputTokens: 0,
    costMicros: 0,
  });
  vi.mocked(aiUsageApi.page)
    .mockResolvedValueOnce({ items: rows, nextCursor: 'two' })
    .mockResolvedValueOnce({ items: [fail] });
  const w = mount(UsageView, { global: ui() });
  await flushPromises();
  expect(w.get('[data-test="token-total"]').text()).toBe('450');
  expect(
    w.find('[name="usageOutcome"] option[value="reserved"]').exists(),
  ).toBe(false);
  expect(
    w.find('[name="usageOutcome"] option[value="dispatching"]').exists(),
  ).toBe(false);
  const find = w.get('[name="usageRequest"]');
  const next = w.findAll('button').find((b) => b.text() === '下一页');
  await next!.trigger('click');
  await find.setValue('  ' + fail.requestId.toUpperCase() + '  ');
  expect(w.get('.usage-summary').text()).toContain('请求数1');
  expect(w.get('[data-test="failed"] dd').text()).toBe('1');
  expect(w.get('[data-test="token-total"]').text()).toBe('0');
  expect(w.get('details tbody').text()).toContain('1');
  expect(w.findAll('.usage-request')).toHaveLength(1);
  await w.get('.usage-request').trigger('click');
  const drawer = () => w.get('.drawer').text();
  expect(drawer()).toContain(fail.requestId);
  expect(drawer()).toContain('rate-at-admission');
  expect(drawer()).toContain('2026-01-02');
  expect(drawer()).toContain('2026-01-01');
  expect(drawer()).toContain('失败');
  expect(drawer()).toContain('0.000000 USD');
  expect(drawer()).not.toContain(rows[0]!.requestId);
  await find.setValue('7bcdef02');
  expect(w.findAll('.usage-request')).toHaveLength(50);
  expect(w.find('.drawer').exists()).toBe(false);
  await find.setValue(fail.requestId);
  await w.get('.usage-request').trigger('click');
  await w.get('[name="usageOutcome"]').setValue('completed');
  expect(w.find('.drawer').exists()).toBe(false);
  expect(w.text()).toContain('没有符合条件的记录');
  await w.get('[data-test="clear-usage-filters"]').trigger('click');
  expect(w.get('.usage-summary').text()).toContain('请求数51');
  await find.setValue('7bcdef02…9123');
  expect(w.findAll('.usage-request')).toHaveLength(1);
  await w.get('.usage-request').trigger('click');
  await w.get('[name="usagePeriod"]').setValue('0');
  expect(w.text()).not.toContain(fail.requestId);
  expect(w.find('[name="usageRequest"]').exists()).toBe(false);
  expect(aiUsageApi.page).toHaveBeenCalledTimes(2);
  w.unmount();
});
it('preserves unknown usage, separate frozen funds and timestamp precision in English', async () => {
  const row = makeRow(32, {
    createdAt: '2025-02-02T00:12:12.123456Z',
    outcome: 'unknown',
    usageQuality: 'unknown',
    frozenMicros: 8,
    frozenTokens: 10,
  });
  vi.mocked(aiUsageApi.page)
    .mockResolvedValueOnce({ items: [] })
    .mockResolvedValueOnce({ items: [row] });
  const w = mount(UsageView, { global: ui('en') });
  await flushPromises();
  await w.get('[name="usagePeriod"]').setValue('0');
  await w.get('form').trigger('submit');
  await flushPromises();
  expect(w.get('[data-test="token-total"]').text()).toContain('Unknown');
  await w.get('.usage-request').trigger('click');
  const drawer = w.get('.drawer').text();
  expect(drawer).toContain(row.createdAt);
  expect(drawer).toContain('Unknown outcome');
  expect(drawer).toContain('0.000008 USD');
  expect(drawer).not.toContain('0.000001 USD');
  expect(w.find('[name="usageRequest"]').exists()).toBe(false);
  w.unmount();
});
it.each(['zh-CN', 'en'] as const)(
  'keeps historical placeholder versions distinct from known charges (%s)',
  async (locale) => {
    const initial = { modelId: 'auriga', priceVersion: 'auriga-placeholder' };
    const unknown = makeRow(2, {
      ...initial,
      outcome: 'unknown',
      usageQuality: 'unknown',
      frozenMicros: 11,
    });
    vi.mocked(aiUsageApi.page).mockResolvedValueOnce({
      items: [
        // A previous client retained the version label after a price change.
        makeRow(1, {
          ...initial,
          costMicros: 390000,
          inputTokens: 1000000,
          outputTokens: 0,
        }),
        unknown,
        makeRow(3, { modelId: 'auriga', priceVersion: 'v2' }),
        makeRow(4, {
          modelId: 'other-pool',
          priceVersion: 'auriga-placeholder',
        }),
        makeRow(5, { ...initial, currency: 'EUR' }),
      ],
    });
    const w = mount(UsageView, { global: ui(locale) });
    const zh = locale === 'zh-CN';
    const summary = () => w.get('[data-test=placeholder-summary]').text();
    try {
      await flushPromises();
      expect(summary()).toContain(
        zh
          ? 'auriga 池有 2 条请求以 USD 计价'
          : 'auriga pool with currency USD and price version auriga-placeholder is 2.',
      );
      expect(summary()).toContain('auriga-placeholder');
      expect(summary()).toContain(zh ? '旧版改价后' : 'after a price change');
      expect(summary()).not.toContain(
        zh ? '默认占位价' : 'default auriga placeholder rate',
      );
      expect(w.get('.usage-summary').text()).toContain('0.390002');
      expect(w.get('.usage-summary').text()).toContain('0.000011');
      const labels = w.findAll('.usage-table small.relay-badge');
      expect(labels).toHaveLength(2);
      expect(
        labels.some((badge) =>
          badge.element.closest('td')?.textContent?.includes('0.390000 USD'),
        ),
      ).toBe(true);
      expect(labels[0]!.text()).toBe(zh ? '请核对单价' : 'Check rate');
      await w.get('[name="usageRequest"]').setValue(unknown.requestId);
      expect(summary()).toContain(
        zh
          ? 'auriga 池有 1 条请求以 USD 计价'
          : 'auriga pool with currency USD and price version auriga-placeholder is 1.',
      );
      await w.get('.usage-request').trigger('click');
      const drawer = w.get('.drawer').text();
      expect(drawer).toContain('auriga-placeholder');
      expect(drawer).toContain(zh ? '供应商账单' : 'provider bill');
      expect(drawer).toContain(
        zh ? '仅凭版本名无法确定' : 'version name alone',
      );
      expect(drawer).not.toContain(
        zh ? '默认占位价' : 'default auriga placeholder rate',
      );
      expect(drawer).toContain(zh ? '未知 USD' : 'Unknown USD');
      expect(drawer).toContain('0.000011 USD');
      await w.get('[name="usageRequest"]').setValue(makeRow(3).requestId);
      expect(w.find('[data-test=placeholder-summary]').exists()).toBe(false);
      await w.get('.usage-request').trigger('click');
      expect(w.get('.drawer').text()).toContain('v2');
      expect(w.get('.drawer').text()).not.toContain(
        zh ? '占位' : 'placeholder',
      );
      expect(w.get('.drawer').text()).toContain('0.000001 USD');
    } finally {
      w.unmount();
    }
  },
);
it('labels partial sums and does not round unsafe totals', async () => {
  const partial = makeRow(1, { inputTokens: null });
  const w = mount(UsageSummary, {
    props: { rows: [partial, makeRow(2)] },
    global: ui(),
  });
  const total = () => w.get('[data-test="token-total"]').text();
  expect(total()).toContain('11');
  expect(total()).toContain('不含未知部分');
  await w.setProps({
    rows: [makeRow(3, { inputTokens: Number.MAX_SAFE_INTEGER })],
  });
  expect(total()).toContain('未知');
  w.unmount();
});
