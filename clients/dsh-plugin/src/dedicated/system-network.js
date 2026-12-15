// @ts-nocheck
import { bindDedicatedCreate } from '../network/host/native/dedicated-create.js';
import { bindSystemInitialization } from '../network/system-initialization.js';
import { join } from 'node:path';
import { implementation } from '../managed/file-connection.js';
import { openConnectionRuntime } from '../network/connection-runtime.js';
import { memberWorkspace } from '../shared/member-files.js';
import { fail } from '../shared/protocol.js';
import { executionSession } from '../shared/task-context.js';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

// This adapter runs only inside the dedicated Host. Workspace must acknowledge a
// first-contact session before it can be created, receive prompts or use a tool.
export function systemHost(ctx, { binding, ports, runtime, check, resources }) {
  function inject(names, attach) {
    return ctx.inject(names, (child) => {
      const native = child.sessionController;
      const create = async (input, beforeCreate) => {
        if (
          input.cwd !== memberWorkspace(binding) ||
          !uuid.test(input.sessionId)
        )
          fail('shared.binding_mismatch');
        const platformSessionId = check().runtimeSession;
        await resources.verify();
        const { authGeneration } = await ports.resolve(
          binding,
          platformSessionId,
        );
        check();
        await ports.register(
          {
            ...binding,
            sessionId: input.sessionId,
            platformSessionId,
            authGeneration,
          },
          null,
        );
        await owns(input.sessionId);

        // The registration ACK and ownership lookup may outlive a signed
        // permit, an enabled receive preference or the current connection.
        if (beforeCreate) await beforeCreate();
        if (check().runtimeSession !== platformSessionId)
          fail('shared.revoked');
        return native.create(input);
      };
      const controller = new Proxy(native, {
        get(target, key) {
          if (key === 'create') return (input) => create(input);
          if (key === 'prompt')
            return async (input, signal) => {
              await owns(input.sessionId);
              return target.prompt(input, signal);
            };
          const value = Reflect.get(target, key);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      bindDedicatedCreate(controller, create);
      async function owns(id) {
        const current = await runtime.session(id);
        if (current.platformSessionId !== check().runtimeSession)
          fail('shared.revoked');
      }
      const tools = {
        register(definition) {
          return child.tools.register({
            ...definition,
            async execute(args, execution) {
              await owns(executionSession(child, execution));
              return definition.execute(args, execution);
            },
          });
        },
      };
      return attach(
        new Proxy(child, {
          get(target, key) {
            if (key === 'tools') return tools;
            if (key === 'sessionController') return controller;
            return Reflect.get(target, key);
          },
        }),
      );
    });
  }
  return new Proxy(ctx, {
    get: (target, key) =>
      key === 'inject' ? inject : Reflect.get(target, key),
  });
}

export function systemNetwork(
  ctx,
  { binding, address, bridge, trust, preferences, ports, runtime, resources },
) {
  const local = Symbol('headquarters operator');
  const abort = new AbortController(),
    signal = abort.signal;
  let lease, refreshing, connection, connecting;
  let revision = 0,
    published = -1;
  function check() {
    signal.throwIfAborted();
    if (!lease || lease.expiresAt * 1000 <= Date.now()) fail('shared.expired');
    return lease;
  }
  async function refresh(confirmBootstrap = '') {
    const pending = revision;
    const { preferences: card } = await preferences.load();
    // Local execution settings (workspace, model, preset and receive policy) never enter the directory.
    const directoryProfile = Object.fromEntries(
      [
        'displayName',
        'publicId',
        'department',
        'clientLabel',
        'description',
      ].map((k) => [k, card[k]]),
    );
    const next = await bridge.call(
      'acquireSystemNetworkLease',
      {
        binding,
        directoryProfile,
        ...(confirmBootstrap ? { confirmBootstrap } : {}),
      },
      signal,
    );
    signal.throwIfAborted();
    if (
      !preferences ||
      !trust ||
      next?.role !== 'headquarters' ||
      next.role !== address.role ||
      !uuid.test(next.endpointId) ||
      !uuid.test(next.runtimeSession) ||
      next.realm !== trust.realm ||
      !/^[1-9][0-9]{0,19}$/.test(next.node) ||
      !/^[1-9][0-9]{0,19}$/.test(next.realm) ||
      address.systemAddress !==
        'aur1:' +
          BigInt(next.realm).toString(16) +
          '.' +
          BigInt(next.node).toString(16) +
          '.0' ||
      !next.accessToken ||
      (confirmBootstrap
        ? next.bootstrapId !== ''
        : next.bootstrapId !== '' && !uuid.test(next.bootstrapId)) ||
      !Number.isSafeInteger(next.expiresAt) ||
      next.expiresAt * 1000 <= Date.now() + 180000 ||
      !next.platformOrigin?.startsWith('https://') ||
      new URL(next.platformOrigin).origin !== next.platformOrigin ||
      (lease &&
        [
          'role',
          'realm',
          'node',
          'endpointId',
          'runtimeSession',
          'platformOrigin',
        ].some((k) => lease[k] !== next[k]))
    )
      fail('shared.binding_mismatch');
    lease = next;
    published = pending;
  }
  async function credentials(active) {
    active.throwIfAborted();
    if (
      !lease ||
      published !== revision ||
      lease.expiresAt * 1000 <= Date.now() + 180000
    ) {
      refreshing ??= refresh().finally(() => {
        refreshing = undefined;
      });
      await refreshing;
    }
    active.throwIfAborted();
    const current = check();
    return {
      accessToken: current.accessToken,
      tenant: binding.tenantId,
      owner: binding.memberId,
      endpoint: current.endpointId,
    };
  }
  async function workspace() {
    const path = memberWorkspace(binding);
    const registry = ctx.workspaceRegistry;
    const item =
      (await registry.resolveByPath(path)) ??
      (await registry.create(path, '默认工作区'));
    if (!item?.id || item.path !== path) fail('shared.binding_mismatch');
    return item.id;
  }
  async function start() {
    await credentials(signal);
    if (connection?.status.available) return;
    const { core } = await implementation();
    const { realm, platformOrigin } = check();
    const provider = core.createSystemProvider({
      config: {
        platformOrigin,
        issuer: platformOrigin,
        providerId: 'system',
        clientId: 'auriga-system-network',
        network: {
          realm,
          roots: trust.roots,
          wssUrl: platformOrigin.replace('https:', 'wss:') + '/net/v1/ws',
        },
      },
      getEndpoint: credentials,
    });
    const prepared = await provider.prepare({ signal });
    const register = prepared.register;
    prepared.register = async (active) => {
      const result = await register(active);
      if (result.systemAddress !== address.systemAddress)
        fail('shared.binding_mismatch');
      bindSystemInitialization(
        result,
        check(),
        binding.tenantId,
        async (id) => {
          if (id !== check().bootstrapId) fail('shared.revoked');
          await refresh(id);
        },
      );
      return result;
    };
    connection = await openConnectionRuntime({
      kind: 'device-connection',
      hostedSystem: true,
      prepared,
      signal,
      ctx: systemHost(ctx, { binding, ports, runtime, check, resources }),
      directory: join(ctx.profileContext.dir, 'auriga-system-network'),
      authorizeLocal: async (context) => context === local,
      async networkPreferences() {
        const {
          preferences: settings,
          receiveRevision,
          consentSince,
        } = await preferences.load();
        check();
        return {
          ...settings,
          model: '',
          receiveRevision,
          consentSince,
          workspace: settings.receiveMessages ? await workspace() : '',
        };
      },
    });
    await connection.start();
  }
  return {
    role: address.role,
    get systemAddress() {
      return address.systemAddress;
    },
    isReceiveReady: () =>
      connection?.status.connected === true &&
      connection.diagnostics.messaging.available === true,
    settingsChanged() {
      revision++;
    },
    async remoteTasks(input) {
      check();
      if (!connection?.status.connected)
        throw new Error('network.unauthorized');
      const result = await connection.messagingUI(local).remoteTasks(input);
      check();
      return result;
    },
    async appliedRevision() {
      if (!connection?.status.connected) return null;
      const view = await connection
        .messagingUI(local)
        .snapshot()
        .catch(() => null);
      return view?.receivePreferenceRevision ?? null;
    },
    async tick() {
      if (signal.aborted) return;
      connecting ??= start()
        .catch(async () => {
          await connection?.close('unavailable');
          connection = undefined;
          // A confirmation response may have been lost. Re-read authority, never reuse a challenge.
          lease = undefined;
          if (!signal.aborted)
            ctx.logger?.warn?.(
              'Auriga headquarters system network unavailable',
            );
        })
        .finally(() => {
          connecting = undefined;
        });
      return connecting;
    },
    async close() {
      abort.abort();
      await connecting;
      await connection?.close('stopped');
      lease = undefined;
    },
  };
}
