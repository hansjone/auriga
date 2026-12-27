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
