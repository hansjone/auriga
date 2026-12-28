import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApiClient } from './api/client';
import {
  listCloudAgents,
  openCloudAgent,
  type CloudAgent,
} from './cloud-agents';

const portal = 'https://portal.example.com:8443';
const id = '01234567-89ab-7def-89ab-0123456789ab';
const mounted = portal + '/i/' + id + '/';
const domain = 'https://' + id + '.i.example.com:8443/';
const path = '_auriga/cloud-ticket';
const agent: CloudAgent = {
  instanceId: '01234567-89ab-4def-abcd-0123456789ab',
  name: 'Research',
  mode: 'personal',
  status: 'ready',
  accessVersion: 'a'.repeat(64),
};
const ticket = globalThis.crypto.randomUUID() + globalThis.crypto.randomUUID();
function issued(root = mounted) {
  return {
    exchangeUrl: root + path,
    ticket,
    expiresAt: Math.floor(Date.now() / 1000) + 60,
  };
}
function meta(name: string, content: string) {
  const element = document.createElement('meta');
  element.name = 'auriga-' + name;
  element.content = content;
  document.head.append(element);
  return element;
}
function setup() {
  const marker = meta('cloud-agents', '1');
  const origin = meta('cloud-portal-origin', portal);
  const controller = new globalThis.AbortController();
  const tab = {
    opener: {},
    closed: false,
    close: vi.fn(),
    location: { href: 'about:blank', replace: vi.fn() },
  };
  const open = vi.fn().mockReturnValue(tab);
  vi.stubGlobal('open', open);
  const exchange = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', exchange);
  const request = vi.fn<typeof fetch>(async () => Response.json(issued()));
  const client = createApiClient({
    fetch: request,
    getCookie: () => 'auriga_csrf=csrf',
  });
  const start = (row = agent) =>
    openCloudAgent(client, 'me', row, controller.signal);
  return {
    marker,
    origin,
    controller,
    tab,
    open,
    exchange,
    request,
    client,
    start,
  };
}

