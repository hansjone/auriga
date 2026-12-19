import { setImmediate } from 'node:timers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountInstanceLogin } from '../src/native-login/page';
import type { LoginTransaction } from '../../shared/src/api/iam';
import type { ClientStep } from '../../shared/src/generated/steps';

const txId = '01900000-0000-7000-8000-000000000001';
const providerId = '01900000-0000-7000-8000-000000000002';
const provider = {
  id: providerId,
  connectorType: 'team',
  order: 1,
  primaryStep: 'form',
  displayName: { en: 'Team account', 'zh-CN': '团队账号' },
};
const password: ClientStep = {
  type: 'form',
  formId: 'password',
  fields: [
    {
      name: 'username',
      kind: 'text',
      required: true,
      label: { en: 'Username' },
    },
    {
      name: 'password',
      kind: 'password',
      required: true,
      label: { en: 'Password' },
    },
  ],
};
const otp: ClientStep = {
  type: 'form',
  formId: 'totp',
  fields: [
    { name: 'code', kind: 'otp', required: true, label: { en: 'TOTP' } },
  ],
};
const complete: ClientStep = {
  type: 'complete',
  redirectTo: 'https://untrusted.example.com/',
};
function transaction(
  step: ClientStep,
  status: LoginTransaction['status'] = 'pending',
) {
  return {
    id: txId,
    purpose: 'login',
    status,
    provider: {
      id: providerId,
      connectorType: 'team',
      displayName: provider.displayName,
    },
    step,
    expiresAt: '2099-01-01T00:00:00Z',
  };
}
const me = {
  account: { id: 'owner', status: 'active' },
  session: { audience: 'portal', current: true },
};
function json(
  value: unknown,
  status = 200,
  headers: Record<string, string> = {},
) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}
const expired = () =>
  json({ title: 'Expired', code: 'common.unauthenticated', status: 401 }, 401);
const fetcher = vi.fn<typeof fetch>();
const navigate = vi.fn();
let root: HTMLElement;
let page: ReturnType<typeof mountInstanceLogin> | undefined;
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
function render() {
  page = mountInstanceLogin(root, { fetch: fetcher, navigate });
  return page;
}
function button(text: string, selector = 'button') {
  const result = [...root.querySelectorAll<HTMLButtonElement>(selector)].find(
    (item) => item.textContent === text,
  );
  expect(result, `button ${text}`).toBeDefined();
  return result!;
}
function field(name: string, value: string) {
  root.querySelector<HTMLInputElement>(`input[name="${name}"]`)!.value = value;
}
function submit() {
  root
    .querySelector('form')!
    .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function anonymous() {
  fetcher
    .mockResolvedValueOnce(expired())
    .mockResolvedValueOnce(json({ items: [provider] }));
  render();
  await flush();
}
async function showPassword() {
  await anonymous();
  fetcher.mockResolvedValueOnce(json(transaction(password)));
  button('团队账号').click();
  await flush();
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  fetcher.mockReset();
  globalThis.history.replaceState(null, '', '/instance-login.html');
  document.documentElement.lang = 'zh-CN';
  document.cookie = 'auriga_csrf=test-csrf; path=/';
  root = document.createElement('main');
  document.body.append(root);
});
afterEach(() => {
  document
    .querySelectorAll('meta[name="auriga-login-preference"]')
    .forEach((node) => node.remove());
  page?.dispose();
  page = undefined;
  root.remove();
  vi.useRealTimers();
});

