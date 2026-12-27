import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, expect, it, vi } from 'vitest';
import ElementPlus from 'element-plus';
import { createAurigaI18n } from '@auriga/shared';
import CredentialsView from '../src/views/CredentialsView.vue';
import { credentialsApi } from '../src/admin/credentialsApi';
import { adminApi } from '../src/admin/api';
const row = {
  id: 'key-1',
  type: 'signing' as const,
  status: 'active' as const,
  expiringSoon: true,
};
function setup(permissions = ['iam.credentials.read']) {
  vi.spyOn(adminApi, 'membership').mockResolvedValue({ permissions } as Awaited<
    ReturnType<typeof adminApi.membership>
  >);
  vi.spyOn(credentialsApi, 'list').mockResolvedValue({
    items: [row],
    serviceMetadataAvailable: false,
    sourceGaps: [{ source: 'identity-header', reason: 'not_configured' }],
  });
  return mount(CredentialsView, {
    global: {
      plugins: [createAurigaI18n('zh-CN'), ElementPlus],
      stubs: {
        RouterLink: { template: '<a><slot /></a>' },
      },
    },
  });
}
afterEach(() => vi.restoreAllMocks());
it.each(
  [[], ['iam.keys.write'], ['iam.network.manage']].map((permissions) => ({
    permissions,
  })),
)(
  'denies missing read permission before loading metadata ($permissions)',
  async ({ permissions }) => {
    const w = setup(permissions);
    await flushPromises();
    expect(credentialsApi.list).not.toHaveBeenCalled();
    expect(w.text()).toContain('\u6743\u9650');
    w.unmount();
  },
);
it('shows missing metadata sources and forwards filters', async () => {
  const w = setup();
  await flushPromises();
  expect(w.text()).toContain('key-1');
  expect(w.text()).toContain('缺少期限信息');
  expect(w.text()).toContain('\u672a\u914d\u7f6e');
  await w.get('[name="credentialType"]').setValue('signing');
  await flushPromises();
  expect(credentialsApi.list).toHaveBeenLastCalledWith('signing', '', false);
  await w.get('[name="expiringSoon"]').setValue(true);
  await flushPromises();
  expect(credentialsApi.list).toHaveBeenLastCalledWith('signing', '', true);
  await w.get('[data-testid="refresh"]').trigger('click');
  await flushPromises();
  expect(credentialsApi.list).toHaveBeenLastCalledWith('signing', '', true);
  w.unmount();
});
it('renders service and keyset metadata without retired instance controls', async () => {
  const w = setup();
  vi.mocked(credentialsApi.list).mockResolvedValue({
    items: [
      {
        id: 'service:edge',
        type: 'service',
        source: 'iam-service-issuance',
        versionLabel: 'issued-1',
        status: 'active',
        issuedAt: '2026-01-01T00:00:00Z',
        expiresAt: '2026-01-02T00:00:00Z',
        expiringSoon: true,
      },
      {
        id: 'network-keyset',
        type: 'keyset',
        source: 'network-keyset',
        versionLabel: '42',
        status: 'active',
        expiringSoon: false,
      },
    ],
    serviceMetadataAvailable: true,
    sourceGaps: [],
  });
  await flushPromises();
  expect(w.text()).toContain('\u5e73\u53f0\u51ed\u636e');
  expect(w.find('[data-testid="revoke"]').exists()).toBe(false);
  expect(
    w
      .findAll('select[name="credentialType"] option')
      .map((o) => o.attributes('value')),
  ).toEqual(['', 'signing', 'service', 'keyset']);
  expect(w.find('option[value="instance_deleted"]').exists()).toBe(false);
  expect(w.text()).toContain('issued-1');
  expect(w.text()).toContain('42');
  expect(w.find('[data-testid="source-gaps"]').exists()).toBe(false);
  expect(w.text()).not.toContain('credentialSources.');
  w.unmount();
});

it('labels normal signing key retirement as retention instead of expiry risk', async () => {
  const w = setup();
  vi.mocked(credentialsApi.list).mockResolvedValue({
    items: [{ ...row, status: 'retiring', expiresAt: '2099-12-01T00:00:00Z' }],
    serviceMetadataAvailable: false,
    sourceGaps: [],
  });
  await flushPromises();
  expect(w.text()).toContain('退役保留中');
  expect(w.text()).toContain('不触发到期告警');
  w.unmount();
});

it('updates results when the status changes and clears all three filters in a single request', async () => {
  const w = setup();
  try {
    await flushPromises();
    expect(w.text()).toContain('凭据是否可用仍需单独确认');
    expect(w.find('[data-testid="credential-clear"]').exists()).toBe(false);
    await w.get('[name="credentialType"]').setValue('signing');
    await flushPromises();
    await w.get('[name="expiringSoon"]').setValue(true);
    await flushPromises();
    vi.mocked(credentialsApi.list).mockResolvedValueOnce({
      items: [],
      serviceMetadataAvailable: false,
      sourceGaps: [],
    });
    await w.get('[name="credentialStatus"]').setValue('revoked');
    await flushPromises();
    expect(credentialsApi.list).toHaveBeenLastCalledWith(
      'signing',
      'revoked',
      true,
    );
    expect(w.text()).not.toContain('key-1');
    expect(w.text()).toContain('没有匹配的凭据');
    const calls = vi.mocked(credentialsApi.list).mock.calls.length;
    await w.get('[data-testid="credential-clear"]').trigger('click');
    await flushPromises();
    expect(credentialsApi.list).toHaveBeenCalledTimes(calls + 1);
    expect(credentialsApi.list).toHaveBeenLastCalledWith('', '', false);
    expect(w.text()).toContain('key-1');
    expect(w.find('[data-testid="credential-clear"]').exists()).toBe(false);
  } finally {
    w.unmount();
  }
});
it('shows the model keys link only with current access to both pages', async () => {
  const w = setup(['iam.credentials.read', 'ai.providers.read']);
  try {
    await flushPromises();
    expect(w.text()).toContain('查看模型 API 密钥');
    vi.mocked(adminApi.membership).mockResolvedValueOnce({
      permissions: ['iam.credentials.read'],
    } as never);
    await w.get('[data-testid="refresh"]').trigger('click');
    await flushPromises();
    expect(w.find('a').exists()).toBe(false);
    expect(w.text()).toContain('key-1');
    vi.mocked(adminApi.membership).mockResolvedValueOnce({
      permissions: ['ai.providers.read'],
    } as never);
    await w.get('[name="credentialStatus"]').setValue('revoked');
    await flushPromises();
    expect(w.text()).toContain('权限');
    expect(w.text()).not.toContain('key-1');
    expect(w.find('a').exists()).toBe(false);
    expect(credentialsApi.list).toHaveBeenCalledTimes(2);
  } finally {
    w.unmount();
  }
});
