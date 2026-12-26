import { flushPromises, mount } from '@vue/test-utils';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import ElementPlus from 'element-plus';
import { createAurigaI18n, ApiError } from '@auriga/shared';
import EgressView from '../src/views/security/EgressView.vue';
import { securityApi, type EgressStatus } from '../src/admin/securityApi';
import { adminApi } from '../src/admin/api';

const receipt: EgressStatus = {
  savedVersion: '3',
  distributedVersion: '3',
  reportVersion: '3',
  appliedVersion: '3',
  result: 'applied',
  phase: 'effective',
  nodeId: 'egress-primary',
  reportedAt: '2026-12-26T01:00:02Z',
  lastTunnel: {
    family: 'ipv4',
    scope: 'private',
    observedAt: '2026-12-26T01:00:00Z',
    tunnels: '17',
  },
};
beforeEach(() => {
  vi.spyOn(adminApi, 'membership').mockResolvedValue({
    permissions: ['org.policies.read', 'org.policies.write'],
  } as never);
  vi.spyOn(securityApi, 'egress').mockResolvedValue({
    data: {
      key: 'egress',
      version: 3,
      value: { denyDomains: [] },
      updatedAt: '2026-12-26T00:00:00Z',
    },
    etag: '"3"',
  });
  vi.spyOn(securityApi, 'status').mockResolvedValue(receipt);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});
const open = async () => {
  const wrapper = mount(EgressView, {
    global: { plugins: [createAurigaI18n('zh-CN'), ElementPlus] },
  });
  await flushPromises();
  return wrapper;
};
describe('instance egress observation', () => {
  it('renders an observed source class and time only for a matched receipt', async () => {
    const w = await open();
    expect(w.get('[data-testid="exit-observation"]').text()).toContain(
      'IPv4 · 私有地址',
    );
    expect(w.text()).toContain('2026-12-26T01:00:00Z');
    expect(w.text()).not.toContain('中转默认上游出口');
    w.unmount();
  });
  it.each([
    [{ phase: 'distributed', reportVersion: '2' }, '当前版本尚未收到节点回报'],
    [{ phase: 'failed', publicationFailed: true }, '下发失败'],
    [{ phase: 'failed', result: 'failed' }, '应用失败'],
    [{ phase: 'stale' }, '回报已过期'],
    [{ savedVersion: '4' }, '策略已更新'],
  ] satisfies [Partial<EgressStatus>, string][])(
    'hides samples for %o',
    async (patch, label) => {
      vi.mocked(securityApi.status).mockResolvedValue({ ...receipt, ...patch });
      const w = await open();
      expect(w.text()).toContain(label);
      expect(w.text()).not.toContain('IPv4');
      if ('savedVersion' in patch)
        expect(
          w.get('[data-testid="save-policy"]').attributes('disabled'),
        ).toBeDefined();
      w.unmount();
    },
  );
  it('refreshes receipts without discarding edits, clears on revocation and stops at unmount', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const w = await open();
    const box = w.get('textarea');
    await box.setValue('draft.example.org');
    vi.mocked(securityApi.status).mockResolvedValue({
      ...receipt,
      phase: 'stale',
    });
    await vi.advanceTimersByTimeAsync(30000);
    await flushPromises();
    expect(w.text()).toContain('回报已过期');
    expect((box.element as HTMLTextAreaElement).value).toBe(
      'draft.example.org',
    );
    vi.mocked(securityApi.status).mockRejectedValue(
      new ApiError({
        status: 403,
        type: 'about:blank',
        title: 'Forbidden',
        code: 'common.forbidden',
      }),
    );
    await vi.advanceTimersByTimeAsync(30000);
    await flushPromises();
    expect(w.find('[data-testid="save-policy"]').exists()).toBe(false);
    w.unmount();
    await vi.advanceTimersByTimeAsync(30000);
    expect(securityApi.status).toHaveBeenCalledTimes(3);
  });
});