describe('native cloud sign-in', () => {
  it('uses the deployed team preference before UAC while retaining the company choice', async () => {
    document.head.insertAdjacentHTML(
      'beforeend',
      '<meta name="auriga-login-preference" content="team">',
    );
    const uac = {
      ...provider,
      id: txId,
      connectorType: 'uac',
      displayName: { en: 'Company', 'zh-CN': '公司' },
    };
    fetcher.mockImplementation(async (input, init) => {
      const path = String(input);
      if (path.endsWith('/me')) return expired();
      if (path.endsWith('/providers'))
        return json({
          items: [uac, { ...provider, connectorType: 'team-account' }],
        });
      if (path.endsWith('/transactions') && init?.method === 'POST')
        return json(transaction(password));
      if (init?.method === 'DELETE') return new Response(null, { status: 204 });
      throw new Error('Unexpected request');
    });
    render();
    await flush();
    expect(root.querySelector('input[name=username]')).not.toBeNull();
    expect(
      fetcher.mock.calls.some(
        ([path]) =>
          String(path).endsWith('/sso') || String(path).endsWith('/challenges'),
      ),
    ).toBe(false);
    button('更换登录方式').click();
    await flush();
    expect(button('公司').hidden).toBe(false);
  });
  it('defaults to scanning when browser sign-in evidence is unavailable and offers a team account', async () => {
    const uac = {
      ...provider,
      id: txId,
      connectorType: 'uac',
      primaryStep: 'qr',
    };
    const challenge = {
      id: txId,
      transactionId: txId,
      qrContent: 'synthetic-test-qr',
      expiresAt: '2099-01-01T00:00:00Z',
      pollIntervalSeconds: 2,
    };
    fetcher.mockImplementation(async (input) => {
      const path = String(input);
      if (path.endsWith('/me')) return expired();
      if (path.endsWith('/providers')) return json({ items: [provider, uac] });
      if (path.endsWith('/challenges')) return json(challenge);
      if (path.endsWith('/' + txId))
        return json({ ...challenge, state: 'waiting' });
      throw new Error('Unexpected request');
    });
    render();
    await flush();
    expect(
      root.querySelector('[data-uac-state]')?.getAttribute('data-uac-state'),
    ).toBe('waiting');
    expect(
      fetcher.mock.calls.some(([path]) => String(path).endsWith('/sso')),
    ).toBe(false);
    button('更换登录方式').click();
    await flush();
    expect(button('团队账号').hidden).toBe(false);
  });
  it('starts QR sign-in for an enabled UAC provider without a navigation proof', async () => {
    const id = '01900000-0000-7000-8000-000000000009';
    fetcher.mockImplementation(async (input, init) => {
      const path = String(input);
      if (path === '/api/iam/v1/me') return expired();
      if (path.endsWith('/providers'))
        return json({
          items: [
            provider,
            { ...provider, id, connectorType: 'uac', primaryStep: 'qr' },
          ],
        });
      if (path.endsWith('/challenges')) {
        expect(JSON.parse(String(init?.body)).providerId).toBe(id);
        return json({
          id,
          transactionId: txId,
          qrContent: 'synthetic-qr-content',
          expiresAt: '2099-01-01T00:00:00Z',
          pollIntervalSeconds: 2,
        });
      }
      if (path.endsWith('/challenges/' + id) && init?.method !== 'DELETE')
        return json({ id, state: 'waiting' });
      return new Response(null, { status: 204 });
    });
    render();
    await flush();
    expect(
      root.querySelector('[data-uac-state]')?.getAttribute('data-uac-state'),
    ).toBe('waiting');
    expect(root.querySelector('[data-uac-state] svg')).toBeTruthy();
    expect(fetcher.mock.calls.map(([path]) => path)).toEqual([
      '/api/iam/v1/me',
      '/api/iam/v1/login/providers',
      '/api/iam/v1/login/uac/challenges',
      '/api/iam/v1/login/uac/challenges/' + id,
    ]);
  });

  it.each([
    ['automatically after a wrong code', 'iam.invalid_credentials', false],
    ['from the retry button', 'common.not_found', false],
    ['after restoring the transaction by URL', 'iam.invalid_credentials', true],
  ])(
    'restarts UAC first MFA %s through a fresh QR challenge',
    async (_, code, restored) => {
      const id = '01900000-0000-7000-8000-000000000009';
      const first = '01900000-0000-7000-8000-000000000010';
      const second = '01900000-0000-7000-8000-000000000011';
      const replacementTx = '01900000-0000-7000-8000-000000000012';
      const uac = { ...provider, id, connectorType: 'uac', primaryStep: 'qr' };
      const challenges = '/api/iam/v1/login/uac/challenges';
      const transactions = '/api/iam/v1/login/transactions';
      const firstTotp: ClientStep = {
        type: 'form',
        formId: 'first_totp',
        fields: [{ name: 'otp', kind: 'otp', required: true }],
      };
      let created = 0;
      fetcher.mockImplementation(async (input, init) => {
        const path = String(input);
        if (path === '/api/iam/v1/me') return expired();
        if (path === '/api/iam/v1/login/providers')
          return json({ items: [uac] });
        if (path === challenges && init?.method === 'POST') {
          expect(JSON.parse(String(init.body))).toMatchObject({
            providerId: id,
            purpose: 'login',
          });
          created++;
          const initial = !restored && created === 1;
          return json({
            id: initial ? first : second,
            transactionId: initial ? txId : replacementTx,
            qrContent: 'synthetic-qr-' + created,
            expiresAt: '2099-01-01T00:00:00Z',
            pollIntervalSeconds: 2,
          });
        }
        if (path === challenges + '/' + first)
          return json({ id: first, state: 'verified' });
        if (path === challenges + '/' + first + '/complete')
          return json({
            state: 'additional_step_required',
            transactionId: txId,
          });
        if (path === transactions + '/' + txId)
          return json({ ...transaction(firstTotp), provider: uac });
        if (path === transactions + '/' + txId + '/advance') {
          expect(JSON.parse(String(init?.body))).toEqual({
            type: 'form',
            formId: 'first_totp',
            values: { otp: '000000' },
          });
          return json({
            ...transaction({ type: 'fail', code, retryable: true }, 'failed'),
            provider: uac,
          });
        }
        if (path === challenges + '/' + second)
          return init?.method === 'DELETE'
            ? new Response(null, { status: 204 })
            : json({ id: second, state: 'waiting' });
        throw new Error('Unexpected login request: ' + path);
      });
      if (restored)
        globalThis.history.replaceState(
          null,
          '',
          '/instance-login.html?tx=' + txId,
        );
      render();
      await flush();
      field('otp', '000000');
      submit();
      await flush();
      if (code !== 'iam.invalid_credentials') {
        expect(created).toBe(1);
        button('重新开始', '.card button').click();
        await flush();
      }
      expect(created).toBe(restored ? 1 : 2);
      expect(root.querySelector('input[name="otp"]')).toBeNull();
      expect(
        root.querySelector('[data-uac-state]')?.getAttribute('data-uac-state'),
      ).toBe('waiting');
      expect(root.querySelector('[data-uac-state] svg')).toBeTruthy();
      expect(fetcher.mock.calls.some(([path]) => path === transactions)).toBe(
        false,
      );
      expect(navigate).not.toHaveBeenCalled();
    },
  );

  it('offers the configured team sign-in when IAM does not offer UAC', async () => {
    await anonymous();
    expect(button('团队账号')).toBeDefined();
    expect(root.querySelector('[data-uac-state]')).toBeNull();
    expect(fetcher.mock.calls.map(([path]) => path)).toEqual([
      '/api/iam/v1/me',
      '/api/iam/v1/login/providers',
    ]);
  });

  it('uses real IAM form/TOTP shapes, verifies the session and returns to the agent list', async () => {
    await showPassword();
    expect(JSON.parse(String(fetcher.mock.calls[2]![1]?.body))).toEqual({
      providerId,
      purpose: 'login',
      returnTo: '/instance-login.html',
    });
    fetcher.mockResolvedValueOnce(json(transaction(otp)));
    field('username', 'alice');
    field('password', 'test-password');
    submit();
    submit();
    await flush();
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(JSON.parse(String(fetcher.mock.calls[3]![1]?.body))).toEqual({
      type: 'form',
      formId: 'password',
      values: { username: 'alice', password: 'test-password' },
    });
    expect(root.querySelector('input[type="password"]')).toBeNull();
    fetcher
      .mockResolvedValueOnce(json(transaction(complete, 'completed')))
      .mockResolvedValueOnce(json(me));
    field('code', '123456');
    submit();
    await flush();
    expect(fetcher.mock.calls.slice(4).map(([path]) => path)).toEqual([
      `/api/iam/v1/login/transactions/${txId}/advance`,
      '/api/iam/v1/me',
    ]);
    expect(navigate).toHaveBeenCalledExactlyOnceWith('/');
    for (const [, init] of fetcher.mock.calls) {
      expect(init?.credentials).toBe('same-origin');
      expect(init?.redirect).toBe('error');
      expect(new Headers(init?.headers).has('Authorization')).toBe(false);
    }
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([false, true])(
    'confirms identity once without starting an instance, old markers = %s',
    async (markers) => {
      if (markers)
        document.head.insertAdjacentHTML(
          'beforeend',
          '<meta name="auriga-shared-placement-enabled" content="true"><meta name="auriga-cloud-agents" content="0">',
        );
      try {
        fetcher.mockResolvedValueOnce(json(me));
        render();
        await flush();
        expect(fetcher.mock.calls.map(([path]) => path)).toEqual([
          '/api/iam/v1/me',
        ]);
        expect(navigate).toHaveBeenCalledExactlyOnceWith('/');
        await vi.advanceTimersByTimeAsync(120_000);
        expect(fetcher).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        document
          .querySelectorAll(
            'meta[name="auriga-shared-placement-enabled"],meta[name="auriga-cloud-agents"]',
          )
          .forEach((n) => n.remove());
      }
    },
  );

  it.each(['admin', 'device'])(
    'refuses a %s session at the portal boundary',
    async (audience) => {
      fetcher.mockResolvedValueOnce(
        json({ ...me, session: { audience, current: true } }),
      );
      render();
      await flush();
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(navigate).not.toHaveBeenCalled();
      expect(root.textContent).toContain('暂时无法完成');
    },
  );

  it.each([{}, { items: [{}] }, '<html>sign in elsewhere</html>'])(
    'keeps malformed provider responses controlled: %#',
    async (value) => {
      fetcher
        .mockResolvedValueOnce(expired())
        .mockResolvedValueOnce(
          typeof value === 'string'
            ? new Response(value, { headers: { 'Content-Type': 'text/html' } })
            : json(value),
        );
      render();
      await flush();
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(root.textContent).toContain('暂时无法完成');
      expect(root.textContent).not.toContain('sign in elsewhere');
      expect(navigate).not.toHaveBeenCalled();
    },
  );

  it.each(['redirect', 'qr', 'webauthn', 'device', 'done'])(
    'keeps unsupported %s steps closed and offers the existing portal',
    async (type) => {
      await anonymous();
      fetcher.mockResolvedValueOnce(
        json(
          transaction({
            type,
            url: 'https://untrusted.example.com/',
          } as ClientStep),
        ),
      );
      button('团队账号').click();
      await flush();
      expect(root.textContent).toContain('请前往门户登录页完成此验证步骤');
      expect(root.querySelector('form')).toBeNull();
      expect(
        root.querySelector<HTMLAnchorElement>('a')?.getAttribute('href'),
      ).toBe('/login');
      // The fallback is a real same-origin anchor, not the mocked DSH navigator
      // or a legacy router.replace target pretending to load a static HTML.
      const fallback = new URL(
        root.querySelector<HTMLAnchorElement>('a')!.href,
      );
      expect(fallback.origin).toBe(globalThis.location.origin);
      expect(fallback.search).toBe('');
      expect(fetcher).toHaveBeenCalledTimes(3);
      expect(navigate).not.toHaveBeenCalled();
    },
  );

  it('does not trust a complete step with pending status or a link transaction', async () => {
    globalThis.history.replaceState(
      null,
      '',
      `/instance-login.html?tx=${txId}`,
    );
    fetcher.mockResolvedValueOnce(
      json({ ...transaction(complete, 'completed'), purpose: 'link' }),
    );
    render();
    await flush();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(navigate).not.toHaveBeenCalled();
    page!.dispose();
    fetcher.mockResolvedValueOnce(json(transaction(complete)));
    render();
    await flush();
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(navigate).not.toHaveBeenCalled();
  });

  it.each(['expired', 'cancelled', 'completed'])(
    'restores %s callback transactions with explicit state handling',
    async (status) => {
      globalThis.history.replaceState(
        null,
        '',
        `/instance-login.html?tx=${txId}&returnTo=https://untrusted.example.com/`,
      );
      fetcher.mockResolvedValueOnce(
        json(
          transaction(
            status === 'completed' ? complete : password,
            status as LoginTransaction['status'],
          ),
        ),
      );
      if (status === 'completed') fetcher.mockResolvedValueOnce(json(me));
      render();
      await flush();
      expect(fetcher.mock.calls[0]![0]).toBe(
        `/api/iam/v1/login/transactions/${txId}`,
      );
      expect(navigate).toHaveBeenCalledTimes(status === 'completed' ? 1 : 0);
      if (status === 'completed') expect(navigate).toHaveBeenCalledWith('/');
    },
  );

  it('restores a pending form without probing a prior session or starting DSH', async () => {
    globalThis.history.replaceState(
      null,
      '',
      `/instance-login.html?tx=${txId}`,
    );
    fetcher.mockResolvedValueOnce(json(transaction(otp)));
    render();
    await flush();
    expect(root.querySelector('input[name="code"]')).not.toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('does not cancel a different-purpose transaction returned after pagehide', async () => {
    globalThis.history.replaceState(
      null,
      '',
      `/instance-login.html?tx=${txId}`,
    );
    const late = deferred<Response>();
    fetcher.mockReturnValueOnce(late.promise);
    render();
    globalThis.dispatchEvent(new Event('pagehide'));
    late.resolve(json({ ...transaction(password), purpose: 'link' }));
    await flush();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(navigate).not.toHaveBeenCalled();
  });

  it.each(['?tx=bad/../id', `?tx=${txId}&tx=${txId}`])(
    'refuses invalid callback input %s before HTTP',
    async (search) => {
      globalThis.history.replaceState(
        null,
        '',
        `/instance-login.html${search}`,
      );
      render();
      await flush();
      expect(fetcher).not.toHaveBeenCalled();
      expect(root.textContent).toContain('已失效');
    },
  );

  it('does not treat completed credentials as a verified session when me returns 401', async () => {
    globalThis.history.replaceState(
      null,
      '',
      `/instance-login.html?tx=${txId}`,
    );
    fetcher
      .mockResolvedValueOnce(json(transaction(complete, 'completed')))
      .mockResolvedValueOnce(expired());
    render();
    await flush();
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(root.textContent).toContain('已失效');
    expect(navigate).not.toHaveBeenCalled();
  });

  it.each([403, 429, 503])(
    'retries only session verification after HTTP %i and hides sensitive fields',
    async (status) => {
      fetcher.mockResolvedValueOnce(
        json(
          {
            title: '<private detail>',
            detail: 'secret',
            status,
            code: 'common.unavailable',
          },
          status,
          { 'Retry-After': '3' },
        ),
      );
      render();
      await flush();
      expect(root.textContent).not.toContain('secret');
      expect(root.textContent).not.toContain('<private detail>');
      const retry = button('重试', '.actions button');
      if (status === 429) {
        retry.click();
        await flush();
        expect(fetcher).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(3000);
      }
      fetcher.mockResolvedValueOnce(json(me));
      retry.click();
      retry.click();
      await flush();
      expect(
        fetcher.mock.calls.filter(([path]) =>
          String(path).includes('/login/transactions'),
        ),
      ).toHaveLength(0);
      expect(navigate).toHaveBeenCalledOnce();
    },
  );

  it.each([
    { ...me, account: { ...me.account, status: 'disabled' } },
    { ...me, account: { ...me.account, id: '' } },
    { ...me, session: { ...me.session, current: false } },
    { ...me, session: null },
  ])('rejects an inactive or incomplete session %#', async (invalid) => {
    fetcher.mockResolvedValueOnce(json(invalid));
    render();
    await flush();
    expect(navigate).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('discards a late session response after cancellation', async () => {
    const late = deferred<Response>();
    fetcher.mockReturnValueOnce(late.promise);
    render();
    await flush();
    button('取消', '.actions button').click();
    const count = fetcher.mock.calls.length;
    late.resolve(json(me));
    await flush();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(fetcher).toHaveBeenCalledTimes(count);
    expect(navigate).not.toHaveBeenCalled();
    expect(root.textContent).toContain('已取消');
  });

  it('times out a pending me, ignores its late success and permits explicit retry', async () => {
    const late = deferred<Response>();
    fetcher.mockReturnValueOnce(late.promise);
    render();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(root.textContent).toContain('等待超时');
    late.resolve(json(me));
    await flush();
    expect(fetcher).toHaveBeenCalledTimes(1);
    fetcher.mockResolvedValueOnce(json(me));
    button('重试', '.actions button').click();
    await flush();
    expect(navigate).toHaveBeenCalledOnce();
  });

  it('cancels the server transaction after a late create before enabling replacement sign-in', async () => {
    await anonymous();
    const late = deferred<Response>();
    fetcher
      .mockReturnValueOnce(late.promise)
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    button('团队账号').click();
    await flush();
    button('取消', '.actions button').click();
    expect(button('团队账号').disabled).toBe(true);
    late.resolve(json(transaction(password)));
    await flush();
    expect(fetcher.mock.calls[3]![0]).toBe(
      `/api/iam/v1/login/transactions/${txId}`,
    );
    expect(fetcher.mock.calls[3]![1]?.method).toBe('DELETE');
    expect(button('团队账号').disabled).toBe(false);
    expect(root.querySelector('form')).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('cancels from the renderer during advance and discards late completed credentials', async () => {
    await showPassword();
    const late = deferred<Response>();
    fetcher.mockReturnValueOnce(late.promise);
    field('username', 'alice');
    field('password', 'test-password');
    submit();
    button('取消', '.card button').click();
    late.resolve(json(transaction(complete, 'completed')));
    await flush();
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(navigate).not.toHaveBeenCalled();
    expect(root.textContent).toContain('已取消');
  });

  it('cancels a current pending transaction before allowing a replacement provider', async () => {
    await showPassword();
    const deletion = deferred<Response>();
    fetcher.mockReturnValueOnce(deletion.promise);
    button('更换登录方式', '.actions button').click();
    expect(root.querySelector('form')).toBeNull();
    expect(button('团队账号').disabled).toBe(true);
    expect(fetcher.mock.calls[3]![1]?.method).toBe('DELETE');
    deletion.resolve(new Response(null, { status: 204 }));
    await flush();
    fetcher.mockResolvedValueOnce(json(transaction(password)));
    button('团队账号').click();
    await flush();
    expect(root.querySelector('input[name="password"]')).not.toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(5);
  });

  it('restarts a retryable failed transaction through a new real IAM transaction', async () => {
    await anonymous();
    fetcher.mockResolvedValueOnce(
      json(
        transaction(
          { type: 'fail', code: 'iam.invalid_credentials', retryable: true },
          'failed',
        ),
      ),
    );
    button('团队账号').click();
    await flush();
    fetcher.mockResolvedValueOnce(json(transaction(password)));
    button('重新开始', '.card button').click();
    await flush();
    expect(fetcher.mock.calls[3]![0]).toBe('/api/iam/v1/login/transactions');
    expect(fetcher.mock.calls[3]![1]?.method).toBe('POST');
    expect(root.querySelector('input[name="password"]')).not.toBeNull();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('does not create a transaction if cancelled before the prior cleanup continuation', async () => {
    await anonymous();
    button('团队账号').click();
    button('取消', '.actions button').click();
    await flush();
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(button('团队账号').disabled).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('keeps a single lifecycle across language changes, repeated clicks and pagehide', async () => {
    const late = deferred<Response>();
    fetcher.mockReturnValueOnce(late.promise);
    render();
    await flush();
    page!.setLocale('en');
    page!.setLocale('zh-CN');
    page!.setLocale('en');
    expect(root.textContent).toContain('Checking your sign-in session');
    globalThis.dispatchEvent(new Event('pagehide'));
    late.resolve(json(me));
    await flush();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(navigate).not.toHaveBeenCalled();
    expect(root.children).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});
