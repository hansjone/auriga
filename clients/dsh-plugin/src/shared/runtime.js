// @ts-nocheck
import { randomUUID } from 'node:crypto';
import { memberWorkspace } from './member-files.js';
import {
  validate,
  same,
  lifetime,
  verifyToken,
  fail,
  SHARED_RISK,
} from './protocol.js';

const bindingKeys = [
  'tenantId',
  'memberId',
  'placementId',
  'physicalInstanceId',
  'mode',
  'epoch',
  'revision',
];
export const placementBinding = (b) =>
  Object.fromEntries(bindingKeys.map((k) => [k, b[k]]));
const copy = (v) => JSON.parse(JSON.stringify(v));
const immutable = (b) => Object.freeze(copy(b));
export const ALLOWED_ACTIONS = Object.freeze([
  'session/page',
  'session/follow',
  'session/projections',
  'session/list',
  'session/control',
  'session/prompt',
  'session/cancel',
  'agentPresets/select',
  'event:changed',
  'event:api-session/activity',
  'event:api-session/added',
  'event:api-session/error',
  'event:api-session/removed',
  'event:api-session/status',
  'workspaceFiles/read',
  'workspaceFiles/stat',
  'workspaceFiles/readBytes',
]);

/** current() coalesces by key: single-flight + reuse ≤1s. session() lookup is
 * concurrent single-flight only (no TTL) so W binding rewrites stay immediate.
 * revoke / close invalidate immediately; cache hits still re-fence locally.
 */
const AUTHORITY_REUSE_MS = 1000;

/** All ports are trusted server services, never request body properties.
 * resolve(binding, platformSessionId) MUST query W/IAM on every invocation
 * (except the documented ≤1s coalesce above).
 * register(binding,parentSessionId) MUST durably register before publication.
 * lookup(sessionId) MUST return W's authoritative SessionBinding after restart.
 */
