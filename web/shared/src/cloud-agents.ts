import type { ApiClient } from './api/client';
import type { components } from './generated/workspace';

type Schemas = components['schemas'];
type Scope = 'me' | 'admin';
export type CloudAgent = Schemas['CloudAgent'];

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const entryId =
  /^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const version = /^[a-f0-9]{64}$/;
const suffix = '_auriga/cloud-ticket';

export class CloudAgentError extends Error {
  constructor(
    readonly reason:
      | 'configuration'
      | 'site'
      | 'popup'
      | 'invalid'
      | 'exchange'
      | 'entryUnavailable'
      | 'entryConnection',
  ) {
    super(reason);
  }
}

function configuration() {
  function meta(name: string, optional = false) {
    const tags = document.querySelectorAll('meta[name="auriga-' + name + '"]');
    if (optional && !tags.length) return '';
    if (tags.length !== 1 || !tags[0].hasAttribute('content'))
      throw new CloudAgentError('configuration');
    return tags[0].getAttribute('content')!;
  }
  const mode = meta('cloud-agents');
  if (mode === 'incompatible-site') throw new CloudAgentError('site');
  if (mode !== '1') throw new CloudAgentError('configuration');
  const origin = meta('cloud-portal-origin');
  const parent = meta('instance-parent-domain', true);
  if (!URL.canParse(origin)) throw new CloudAgentError('configuration');
  const portal = new URL(origin);
  if (
    !['https:', 'http:'].includes(portal.protocol) ||
    portal.origin !== origin ||
    (parent &&
      (parent.length > 253 ||
        !parent.includes('.') ||
        !parent
          .split('.')
          .every((label) =>
            /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label),
          )))
  )
    throw new CloudAgentError('configuration');
  return { portal, parent };
}

function validAccess(agent: CloudAgent, scope: Scope) {
  const ids = agent.sharedMemberIds;
  if (
    agent.allUsers !== undefined &&
    (scope !== 'admin' ||
      agent.mode !== 'shared' ||
      typeof agent.allUsers !== 'boolean')
  )
    return false;
  if (scope === 'me')
    return (
      (agent.mode === 'personal' || agent.mode === 'shared') &&
      agent.networkDeviceId === undefined &&
      agent.deploymentName === undefined &&
      agent.nameVersion === undefined &&
      agent.imageId === undefined &&
      agent.memberId === undefined &&
      ids === undefined
    );
  if (agent.mode === 'shared')
    return (
      agent.memberId === undefined &&
      (ids === undefined ||
        (Array.isArray(ids) &&
          ids.every((id) => typeof id === 'string' && uuid.test(id)) &&
          new Set(ids).size === ids.length))
    );
  return (
    ids === undefined &&
    ((agent.mode === 'personal' &&
      typeof agent.memberId === 'string' &&
      uuid.test(agent.memberId)) ||
      (agent.mode === 'unpublished' && agent.memberId === undefined))
  );
}

function validAgent(agent: CloudAgent, scope: Scope) {
  return (
    agent &&
    typeof agent.instanceId === 'string' &&
    uuid.test(agent.instanceId) &&
    typeof agent.name === 'string' &&
    agent.name.trim().length > 0 &&
    [...agent.name].length <= 128 &&
    (agent.networkDeviceId === undefined ||
      (typeof agent.networkDeviceId === 'string' &&
        uuid.test(agent.networkDeviceId))) &&
    (agent.deploymentName === undefined ||
      (typeof agent.deploymentName === 'string' &&
        agent.deploymentName.trim().length > 0 &&
        [...agent.deploymentName].length <= 128)) &&
    (agent.nameVersion === undefined ||
      (typeof agent.nameVersion === 'string' &&
        version.test(agent.nameVersion))) &&
    (agent.imageId === undefined ||
      (typeof agent.imageId === 'string' &&
        /^sha256:[a-f0-9]{64}$/.test(agent.imageId))) &&
    typeof agent.accessVersion === 'string' &&
    version.test(agent.accessVersion) &&
    (agent.status === 'ready' || agent.status === 'unavailable') &&
    validAccess(agent, scope)
  );
}

