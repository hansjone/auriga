// @ts-nocheck
import { remoteTasks } from '../shared/message-remote.js';
import { canonical, fail } from '../shared/protocol.js';
import { placementBinding } from '../shared/runtime.js';
import { memberWorkspace } from '../shared/member-files.js';
import { sameBinding } from './intent.js';

const sessionId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const messageSettingsEndpoint = 'aurigaDedicated/messagingSettings';
const messageSessionsEndpoint = 'aurigaDedicated/messagingSessions';
const messagePreferencesEndpoint = 'aurigaDedicated/messagePreferences';
const defaultWorkspaceTitle = '默认工作区';
const mutations = new Set([
  'pluginManager/installBundle',
  'pluginManager/setBundleEnabled',
  'pluginManager/removeBundle',
  'pluginManager/setPluginEnabled',
  'pluginManager/setVersionExemption',
]);
const forbidden = new Set([
  'tenantId',
  'memberId',
  'placementId',
  'physicalInstanceId',
  'platformSessionId',
  'authGeneration',
  'credentialVersion',
]);

/** Dedicated session creation is confined to memberWorkspace and the host model.
 * Suppress obsolete local values on read; never acknowledge an unsupported write. */
export async function dedicatedNetworkPreferences(store, args) {
  if (Object.keys(args).length) {
    if (args.preferences?.workspace !== '' || args.preferences?.model !== '')
      fail('common.validation_failed');
    return store.save(args);
  }
  const saved = await store.load();
  return {
    ...saved,
    preferences: { ...saved.preferences, workspace: '', model: '' },
  };
}

/** The ONLY owner mapping is a fresh-E/W-admitted unique dedicated binding.
 * It mints no owner cookie or reusable owner ticket. The retained native Peer
 * exists solely so rc.3 matches interaction answers to their real event stream. */