beforeEach(() => {
  document
    .querySelectorAll('meta[name^="auriga-"]')
    .forEach((el) => el.remove());
});
afterEach(() => {
  vi.unstubAllGlobals();
  document
    .querySelectorAll('meta[name^="auriga-"]')
    .forEach((el) => el.remove());
});
describe('independent cloud agents', () => {
  it('reports incompatible sites before listing or opening on either surface', async () => {
    const { marker, client, request, controller, start, open } = setup();
    marker.content = 'incompatible-site';
    for (const scope of ['me', 'admin'] as const) {
      await expect(
        listCloudAgents(client, scope, controller.signal),
      ).rejects.toMatchObject({ reason: 'site' });
    }
    await expect(start()).rejects.toMatchObject({ reason: 'site' });
    expect(request).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it('rejects missing, incomplete, duplicate or invalid configuration on both surfaces', async () => {
    const { marker, origin, client, request, controller, start, open } =
      setup();
    const list = () => listCloudAgents(client, 'me', controller.signal);
    marker.remove();
    origin.remove();
    for (const scope of ['me', 'admin'] as const) {
      await expect(
        listCloudAgents(client, scope, controller.signal),
      ).rejects.toMatchObject({ reason: 'configuration' });
    }
    await expect(start()).rejects.toMatchObject({ reason: 'configuration' });
    expect(request).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    document.head.append(origin);
    await expect(list()).rejects.toMatchObject({ reason: 'configuration' });
    document.head.append(marker);
    marker.content = '0';
    await expect(list()).rejects.toThrow();
    marker.content = '1';
    for (const [name, value] of [
      ['cloud-agents', '1'],
      ['cloud-portal-origin', portal],
      ['instance-parent-domain', 'bad..domain'],
    ]) {
      const tag = meta(name, value);
      await expect(list()).rejects.toThrow();
      tag.remove();
    }
    for (const value of [
      '',
      'ftp://example.com',
      'https://user@example.com',
      portal + '/',
      portal + '?',
      portal + '#',
    ]) {
      origin.content = value;
      await expect(list()).rejects.toThrow();
    }
    origin.remove();
    await expect(list()).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });

  it.each(['mount', 'domain'])(
    'exchanges only at the configured %s and opens its trusted root after 204',
    async (mode) => {
      const { request, tab, exchange, start, controller, open } = setup();
      const root = mode === 'domain' ? domain : mounted;
      meta('instance-parent-domain', mode === 'domain' ? 'i.example.com' : '');
      request.mockResolvedValueOnce(Response.json(issued(root)));
      const result = start();
      expect(open).toHaveBeenCalledExactlyOnceWith('about:blank', '_blank');
      expect(tab.opener).toBeNull();
      await result;
      const [url, init] = request.mock.calls[0];
      expect(url).toBe(
        '/api/workspace/v1/me/agents/' + agent.instanceId + '/open',
      );
      expect(init).toMatchObject({
        body: JSON.stringify({ accessVersion: agent.accessVersion }),
        redirect: 'error',
        credentials: 'same-origin',
        cache: 'no-store',
        method: 'POST',
      });
      expect(new Headers(init?.headers).get('X-Auriga-CSRF')).toBe('csrf');
      expect(exchange).toHaveBeenCalledExactlyOnceWith(
        root + path,
        expect.objectContaining({
          method: 'POST',
          cache: 'no-store',
          credentials: 'include',
          redirect: 'error',
          signal: controller.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ticket }),
        }),
      );
      expect(tab.location.replace).toHaveBeenCalledExactlyOnceWith(root);
      controller.abort();
      expect(tab.close).not.toHaveBeenCalled();
    },
  );

  it.each([
    'http://portal.example.com:8080',
    'http://portal.example.com',
    'https://portal.example.com',
  ])(
    'accepts only the exact configured protocol and port for %s',
    async (value) => {
      const { origin, request, start, exchange, tab } = setup();
      origin.content = value;
      meta('instance-parent-domain', 'i.example.com');
      const root =
        value.replace('portal.example.com', id + '.i.example.com') + '/';
      request.mockResolvedValueOnce(Response.json(issued(root)));
      await start();
      expect(tab.location.replace).toHaveBeenCalledExactlyOnceWith(root);
      const wrongScheme = root.startsWith('https:')
        ? root.replace('https:', 'http:')
        : root.replace('http:', 'https:');
      const wrongPort = root.replace(/(:8080)?\/$/, ':8443/');
      for (const wrong of [wrongScheme, wrongPort, value + '/i/' + id + '/']) {
        request.mockResolvedValueOnce(Response.json(issued(wrong)));
        await expect(start()).rejects.toThrow();
      }
      expect(exchange).toHaveBeenCalledTimes(1);
      expect(tab.location.replace).toHaveBeenCalledTimes(1);
    },
  );
  it('rejects arbitrary, noncanonical and downgraded URLs without sending any ticket', async () => {
    const { start, tab, exchange, request } = setup();
    const target = mounted + path;
    const reject = async (exchangeUrl: string) => {
      request.mockResolvedValueOnce(
        Response.json({ ...issued(), exchangeUrl }),
      );
      await expect(start()).rejects.toThrow();
    };
    for (const value of [
      domain + path,
      '//portal.example.com:8443/i/' + id + '/' + path,
      target.replace('https:', 'http:'),
      target.replace('8443', '9443'),
      target.replace('portal.', 'other.'),
      target.replace('portal.', 'user:password@portal.'),
      target.replace('portal.', '@portal.'),
      target.replace('/i/', '/extra/../i/'),
      target.replace('-7def-', '-4def-'),
      target.replace('-89ab-012', '-09ab-012'),
      target.replace('cloud-ticket', 'placement-ticket'),
      target + '?',
      target + '#',
      target + '?a=1',
      target + '#secret',
      target + '/',
      target + '\n',
    ])
      await reject(value);
    meta('instance-parent-domain', 'i.example.com');
    for (const value of [
      target,
      domain.replace('https:', 'http:') + path,
      domain.replace('8443', '9443') + path,
      domain.replace('i.example.com', 'i.example.com.evil.example.com') + path,
      domain.replace('-7def-', '-4def-') + path,
      domain + 'i/' + id + '/' + path,
    ])
      await reject(value);
    for (const data of [
      { ...issued(domain), expiresAt: 0 },
      { ...issued(domain), ticket: 'short' },
    ]) {
      request.mockResolvedValueOnce(Response.json(data));
      await expect(start()).rejects.toThrow();
    }
    expect(exchange).not.toHaveBeenCalled();
    expect(tab.location.replace).not.toHaveBeenCalled();
  });

  it('separates a failed connection from an HTTP rejection without replaying either request', async () => {
    const { start, exchange, request, tab } = setup();
    exchange.mockRejectedValueOnce(new TypeError('private ' + ticket));
    await expect(start()).rejects.toMatchObject({
      reason: 'entryConnection',
      message: 'entryConnection',
    });
    expect(request).toHaveBeenCalledOnce();
    expect(exchange).toHaveBeenCalledOnce();
    expect(tab.close).toHaveBeenCalledOnce();
    expect(tab.location.replace).not.toHaveBeenCalled();
    exchange.mockResolvedValueOnce(new Response(null, { status: 403 }));
    await expect(start()).rejects.toMatchObject({ reason: 'exchange' });
    expect(request).toHaveBeenCalledTimes(2);
    expect(exchange).toHaveBeenCalledTimes(2);
    expect(tab.close).toHaveBeenCalledTimes(2);
  });

  it('reports an unavailable workspace on 503 without resending the ticket or navigating', async () => {
    const { start, request, exchange, tab } = setup();
    exchange.mockResolvedValueOnce(
      new Response('private ' + ticket, { status: 503 }),
    );
    await expect(start()).rejects.toMatchObject({
      reason: 'entryUnavailable',
      message: 'entryUnavailable',
    });
    expect(request).toHaveBeenCalledOnce();
    expect(exchange).toHaveBeenCalledOnce();
    expect(tab.close).toHaveBeenCalledOnce();
    expect(tab.location.replace).not.toHaveBeenCalled();
  });

  it('keeps an issuance failure distinct when the browser never contacts the entry', async () => {
    const { start, request, exchange, tab } = setup();
    request.mockResolvedValueOnce(
      Response.json({ code: 'common.forbidden' }, { status: 403 }),
    );
    await expect(start()).rejects.toMatchObject({ status: 403 });
    expect(exchange).not.toHaveBeenCalled();
    expect(tab.close).toHaveBeenCalledOnce();
    expect(tab.location.replace).not.toHaveBeenCalled();
  });

  it('keeps a closed tab distinct from an unreachable entry', async () => {
    const { start, exchange, tab } = setup();
    exchange.mockImplementationOnce(async () => {
      tab.closed = true;
      throw new TypeError('connection interrupted');
    });
    await expect(start()).rejects.toMatchObject({ reason: 'popup' });
    expect(tab.close).not.toHaveBeenCalled();
    expect(tab.location.replace).not.toHaveBeenCalled();
  });

  it('preserves cancellation when the browser rejects an interrupted exchange', async () => {
    const { start, exchange, controller, tab } = setup();
    const reason = new globalThis.DOMException('cancelled', 'AbortError');
    exchange.mockImplementationOnce(async () => {
      controller.abort(reason);
      throw new TypeError('network interrupted');
    });
    await expect(start()).rejects.toBe(reason);
    expect(tab.close).toHaveBeenCalledOnce();
    expect(tab.location.replace).not.toHaveBeenCalled();
  });

  it('closes blank tabs on exchange failure or interruption and never resumes an old operation', async () => {
    const { request, controller, start, exchange, tab } = setup();
    exchange.mockResolvedValueOnce(new Response(null, { status: 200 }));
    await expect(start()).rejects.toThrow();
    expect(tab.close).toHaveBeenCalledTimes(1);
    let release!: (value: Response) => void;
    request.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const pending = start();
    controller.abort();
    expect(tab.close).toHaveBeenCalledTimes(2);
    release(Response.json(issued()));
    await expect(pending).rejects.toThrow();
    expect(exchange).toHaveBeenCalledTimes(1);
    expect(tab.location.replace).not.toHaveBeenCalled();
  });

  it('never reuses a changed browser context or closes a tab the user has navigated away', async () => {
    const { tab, start, exchange } = setup();
    const operation = start();
    tab.location.href = 'https://example.com/elsewhere';
    await expect(operation).rejects.toThrow();
    expect(exchange).not.toHaveBeenCalled();
    expect(tab.location.replace).not.toHaveBeenCalled();
    expect(tab.close).not.toHaveBeenCalled();
  });
  it.each(['me', 'admin'] as const)(
    'counts Unicode code points in %s agent names and rejects 129 before opening',
    async (scope) => {
      const { request, client, controller, open } = setup();
      const row =
        scope === 'admin' ? { ...agent, memberId: agent.instanceId } : agent;
      const named = (length: number) => ({
        ...row,
        instanceId: id,
        name: '\u{20000}'.repeat(length),
      });
      const list = () => listCloudAgents(client, scope, controller.signal);
      for (const length of [65, 128]) {
        const items = [row, named(length)];
        request.mockResolvedValueOnce(Response.json({ items }));
        await expect(list()).resolves.toEqual(items);
      }
      const invalid = named(129);
      request.mockResolvedValueOnce(Response.json({ items: [row, invalid] }));
      await expect(list()).rejects.toThrow();
      await expect(
        openCloudAgent(client, scope, invalid, controller.signal),
      ).rejects.toThrow();
      expect(open).not.toHaveBeenCalled();
    },
  );

  it('rejects invalid rows and repeated identities before exposing actions', async () => {
    const { request, client, controller } = setup();
    for (const items of [
      [agent, agent],
      [{ ...agent, instanceId: [agent.instanceId] }],
      [{ ...agent, mode: 'unpublished' }],
      [{ ...agent, memberId: agent.instanceId }],
      [{ ...agent, accessVersion: 42 }],
      [{ ...agent, networkDeviceId: agent.instanceId }],
      [{ ...agent, deploymentName: 'private' }],
      [{ ...agent, nameVersion: agent.accessVersion }],
    ]) {
      request.mockResolvedValueOnce(Response.json({ items }));
      await expect(
        listCloudAgents(client, 'me', controller.signal),
      ).rejects.toThrow();
    }
    request.mockResolvedValueOnce(
      Response.json({
        items: [{ ...agent, memberId: agent.instanceId, imageId: {} }],
      }),
    );
    await expect(
      listCloudAgents(client, 'admin', controller.signal),
    ).rejects.toThrow();
  });
  it('cancels between exchange and navigation, including a late 204 response', async () => {
    const { tab, start, exchange, controller } = setup();
    exchange.mockImplementationOnce(async () => {
      controller.abort();
      return new Response(null, { status: 204 });
    });
    await expect(start()).rejects.toThrow();
    expect(tab.close).toHaveBeenCalledTimes(1);
    expect(tab.location.replace).not.toHaveBeenCalled();
  });
  it('makes no POST if a popup is blocked or a selected item is unavailable or unpublished', async () => {
    const { open, start, request } = setup();
    await expect(start({ ...agent, status: 'unavailable' })).rejects.toThrow();
    await expect(start({ ...agent, mode: 'unpublished' })).rejects.toThrow();
    expect(open).not.toHaveBeenCalled();
    open.mockReturnValue(null);
    await expect(start()).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });
});