export function createSharedRuntime({
  ports,
  identityKeys,
  capabilityKeys,
  physicalInstanceId,
  expectedMode = 'shared',
  now = () => Math.floor(Date.now() / 1000),
  clockMs = () => Date.now(),
}) {
  if (!['shared', 'dedicated'].includes(expectedMode))
    fail('common.validation_failed');
  const ownership = new Map(),
    peers = new WeakMap(),
    replay = new Map();
  let closed = false;
  const floors = new Map();
  /** @type {Map<string, {at:number, value?:any, inflight?:Promise<any>}>} */
  const currentReuse = new Map();
  /** @type {Map<string, {at:number, value?:any, inflight?:Promise<any>}>} */
  const sessionReuse = new Map();
  const currentKey = (b) =>
    [b.placementId, b.platformSessionId, b.epoch, b.authGeneration ?? ''].join(
      '\0',
    );
  const dropAuthority = () => {
    currentReuse.clear();
    sessionReuse.clear();
  };
  const fence = (b) => {
    if (closed) fail();
    const f = floors.get(b.placementId);
    if (
      f &&
      (b.epoch < f.epoch ||
        b.revision < f.revision ||
        b.authGeneration < f.authGeneration)
    )
      fail();
    if (b.mode !== expectedMode || b.physicalInstanceId !== physicalInstanceId)
      fail('shared.binding_mismatch');
  };
  function acceptCurrent(b, state) {
    fence(b);
    if (!state?.active) fail();
    validate('Binding', state.binding);
    same(b, state.binding);
    if (
      b.platformSessionId !== state.platformSessionId ||
      (b.authGeneration !== undefined &&
        b.authGeneration !== state.authGeneration)
    )
      fail();
    return state;
  }
  async function current(b) {
    fence(b);
    const key = currentKey(b);
    const hit = currentReuse.get(key);
    const t = clockMs();
    if (hit?.value !== undefined && t - hit.at <= AUTHORITY_REUSE_MS)
      return acceptCurrent(b, hit.value);
    if (hit?.inflight) return acceptCurrent(b, await hit.inflight);
    const inflight = (async () => {
      try {
        return await ports.resolve(placementBinding(b), b.platformSessionId);
      } catch {
        fail('common.unavailable');
      }
    })();
    currentReuse.set(key, { at: t, inflight });
    try {
      const state = await inflight;
      if (currentReuse.get(key)?.inflight === inflight)
        currentReuse.set(key, { at: clockMs(), value: state });
      return acceptCurrent(b, state);
    } catch (error) {
      if (currentReuse.get(key)?.inflight === inflight)
        currentReuse.delete(key);
      throw error;
    }
  }
  async function session(id) {
    // Lookup coalesces concurrent callers only. Completed results are not
    // TTL-cached so a W binding rewrite (mode/member) is visible immediately;
    // current() still supplies the ≤1s resolve reuse the flood needs.
    const hit = sessionReuse.get(id);
    let b;
    if (hit?.inflight) {
      b = await hit.inflight;
    } else {
      const inflight = (async () => {
        try {
          return await ports.lookup(id);
        } catch (error) {
          if (error?.code === 'common.not_found') fail('common.not_found');
          fail('common.unavailable');
        }
      })();
      sessionReuse.set(id, { at: clockMs(), inflight });
      try {
        b = await inflight;
      } finally {
        if (sessionReuse.get(id)?.inflight === inflight)
          sessionReuse.delete(id);
      }
    }
    validate('SessionBinding', b);
    same(b, { sessionId: id });
    await current(b);
    const cached = ownership.get(id);
    if (cached) same(b, cached);
    b = immutable(b);
    ownership.set(id, b);
    return b;
  }
  async function admit(token, request, makePeer) {
    const c = verifyToken(token, 'Identity', identityKeys);
    lifetime(c, now(), 60);
    if (/\/\/|(^|\/)\.{1,2}(\/|$)|%2f|%5c|%2e/i.test(c.canonicalPath))
      fail('shared.binding_mismatch');
    try {
      decodeURIComponent(c.canonicalPath);
    } catch {
      fail('shared.binding_mismatch');
    }
    same(c, { method: request.method, canonicalPath: request.canonicalPath });
    for (const [j, exp] of replay) if (exp <= now()) replay.delete(j);
    if (replay.has(c.jti)) fail();
    replay.set(c.jti, c.expiresAt);
    const s = await current({
      ...c.binding,
      platformSessionId: c.platformSessionId,
    });
    lifetime(c, now(), 60);
    const principal = Object.freeze({
      kind: 'auriga-shared-member',
      ...c.binding,
      platformSessionId: c.platformSessionId,
      authGeneration: s.authGeneration,
    });
    const peer = makePeer(principal);
    if (peer.principal.kind !== 'auriga-shared-member') fail();
    peers.set(peer, principal);
    return peer;
  }
  async function create(peer, host, input = {}) {
    if (
      Object.keys(input).some(
        (k) => k !== 'parentSessionId' && k !== 'agentPreset',
      )
    )
      fail('common.validation_failed');
    if (
      input.agentPreset !== undefined &&
      (typeof input.agentPreset !== 'string' || !input.agentPreset)
    )
      fail('common.validation_failed');
    const p = peers.get(peer);
    if (!p) fail();
    await current(p);
    if (input.parentSessionId) {
      const parent = await session(input.parentSessionId);
      same(parent, pickSessionOwner(p));
    }
    const b = immutable({ ...pickSessionOwner(p), sessionId: randomUUID() });
    validate('SessionBinding', b);
    const cwd = memberWorkspace(b);
    // prepare is unpublished. No sessions.enter/agent publication before Register ACK.
    // agentPreset is resolved by the Host publish setup against the live roster.
    const prepared = await host.prepare(b.sessionId, {
      meta: {
        cwd,
        ...(input.agentPreset === undefined
          ? {}
          : { agentPreset: input.agentPreset }),
      },
    });
    try {
      const ack = await ports.register(copy(b), input.parentSessionId ?? null);
      validate('SessionBinding', ack);
      same(ack, b);
      await current(b);
      ownership.set(b.sessionId, b);
      await host.publish(prepared);
      await current(b);
      return b;
    } catch (e) {
      ownership.delete(b.sessionId);
      await host.discard(prepared);
      throw e;
    }
  }
  async function authorize(peer, action, id) {
    if (!ALLOWED_ACTIONS.includes(action)) fail('common.validation_failed');
    const p = peers.get(peer);
    if (!p) fail();
    await current(p);
    const b = await session(id);
    same(b, pickSessionOwner(p));
    return b;
  }
  async function capability(
    token,
    id,
    taskId,
    scope,
    audience = 'auriga.shared.enterprise',
  ) {
    const trustedKeys =
      capabilityKeys[audience] ??
      (audience === 'auriga.shared.enterprise' ? capabilityKeys : new Map());
    const c = verifyToken(token, 'Capability', trustedKeys);
    lifetime(c, now(), 600);
    const b = await session(id);
    same(c.binding, b);
    const allowed = {
      'auriga.shared.enterprise': ['credentials', 'outbound', 'task.execute'],
      'auriga.shared.model': ['model.invoke'],
      'auriga.shared.message': ['message.send', 'message.receive'],
    }[audience];
    if (
      !allowed ||
      c.audience !== audience ||
      !c.scopes.includes(scope) ||
      c.scopes.some((s) => !allowed.includes(s)) ||
      (c.scopes.includes('task.execute') && c.scopes.length !== 1) ||
      c.taskId !== taskId
    )
      fail();
    let state;
    try {
      state = await ports.authorizeTask(c);
    } catch {
      fail('common.unavailable');
    }
    await current(b);
    lifetime(c, now(), 600);
    if (
      !state?.active ||
      state.credentialVersion !== c.credentialVersion ||
      (scope === 'credentials' && state.allowRawAgentToken === false)
    )
      fail();
    return { binding: b, claims: immutable(c), state };
  }
  function revoke(event) {
    validate('Revocation', event);
    const f = floors.get(event.placementId);
    floors.set(event.placementId, {
      epoch: Math.max(f?.epoch ?? 0, event.epoch),
      revision: Math.max(f?.revision ?? 0, event.revision),
      authGeneration: Math.max(f?.authGeneration ?? 0, event.authGeneration),
    });
    // Raised fence must not keep a stale resolve/lookup hit.
    dropAuthority();
    for (const [id, b] of ownership)
      if (b.placementId === event.placementId) ownership.delete(id);
  }
  async function resources(id) {
    const b = await session(id),
      state = await current(b);
    const v = await ports.resourceView(placementBinding(b));
    validate('ResourceView', v);
    same(v.binding, placementBinding(b));
    if (
      v.authorizationSetDigest !== state.authorizationSetDigest ||
      v.resources.some((r) => r.expiresAt <= now())
    )
      fail();
    await current(b);
    if (v.resources.some((resource) => resource.expiresAt <= now())) fail();
    return { ...copy(v), risk: SHARED_RISK };
  }
  // remoteAccess bindings are synchronous projections, never the authorization truth.
  function bindings(p) {
    if (closed || p.kind !== 'auriga-shared-member') return [];
    try {
      fence(p);
    } catch {
      return [];
    }
    const sessions = [...ownership.values()]
      .filter((b) => {
        try {
          fence(b);
          same(b, pickSessionOwner(p));
          return true;
        } catch {
          return false;
        }
      })
      .map((b) => ({
        resource: { kind: 'session', id: b.sessionId },
        role: {
          name: 'auriga-shared-own',
          resource: 'session',
          actions: [...ALLOWED_ACTIONS],
        },
      }));
    // rc.2 routes only these two public read controllers through GLOBAL,
    // then filters every returned session/baseline/event by its session role.
    // Creation remains the trusted Host create flow, never the owner API.
    return [
      {
        resource: { kind: 'global' },
        role: {
          name: 'auriga-shared-native-read',
          resource: 'global',
          actions: [
            'session/list',
            'session/control',
            'agentPresets/list',
            'models/catalog',
          ],
        },
      },
      ...sessions,
    ];
  }
  return {
    admit,
    async refresh(peer) {
      const principal = peers.get(peer);
      if (!principal) fail();
      await current(principal);
    },
    create,
    session,
    authorize,
    capability,
    revoke,
    resources,
    bindings,
    close() {
      closed = true;
      ownership.clear();
      replay.clear();
      dropAuthority();
    },
  };
}
function pickSessionOwner(p) {
  return {
    ...placementBinding(p),
    platformSessionId: p.platformSessionId,
    authGeneration: p.authGeneration,
  };
}