export async function listCloudAgents(
  client: ApiClient,
  scope: Scope,
  signal: AbortSignal,
) {
  configuration();
  const result = await client.get<Schemas['CloudAgentList']>(
    '/api/workspace/v1/' + scope + '/agents',
    { signal, cache: 'no-store', redirect: 'error' },
  );
  if (
    !Array.isArray(result?.items) ||
    !result.items.every((item) => validAgent(item, scope)) ||
    new Set(result.items.map((item) => item.instanceId)).size !==
      result.items.length
  )
    throw new CloudAgentError('invalid');
  return result.items;
}

// Build the only acceptable target from trusted deployment values and a
// canonical entry UUID. Comparing the raw URI also rejects URL normalization.
function trustedRoot(
  value: Schemas['CloudAgentOpen'],
  { portal, parent }: ReturnType<typeof configuration>,
) {
  if (
    !value ||
    typeof value.ticket !== 'string' ||
    value.ticket.length < 40 ||
    value.ticket.length > 128 ||
    !Number.isSafeInteger(value.expiresAt) ||
    value.expiresAt <= Date.now() / 1000 ||
    typeof value.exchangeUrl !== 'string' ||
    !URL.canParse(value.exchangeUrl)
  )
    throw new CloudAgentError('invalid');
  const target = new URL(value.exchangeUrl);
  const entry = parent
    ? target.hostname.split('.')[0]
    : target.pathname.split('/')[2];
  // The installer may explicitly allow HTTP. Always use the configured
  // external scheme and effective port. A ticket cannot change either.
  const root = parent
    ? portal.protocol +
      '//' +
      entry +
      '.' +
      parent +
      (portal.port ? ':' + portal.port : '') +
      '/'
    : portal.origin + '/i/' + entry + '/';
  if (!entryId.test(entry) || value.exchangeUrl !== root + suffix)
    throw new CloudAgentError('invalid');
  return root;
}

export async function openCloudAgent(
  client: ApiClient,
  scope: Scope,
  agent: CloudAgent,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const config = configuration();
  if (!validAgent(agent, scope) || agent.status !== 'ready')
    throw new CloudAgentError('invalid');
  // Reserve a fresh browsing context during the click. Sever opener before
  // any async work, keeping only our handle to close a failed or cancelled tab.
  const tab = globalThis.open('about:blank', '_blank');
  if (!tab) throw new CloudAgentError('popup');
  function ensureBlank() {
    signal.throwIfAborted();
    if (
      !tab ||
      tab.closed ||
      tab.opener !== null ||
      tab.location.href !== 'about:blank'
    )
      throw new CloudAgentError('popup');
  }
  const close = () => {
    try {
      if (!tab.closed && tab.location.href === 'about:blank') tab.close();
    } catch {
      // The user has taken this tab to a different origin. Leave it alone.
    }
  };
  signal.addEventListener('abort', close, { once: true });
  try {
    tab.opener = null;
    ensureBlank();
    const body: Schemas['CloudOpenRequest'] = {
      accessVersion: agent.accessVersion,
    };
    const issued = await client.post<Schemas['CloudAgentOpen']>(
      '/api/workspace/v1/' + scope + '/agents/' + agent.instanceId + '/open',
      body,
      { signal, cache: 'no-store', redirect: 'error' },
    );
    ensureBlank();
    const root = trustedRoot(issued, config);
    let response: Response;
    try {
      response = await globalThis.fetch(root + suffix, {
        method: 'POST',
        credentials: 'include',
        redirect: 'error',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticket: issued.ticket }),
        signal,
      });
    } catch {
      // CORS and network failures are indistinguishable here. Never expose
      // the browser error or retry a possibly consumed one-time ticket.
      ensureBlank();
      throw new CloudAgentError('entryConnection');
    }
    ensureBlank();
    if (!response.redirected && response.status === 503)
      throw new CloudAgentError('entryUnavailable');
    if (response.status !== 204 || response.redirected)
      throw new CloudAgentError('exchange');
    tab.location.replace(root);
  } catch (error) {
    if (!signal.aborted) close();
    throw error;
  } finally {
    signal.removeEventListener('abort', close);
  }
}