export function createDedicatedHost(ctx, options) {
  const { runtime, ports, binding, resources, networkPreferences } = options;
  sameBinding(binding, binding);
  const workspacePath = memberWorkspace(binding);
  const records = new Map();
  let closed = false;
  async function check(member) {
    if (closed || member.signal?.aborted) fail('shared.revoked');
    sameBinding(placementBinding(member.principal), binding);
    await runtime.refresh(member);
    await resources.verify();
    await runtime.refresh(member);
  }
  async function owns(member, id) {
    if (typeof id !== 'string' || !sessionId.test(id))
      fail('common.validation_failed');
    await runtime.authorize(member, 'session/page', id);
    return id;
  }
  async function visible(member, id) {
    try {
      await owns(member, id);
      return true;
    } catch (error) {
      if (['common.not_found', 'shared.binding_mismatch'].includes(error.code))
        return false;
      throw error;
    }
  }
  async function ownedSessions(
    row,
    signal,
    payload = { args: { _request: {} } },
  ) {
    const result = await ctx.typertGateway.dispatchRpc(
      'session/list',
      payload,
      signal,
      row.native,
    );
    if (!result.ok) return result;
    if (!Array.isArray(result.value?.items)) fail('common.unavailable');
    const items = [];
    for (const item of result.value.items)
      if (await visible(row.member, item.sessionId)) items.push(item);
    return { ...result, value: { ...result.value, items } };
  }
  async function defaultWorkspace() {
    const registry = ctx.workspaceRegistry;
    const workspace =
      (await registry.resolveByPath(workspacePath)) ??
      (await registry.create(workspacePath, defaultWorkspaceTitle));
    if (workspace.path !== workspacePath) fail('shared.binding_mismatch');
    return workspace;
  }
  async function restoreWorkspace(row, signal) {
    const workspace = await defaultWorkspace();
    const sessions = await ownedSessions(row, signal);
    if (!sessions.ok) fail('common.unavailable');
    const attached = new Set(workspace.sessionIds);
    for (const { sessionId, cwd } of sessions.value.items.toReversed()) {
      if (cwd !== workspacePath || attached.has(sessionId)) continue;
      await owns(row.member, sessionId);
      await workspace.attachSession(sessionId);
    }
    await check(row.member);
    signal.throwIfAborted();
    return workspace;
  }
  async function workspaceView(member, workspace) {
    const sessionIds = [];
    for (const id of workspace.sessionIds) {
      if (await visible(member, id)) sessionIds.push(id);
    }
    return {
      workspaceId: workspace.id,
      path: workspace.path,
      title:
        workspace.title === 'workspace'
          ? defaultWorkspaceTitle
          : workspace.title,
      sessionIds,
      createdAt: workspace.createdAt,
      updatedAt: workspace.updatedAt,
    };
  }
  async function retire(key, row) {
    if (records.get(key) === row) records.delete(key);
    row.abort.abort();
    await Promise.allSettled([row.native.dispose(), row.member.dispose()]);
  }
  const timer = setInterval(() => {
    for (const [key, row] of records) {
      if (row.checking) continue;
      row.checking = true;
      void check(row.member)
        .catch(() => retire(key, row))
        .finally(() => {
          row.checking = false;
        })
        .catch(() => {});
    }
  }, 1000);
  timer.unref?.();
  async function admit(token, request) {
    const member = await runtime.admit(token, request, (principal) =>
      ports.createPeer({ principal, interactions: 'none' }),
    );
    let retained = false;
    try {
      await check(member);
      const key = canonical(member.principal);
      let row = records.get(key);
      if (!row) {
        if (records.size >= 128) fail('common.unavailable');
        row = {
          member,
          native: ports.createPeer({
            principal: Object.freeze({ kind: 'owner' }),
            interactions: 'answer',
          }),
          abort: new AbortController(),
          checking: false,
          events: new Map(),
        };
        records.set(key, row);
        retained = true;
      }
      await check(row.member);
      return row;
    } finally {
      if (!retained) await member.dispose();
    }
  }
  async function checkArguments(member, value, depth = 0) {
    if (depth > 32) fail('common.validation_failed');
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      for (const entry of value) await checkArguments(member, entry, depth + 1);
      return;
    }
    for (const [key, entry] of Object.entries(value)) {
      if (forbidden.has(key)) fail('common.validation_failed');
      if (
        (/SessionId$/.test(key) ||
          ['sessionId', 'workspaceFileScopeId', 'agentId'].includes(key)) &&
        entry !== undefined &&
        entry !== null
      )
        await owns(member, entry);
      if (/SessionIds$/.test(key) || key === 'sessionIds') {
        if (!Array.isArray(entry)) fail('common.validation_failed');
        for (const id of entry) await owns(member, id);
      }
      if ((key === 'id' || key === 'sessionId') && value.kind === 'session')
        await owns(member, entry);
      await checkArguments(member, entry, depth + 1);
    }
  }
  const envelope = (input) => {
    if (
      !input ||
      typeof input !== 'object' ||
      Array.isArray(input) ||
      Object.keys(input).sort().join(',') !== 'channel,endpoint,payload' ||
      input.channel !== '/api' ||
      typeof input.endpoint !== 'string' ||
      !/^(?:\$events(?:\/result)?|[A-Za-z][A-Za-z0-9_-]*\/[A-Za-z][A-Za-z0-9_-]*)$/.test(
        input.endpoint,
      ) ||
      !input.payload ||
      typeof input.payload !== 'object'
    )
      fail('common.validation_failed');
    return input;
  };
  async function prepare(row, input, stream) {
    envelope(input);
    await check(row.member);
    const endpoint = input.endpoint;
    if (mutations.has(endpoint)) fail('common.forbidden');
    if (endpoint === '$events') {
      if (!stream) fail('common.validation_failed');
      return;
    }
    if (endpoint === '$events/result') {
      if (stream) fail('common.validation_failed');
      const delivered = row.events.get(input.payload.args?.eventId);
      if (!delivered || delivered.clientId !== input.payload.args?.clientId)
        fail('common.forbidden');
      await owns(row.member, delivered.agentId);
      await check(row.member);
      return;
    }
    if (endpoint === 'session/create') {
      if (
        stream ||
        !input.payload.args?.request ||
        Object.keys(input.payload.args.request).some(
          (key) => !['sessionId', 'workspaceId', 'agentPreset'].includes(key),
        )
      )
        fail('common.validation_failed');
      const { sessionId, agentPreset } = input.payload.args.request;
      if (
        agentPreset !== undefined &&
        (typeof agentPreset !== 'string' || !agentPreset)
      )
        fail('common.validation_failed');
      if (sessionId !== undefined) await owns(row.member, sessionId);
      return;
    }
    if (
      [
        'workspace/initializeDefault',
        'workspace/follow',
        messageSessionsEndpoint,
        'aurigaDedicated/hostStatus',
      ].includes(endpoint)
    ) {
      if (
        stream !== (endpoint === 'workspace/follow') ||
        !input.payload.args ||
        Object.keys(input.payload.args).length !== 0
      )
        fail('common.validation_failed');
      return;
    }
    if (endpoint === 'aurigaDedicated/remoteTasks') {
      if (stream || (!options.messaging && !options.system))
        fail('common.unavailable');
      const args = input.payload.args;
      if (
        !args ||
        typeof args.sessionId !== 'string' ||
        !['list', 'cancel'].includes(args.action)
      )
        fail('common.validation_failed');
      await owns(row.member, args.sessionId);
      await runtime.authorize(
        row.member,
        args.action === 'cancel' ? 'session/cancel' : 'session/page',
        args.sessionId,
      );
      return;
    }
    if (endpoint === messageSettingsEndpoint) {
      if (stream || !options.messaging) fail('common.unavailable');
      const args = input.payload.args;
      if (
        !args ||
        Array.isArray(args) ||
        typeof args !== 'object' ||
        Object.keys(args).some(
          (key) => !['sessionId', 'enabled', 'receiveConsent'].includes(key),
        ) ||
        (args.enabled === true
          ? args.receiveConsent !== 'remote-agent-v1'
          : Object.hasOwn(args, 'receiveConsent')) ||
        (Object.hasOwn(args, 'enabled') && typeof args.enabled !== 'boolean')
      )
        fail('common.validation_failed');
      await owns(row.member, args.sessionId);
      return;
    }
    if (endpoint === messagePreferencesEndpoint) {
      if (stream || !networkPreferences) fail('common.unavailable');
      const args = input.payload.args;
      const keys = Object.keys(args ?? {})
        .sort()
        .join(',');
      if (
        !args ||
        typeof args !== 'object' ||
        Array.isArray(args) ||
        ![
          '',
          'preferences,revision',
          'preferences,receiveConsent,revision',
        ].includes(keys)
      )
        fail('common.validation_failed');
      return;
    }
    if (
      [
        'session/fork',
        'session/clone',
        'session/import',
        'session/restore',
      ].includes(endpoint)
    )
      fail('common.forbidden');
    // Host controllers register local descriptors; `remotes` describes Client
    // receivers. The public Gateway also recognizes SRC-declared controllers.
    if (
      typeof ctx.typertGateway?.claimsEndpoint !== 'function' ||
      !ctx.typertGateway.claimsEndpoint(endpoint)
    )
      fail('common.forbidden');
    await checkArguments(row.member, input.payload.args);
    const serialized = canonical(input.payload.args);
    if (
      endpoint.startsWith('session/') &&
      ![
        'session/list',
        'session/search',
        'session/control',
        'session/modelCatalog',
        'session/canOpenWorkspacePath',
      ].includes(endpoint) &&
      !/"(?:sessionId|agentId|[A-Za-z]+SessionId)":/.test(serialized)
    )
      fail('common.forbidden');
    await check(row.member);
  }
  async function call(row, input, signal) {
    await prepare(row, input, false);
    signal.throwIfAborted();
    const { messaging, system } = options;
    let result;
    if (input.endpoint === 'session/create') {
      const { workspaceId, agentPreset } = input.payload.args.request;
      const workspace = await defaultWorkspace();
      if (workspaceId !== undefined && workspaceId !== workspace.id)
        fail('shared.binding_mismatch');
      const preset = await ctx.agentPresets.resolve(agentPreset);
      if (preset.broken) fail('common.unavailable');
      const created = await runtime.create(row.member, ports.sessions, {
        agentPreset: preset.id,
      });
      await workspace.attachSession(created.sessionId);
      if (messaging) {
        void messaging.register(created).catch((error) => {
          ctx.logger?.warn?.('Auriga dedicated message registration failed', {
            code: error?.code ?? 'common.unavailable',
          });
        });
      }
      result = { ok: true, value: { sessionId: created.sessionId } };
    } else if (input.endpoint === 'workspace/initializeDefault') {
      const workspace = await restoreWorkspace(row, signal);
      result = {
        ok: true,
        value: { workspace: await workspaceView(row.member, workspace) },
      };
    } else if (input.endpoint === 'aurigaDedicated/hostStatus') {
      result = {
        ok: true,
        value: {
          subject: binding.memberId,
          messagingConfigured: !!messaging,
          messagingReady:
            system?.isReceiveReady() ?? messaging?.isReceiveReady() ?? false,
          ...(system
            ? {
                role: system.role,
                systemAddress: system.systemAddress,
                receivePreferenceRevision: await system.appliedRevision(),
              }
            : {}),
        },
      };
    } else if (input.endpoint === messagePreferencesEndpoint) {
      const args = input.payload.args;
      try {
        const value = await dedicatedNetworkPreferences(
          networkPreferences,
          args,
        );
        if (Object.keys(args).length) system?.settingsChanged();
        result = { ok: true, value };
      } catch (error) {
        if (error.message === 'invalidSettings')
          fail('common.validation_failed');
        if (error.message === 'networkPreferencesConflict')
          fail('common.conflict');
        throw error;
      }
    } else if (input.endpoint === messageSessionsEndpoint) {
      if (!messaging) fail('common.unavailable');
      const sessions = await ownedSessions(row, signal);
      if (!sessions.ok) fail('common.unavailable');
      result = {
        ok: true,
        value: sessions.value.items.map(({ sessionId, title }, index) => ({
          sessionId,
          label: title?.trim() || `会话 ${index + 1}`,
        })),
      };
    } else if (input.endpoint === 'aurigaDedicated/remoteTasks') {
      const args = input.payload.args;
      const value = system
        ? await system.remoteTasks(args)
        : await remoteTasks(messaging, args.sessionId, args);
      await owns(row.member, args.sessionId);
      result = { ok: true, value };
    } else if (input.endpoint === messageSettingsEndpoint) {
      const { sessionId, enabled } = input.payload.args;
      const current = await runtime.authorize(
        row.member,
        'session/page',
        sessionId,
      );
      let value;
      try {
        value =
          enabled === undefined
            ? await messaging.status(current)
            : await messaging.setReceive(current, enabled);
      } catch (error) {
        const code = /^(common|shared|network)\.[a-z_]{1,40}$/.test(error?.code)
          ? error.code
          : 'common.unavailable';
        console.warn('Auriga dedicated message settings unavailable', {
          code,
          stage: error?.messageStage ?? 'settings',
        });
        throw error;
      }
      await owns(row.member, sessionId);
      result = { ok: true, value };
    } else if (input.endpoint === 'session/list') {
      result = await ownedSessions(row, signal, input.payload);
    } else
      result = await ctx.typertGateway.dispatchRpc(
        input.endpoint,
        input.payload,
        signal,
        row.native,
      );
    if (input.endpoint === '$events/result' && result.ok)
      row.events.delete(input.payload.args.eventId);
    if (result.ok && input.endpoint === 'session/search') {
      if (!Array.isArray(result.value?.items)) fail('common.unavailable');
      const items = [];
      for (const item of result.value.items)
        if (await visible(row.member, item.sessionId)) items.push(item);
      result = { ...result, value: { ...result.value, items } };
    }
    await check(row.member);
    signal.throwIfAborted();
    return result;
  }
  async function open(row, input, signal) {
    await prepare(row, input, true);
    const workspace =
      input.endpoint === 'workspace/follow'
        ? await restoreWorkspace(row, signal)
        : undefined;
    signal.throwIfAborted();
    const source = await ctx.typertGateway.wireStream.open(
      input.endpoint,
      input.payload,
      undefined,
      row.native,
      signal,
    );
    async function* filtered() {
      let clientId;
      let lastWorkspace;
      const delivered = new Set();
      try {
        for await (let frame of source) {
          await check(row.member);
          signal.throwIfAborted();
          if (workspace) {
            const registry = ctx.workspaceRegistry;
            const current = registry.get(workspace.id);
            if (!current || current.path !== workspacePath)
              fail('shared.revoked');
            const view = await workspaceView(row.member, current);
            const sessionIds = new Set(view.sessionIds);
            const value = {
              items: [view],
              archivedSessionIds: registry.archivedSessionIds.filter((id) =>
                sessionIds.has(id),
              ),
              pinnedSessionIds: registry.pinnedSessionIds.filter((id) =>
                sessionIds.has(id),
              ),
            };
            const snapshot = canonical(value);
            if (snapshot !== lastWorkspace) {
              await check(row.member);
              signal.throwIfAborted();
              yield { type: lastWorkspace ? 'replace' : 'baseline', value };
              lastWorkspace = snapshot;
            }
            continue;
          }
          if (input.endpoint === 'session/control') {
            if (frame.type === 'baseline') {
              const projections = {};
              for (const [id, value] of Object.entries(frame.value.projections))
                if (await visible(row.member, id)) projections[id] = value;
              frame = { ...frame, value: { ...frame.value, projections } };
            } else if (frame.type === 'projection') {
              if (!(await visible(row.member, frame.sessionId))) continue;
            } else fail('common.unavailable');
          } else if (input.endpoint === '$events') {
            if (frame.type === 'ready') clientId = frame.clientId;
            if (frame.type === 'waterfall') {
              if (!(await visible(row.member, frame.agentId))) continue;
              if (typeof clientId !== 'string' || row.events.size >= 1024)
                fail('common.unavailable');
              row.events.set(frame.eventId, {
                clientId,
                agentId: frame.agentId,
              });
              delivered.add(frame.eventId);
            }
            if (frame.type === 'cancel') {
              row.events.delete(frame.eventId);
              delivered.delete(frame.eventId);
            }
            if (frame.type === 'emit') {
              try {
                await checkArguments(row.member, frame.args);
              } catch (error) {
                if (
                  ['common.not_found', 'shared.binding_mismatch'].includes(
                    error.code,
                  )
                )
                  continue;
                throw error;
              }
            }
          }
          await check(row.member);
          signal.throwIfAborted();
          yield frame;
        }
      } finally {
        for (const id of delivered)
          if (row.events.get(id)?.clientId === clientId) row.events.delete(id);
      }
    }
    return filtered();
  }
  return {
    admit,
    call,
    open,
    check: (row) => check(row.member),
    async close() {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      await Promise.allSettled(
        [...records.entries()].map(([key, row]) => retire(key, row)),
      );
    },
  };
}
