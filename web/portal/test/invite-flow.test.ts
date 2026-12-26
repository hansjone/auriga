import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter, RouterView } from 'vue-router';
import { createAurigaI18n, type LoginTransaction } from '@auriga/shared';
import InviteView from '../src/views/InviteView.vue';
import LoginView from '../src/views/LoginView.vue';
import { bindApiRouter } from '../src/api';

const provider = {
  id: 'team',
  connectorType: 'team-account',
  displayName: { 'zh-CN': '团队账号', en: 'Team account' },
};
const register: LoginTransaction['step'] = {
  type: 'form',
  formId: 'register',
  fields: [
    { name: 'username', kind: 'text', required: true },
    { name: 'displayName', kind: 'text', required: false },
    { name: 'password', kind: 'password', required: true },
  ],
};
const firstTotp: LoginTransaction['step'] = {
  type: 'form',
  formId: 'first_totp',
  fields: [
    {
      name: 'enrollment',
      kind: 'info',
      required: false,
      label: {
        en: 'Add this secret to your authenticator: TEST-ENROLLMENT',
        'zh-CN': '请将此密钥添加到验证器：TEST-ENROLLMENT',
      },
    },
    { name: 'otp', kind: 'otp', required: true },
  ],
};
function transaction(step: LoginTransaction['step']): LoginTransaction {
  return {
    id: 'invite-tx',
    status: step.type === 'complete' ? 'completed' : 'pending',
    purpose: 'login',
    provider,
    step,
    expiresAt: '2099-01-01T00:00:00Z',
  };
}
function json(body: unknown) {
  return new Response(JSON.stringify(body), {
    headers: { 'Content-Type': 'application/json' },
  });
}
let wrapper: VueWrapper | undefined;
afterEach(() => {
  wrapper?.unmount();
  wrapper = undefined;
  vi.unstubAllGlobals();
});
async function openInvite(
  code = 'invite-code',
  locale: 'zh-CN' | 'en' = 'zh-CN',
) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/invite/:code', component: InviteView },
      { path: '/login', component: LoginView },
      { path: '/', component: { template: '<div>Home</div>' } },
    ],
  });
  bindApiRouter(router);
  await router.push(`/invite/${encodeURIComponent(code)}`);
  wrapper = mount(RouterView, {
    global: { plugins: [router, createAurigaI18n(locale)] },
  });
  await flushPromises();
  return router;
}

describe('portal invitation flow', () => {
  it.each([
    ['zh-CN', { tenantName: 'Example' }, '你已受邀加入 Example'],
    [
      'en',
      { tenantName: ' Example ', inviterName: '   ' },
      'You have been invited to join Example',
    ],
    ['zh-CN', { tenantName: ' ', inviterName: 'Admin' }, '你已收到团队邀请'],
    ['en', {}, 'You have been invited to join a team'],
  ] as const)(
    'renders a valid %s preview with optional names %o',
    async (locale, names, message) => {
      vi.stubGlobal('fetch', () =>
        Promise.resolve(json({ valid: true, ...names })),
      );
      await openInvite(undefined, locale);
      expect(wrapper!.get('.invite-card .muted').text()).toBe(message);
      expect(wrapper!.find('button').exists()).toBe(true);
    },
  );

  it('drops the previous preview and ignores a late response for a different invitation', async () => {
    let finish!: (response: Response) => void;
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(json({ valid: true, tenantName: 'First' }))
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValueOnce(json({ valid: false, reason: 'revoked' }));
    vi.stubGlobal('fetch', fetch);
    const router = await openInvite();
    expect(wrapper!.text()).toContain('First');
    await router.push('/invite/second');
    await flushPromises();
    expect(wrapper!.text()).not.toContain('First');
    expect(wrapper!.find('button').exists()).toBe(false);
    await router.push('/invite/third');
    await flushPromises();
    expect(wrapper!.text()).toContain('邀请无效或已失效');
    finish(json({ valid: true, tenantName: 'Second' }));
    await flushPromises();
    expect(wrapper!.text()).toContain('邀请无效或已失效');
    expect(wrapper!.text()).not.toContain('Second');
    expect(wrapper!.find('button').exists()).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('carries the invitation through preview, registration and first TOTP to the portal', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        json({ valid: true, tenantName: 'Example', inviterName: 'Admin' }),
      )
      .mockResolvedValueOnce(json({ items: [provider] }))
      .mockResolvedValueOnce(json(transaction(register)))
      .mockResolvedValueOnce(json(transaction(firstTotp)))
      .mockResolvedValueOnce(
        json(transaction({ type: 'complete', redirectTo: '/' })),
      );
    vi.stubGlobal('fetch', (input: string, init: RequestInit) =>
      input.startsWith('/api/resource/v1/desktop/latest?')
        ? Promise.resolve(new Response('{}', { status: 404 }))
        : fetch(input, init),
    );
    const router = await openInvite('invite+code');
    expect(fetch.mock.calls[0]?.[0]).toBe(
      '/api/org/v1/invitations/preview/invite%2Bcode',
    );
    expect(wrapper!.text()).toContain('Admin 邀请你加入 Example');
    await wrapper!.get('button').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.query).toEqual({
      invitation: 'invite+code',
      returnTo: '/',
    });
    expect(wrapper!.find('[data-testid=login-methods]').exists()).toBe(false);
    expect(wrapper!.find('input[name="username"]').exists()).toBe(true);
    expect(JSON.parse(fetch.mock.calls[2]?.[1].body)).toEqual({
      providerId: 'team',
      purpose: 'login',
      returnTo: '/',
      invitationCode: 'invite+code',
    });
    await wrapper!.get('input[name="username"]').setValue('alice');
    await wrapper!.get('input[name="displayName"]').setValue('Alice');
    await wrapper!.get('input[name="password"]').setValue('test-password');
    await wrapper!.get('form').trigger('submit');
    await flushPromises();
    expect(fetch.mock.calls[3]?.[0]).toBe(
      '/api/iam/v1/login/transactions/invite-tx/advance',
    );
    expect(JSON.parse(fetch.mock.calls[3]?.[1].body)).toEqual({
      type: 'form',
      formId: 'register',
      values: {
        username: 'alice',
        displayName: 'Alice',
        password: 'test-password',
      },
    });
    expect(wrapper!.text()).toContain('TEST-ENROLLMENT');
    expect(router.currentRoute.value.path).toBe('/login');
    await wrapper!.get('input[name="otp"]').setValue('123456');
    await wrapper!.get('form').trigger('submit');
    await flushPromises();
    expect(JSON.parse(fetch.mock.calls[4]?.[1].body)).toEqual({
      type: 'form',
      formId: 'first_totp',
      values: { otp: '123456' },
    });
    expect(router.currentRoute.value.path).toBe('/');
    expect(fetch).toHaveBeenCalledTimes(5);
  });

  it.each(['expired', 'used', 'revoked', 'not_found'])(
    'does not start registration for a %s invitation',
    async (reason) => {
      const fetch = vi.fn().mockResolvedValue(json({ valid: false, reason }));
      vi.stubGlobal('fetch', (input: string, init: RequestInit) =>
        input.startsWith('/api/resource/v1/desktop/latest?')
          ? Promise.resolve(new Response('{}', { status: 404 }))
          : fetch(input, init),
      );
      const router = await openInvite();
      expect(wrapper!.text()).toContain('邀请无效或已失效');
      expect(wrapper!.find('button').exists()).toBe(false);
      expect(router.currentRoute.value.path).toBe('/invite/invite-code');
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );
});
