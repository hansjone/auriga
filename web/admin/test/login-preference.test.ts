import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import { createAurigaI18n } from '@auriga/shared';
import LoginView from '../src/views/LoginView.vue';
const api = vi.hoisted(() => ({
  listLoginProviders: vi.fn(),
  createLoginTransaction: vi.fn(),
  getLoginTransaction: vi.fn(),
}));
vi.mock('../src/api', () => ({ iamApi: api }));
afterEach(() => {
  document
    .querySelectorAll('meta[name="auriga-login-preference"]')
    .forEach((node) => node.remove());
  vi.clearAllMocks();
});
it.each([false, true])('管理登录团队优先=%s，仍保留其他方式', async (team) => {
  if (team)
    document.head.insertAdjacentHTML(
      'beforeend',
      '<meta name="auriga-login-preference" content="team">',
    );
  const items = ['uac', 'team-account'].map((connectorType) => ({
    id: connectorType,
    connectorType,
    order: 0,
    displayName: { en: connectorType, 'zh-CN': connectorType },
    primaryStep: 'form',
  }));
  api.listLoginProviders.mockResolvedValue({ items });
  api.createLoginTransaction.mockResolvedValue({
    id: 'fixture',
    purpose: 'login',
    status: 'pending',
    provider: items[1],
    step: {
      type: 'form',
      formId: 'password',
      fields: [{ name: 'username', kind: 'text', label: { en: 'Account' } }],
    },
  });
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/login', component: LoginView }],
  });
  await router.push('/login');
  const view = mount(LoginView, {
    global: { plugins: [router, createAurigaI18n('zh-CN')] },
  });
  await flushPromises();
  expect(api.createLoginTransaction).toHaveBeenCalledTimes(team ? 1 : 0);
  if (team) {
    expect(view.find('input[name=username]').exists()).toBe(true);
    expect(view.find('.auriga-login-back').exists()).toBe(false);
    expect(view.find('.auriga-login-topbar .back').exists()).toBe(false);
    expect(
      view
        .findAll('[data-provider-id]')
        .map((node) => node.attributes('data-provider-id')),
    ).toEqual(['team-account', 'uac']);
  } else expect(view.find('[data-provider-id=uac]').exists()).toBe(true);
  view.unmount();
});

it.each(['login', 'stepup', 'mismatch', 'invalid', 'redirect'])(
  '管理回调只续接匹配的登录事务 %s',
  async (kind) => {
    const id = '12345678-1234-4321-abcd-0123456789ab';
    const p = {
      id: 'external',
      connectorType: 'oidc',
      displayName: { en: 'Company', 'zh-CN': '企业' },
      primaryStep: 'redirect',
      order: 0,
    };
    api.listLoginProviders.mockResolvedValue({ items: [p] });
    api.getLoginTransaction.mockResolvedValue({
      id: kind === 'mismatch' ? 'other' : id,
      purpose: kind === 'stepup' ? 'stepup' : 'login',
      provider: p,
      status: 'pending',
      step:
        kind === 'redirect'
          ? { type: 'redirect' }
          : {
              type: 'form',
              formId: 'totp',
              fields: [{ name: 'code', kind: 'otp', label: { en: 'Code' } }],
            },
    });
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/login', component: LoginView }],
    });
    await router.push({
      path: '/login',
      query: { tx: kind === 'invalid' ? 'bad' : id },
    });
    const view = mount(LoginView, {
      global: { plugins: [router, createAurigaI18n('zh-CN')] },
    });
    await flushPromises();
    expect(api.getLoginTransaction).toHaveBeenCalledTimes(
      kind === 'invalid' ? 0 : 1,
    );
    expect(api.createLoginTransaction).not.toHaveBeenCalled();
    expect(view.find('input[name=code]').exists()).toBe(kind === 'login');
    expect(view.find('[role=alert]').exists()).toBe(kind !== 'login');
    view.unmount();
  },
);
