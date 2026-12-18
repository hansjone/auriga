import { qrPath } from './uac/qr.js';
import { bindLocalUacProof } from './uac/platform-proof.js';
import { networkInstallation } from '../network/installation.js';
import { createNetworkLifecycle } from '../network/lifecycle.js';
import { createBrokerNetworkProvider } from '../network/broker-provider.js';
import { createControlInstallation } from '../network/trust/installation-control.js';
import { createMailAgents } from './mail-agents.js';
import { createHostContexts } from './host-contexts.js';
import { createTeam } from './team.js';
import { createNativeModelLifecycle } from '../ai/native-credentials.js';
import { randomBytes, createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { readFileSync, lstatSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createNetworkPreferences } from '../settings/network-preferences.js';
import { setImmediate as defer } from 'node:timers';
import { createVault } from './vault.js';
import { revokeLegacyCredentials } from './legacy-revocation.js';
import { createBroker } from './broker.js';
import {
  BrokerStartupError,
  diagnosticStatus,
  localFailureDiagnostic,
} from './diagnostic.js';
import {
  createConnectionDiagnostics,
  elapsedMs,
  handoffReasons,
  shellStates,
} from './diagnostic-events.js';
import {
  brokerConnectFailureReason,
  connectPackagedBroker,
  reportBrokerConnect,
} from './broker-package.js';
import { createEnterpriseAuth } from './enterprise.js';
import { createEnterpriseEnvironment } from './enterprise-environment.js';
import {
  memberName,
  memberAvatar,
  memberProfileBinding,
} from './member-profile.js';
import {
  connectionReason,
  DIAGNOSTIC_PATH,
  readDeviceLedger,
} from '../network/base-tools.js';

/** @param {string} code */
const refuse = (code = 'common.unavailable') => {
  throw Object.assign(new Error(code), { code });
};

/** Platform identity is inherited. Local owner admission never depends on IAM.
 * The encrypted legacy vault is used only for local state; old platform material
 * cannot be replayed. No import operation exists, so migration safely requires
 * a fresh shell login and removes only old authentication fields.
 * @param {{config:any,directory:string,ctx:any,connection?:any,enterpriseConfig?:()=>any,expectedIdentity?:{tenantId:string,ownerId:string},signal?:AbortSignal,authorizeLocal?:(context:any)=>Promise<boolean>,localUac?:any,takeLocalUacEnvironment?:()=>()=>void,desktop?:()=>any,desktopStarting?:()=>boolean}} options */
export async function createConnectRuntime({
  config,
  directory,
  ctx,
  connection,
  enterpriseConfig,
  expectedIdentity,
  signal,
  authorizeLocal,
  localUac,
  takeLocalUacEnvironment,
  desktop,
  desktopStarting,
}) {
  config = Object.freeze({
    ...config,
    ...(config.network ? { network: networkInstallation(config.network) } : {}),
  });
  const vault = await createVault(directory);
  const savedAuthentication = vault.snapshot();
  const legacy =
    !!savedAuthentication.credential ||
    !!savedAuthentication.endpoint ||
    (savedAuthentication.revocations?.length ?? 0) > 0 ||
    (savedAuthentication.legacyRevocations?.length ?? 0) > 0;
  if (legacy) {
    const pending = await revokeLegacyCredentials(savedAuthentication, config);
    await vault.update((s) => {
      s.credential = null;
      s.revocations = [];
      s.endpoint = null;
      s.legacyRevocations = pending;
    });
  }
  const requests = new WeakSet();
  const csrf = randomBytes(32).toString('base64url');
  /** @type {Set<()=>Promise<void>>} */ const listeners = new Set();
  /** @type {Set<(identity:any)=>Promise<void>>} */ const gates = new Set();

  /** @type {any} */ let principal;
  /** Resident account projection for UI; survives ops fences until logout. */
  /** @type {any} */ let presentation;
  /** @type {{displayName?:string,avatarUrl?:string}|undefined} */ let memberProfile;
  let profileRetryAt = 0;
  let profileFailures = 0;
  /** @type {object|undefined} */ let profileRead;
  /** @type {{reachable:boolean,lastSuccessAt:string}|undefined} */ let probeEvidence;
  const diagnostics = createConnectionDiagnostics();
  let linkHealth = 'unverified';
  /** @param {string} next */
  function observeLink(next) {
    if (next === linkHealth) return;
    diagnostics.record('INFO', 'runtime', 'link_health', {
      from_connectivity: linkHealth,
      connectivity: next,
      state: next,
    });
    linkHealth = next;
  }
  /** @type {ReturnType<typeof createHostContexts>|undefined} */ let contexts;
  /** @type {ReturnType<typeof createHostContexts>|undefined} */ let enterpriseContexts;
  /** @type {ReturnType<typeof createTeam>|undefined} */ let team;
  /** @type {Awaited<ReturnType<typeof createVault>>|undefined} */ let teamVault;
  /** @type {ReturnType<typeof createVault>|undefined} */ let openingTeamVault;
  /** @type {ReturnType<typeof createTeam>|undefined} */ let startingTeam;
  /** @type {Awaited<ReturnType<typeof createVault>>|undefined} */ let startingVault;
  /** @type {Promise<any>|undefined} */ let closing;
  /** @type {Set<Promise<void>>} */ const storageDrains = new Set();
  function closeStorage(
    /** @type {Awaited<ReturnType<typeof createVault>>|undefined} */ saved,
  ) {
    if (!saved) return;
    const drain = saved.close();
    storageDrains.add(drain);
    void drain.finally(() => storageDrains.delete(drain));
    return drain;
  }
  let teamGeneration = 0,
    communication = 'idle';
  /** @type {Promise<void>|undefined} */ let teamStarting;
  /** @type {ReturnType<typeof setTimeout>|undefined} */ let teamRetry;
  let teamRetryDelay = 5000;
  let publishing = Promise.resolve();
  let isolationPending = false;
  let key = '',
    closed = false;
  /** @type {ReturnType<typeof createEnterpriseAuth>|undefined} */ let enterprise;
  /** @type {ReturnType<typeof createEnterpriseEnvironment>|undefined} */ let environment;
  /** @type {ReturnType<typeof createNativeModelLifecycle>|undefined} */ let models;
  /** @type {ReturnType<typeof createNetworkLifecycle>|undefined} */ let network;
  /** @type {ReturnType<typeof createMailAgents>|undefined} */ let mailAgents;
  const startup = performance.now();
  const installed =
    connection ??
    (await connectPackagedBroker({ config, dataHome: directory }).catch(
      (error) => {
        reportBrokerConnect(brokerConnectFailureReason(error));
        const { stage, reason } = BrokerStartupError.classify(
          'attach_ipc',
          error,
        );
        diagnostics.record('WARN', 'broker', stage, {
          state: 'unavailable',
          reason,
          duration_ms: elapsedMs(startup),
        });
        return undefined;
      },
    ));
  /** @type {any} */ let latestShell;
  /** @type {{current:(()=>any)|null}} */ const shellNow = { current: null };
  const broker = await createBroker({
    signal,
    ipc: installed?.ipc,
    operations: installed?.operations,
    diagnostics,
    validate: installed?.validate ?? (() => refuse()),
    stateFactory: installed?.stateFactory,
    checkBusinessAccess() {
      if (desktopStarting?.()) return refuse('common.unavailable');
      if (desktop?.()?.status().required)
        return refuse('desktop.update_required');
    },
    onInvalidate(event) {
      if (event?.kind === 'unavailable' && shellNow.current)
        observeLink('unavailable');
      // Fence operations immediately. A transport/lease outage does not revoke
      // an issued model key: the model backend remains its authorization gate.
      // Metadata describes the NEXT authority; current() is still the old view.
      const keepModels = Boolean(
        event?.authorization &&
        (event.kind === 'unavailable' ||
          (event.kind === 'transition' &&
            !event.epochChanged &&
            event.previousAuthorization === event.authorization &&
            ['authenticated', 'unreachable'].includes(event.state))),
      );
      principal = undefined;
      if (
        !event?.authorization ||
        event.epochChanged ||
        (event.kind === 'transition' &&
          event.previousAuthorization !== event.authorization)
      )
        resetTeamRetry();
      retireBoundSessions({ keepModels });
      if (keepModels && event.state !== 'authenticated') models?.suspend();
      defer(() => {
        if (closed) return;
        const s = shellNow.current?.() ?? latestShell;
        if (
          presentation &&
          (!s ||
            ['authenticated', 'unreachable', 'authenticating'].includes(
              s.state,
            ))
        ) {
          // No credential issuance while the shell authority is unreachable.
          for (const listener of listeners)
            void Promise.resolve()
              .then(listener)
              .catch(() => {});
          return;
        }
        presentation = undefined;
        memberProfile = undefined;
        probeEvidence = undefined;
        for (const listener of listeners)
          void Promise.resolve()
            .then(listener)
            .catch(() => {});
      });
    },
    onChange(snapshot) {
      latestShell = snapshot;
      if (!snapshot || snapshot.state === 'unreachable')
        observeLink('unavailable');
      else if (
        linkHealth === 'unavailable' ||
        snapshot.state !== 'authenticated'
      )
        observeLink('unverified');
      if (
        snapshot &&
        ['signed_out', 'reauth_required', 'revoked'].includes(snapshot.state)
      ) {
        // Explicit authority denial must clear even after a missing snapshot.
        models?.syncAuthority(null);
        network?.logout();
        key = '';
        principal = undefined;
        presentation = undefined;
        memberProfile = undefined;
        probeEvidence = undefined;
        for (const listener of listeners)
          void Promise.resolve()
            .then(listener)
            .catch(() => {});
        return;
      }
      if (presentation && snapshot && snapshot.state !== 'authenticated') {
        if (snapshot.state === 'unreachable') {
          models?.suspend();
          for (const listener of listeners)
            void Promise.resolve()
              .then(listener)
              .catch(() => {});
          return;
        }
        if (snapshot.state === 'authenticating') {
          for (const listener of listeners)
            void Promise.resolve()
              .then(listener)
              .catch(() => {});
          return;
        }
      } else if (!snapshot && presentation) {
        for (const listener of listeners)
          void Promise.resolve()
            .then(listener)
            .catch(() => {});
        return;
      }
      const candidate =
        snapshot?.state === 'authenticated' ? snapshot.identity : undefined;
      const next =
        candidate &&
        (!expectedIdentity ||
          (candidate.tenantId === expectedIdentity.tenantId &&
            candidate.memberId === expectedIdentity.ownerId))
          ? candidate
          : undefined;
      const fingerprint = next
        ? JSON.stringify([snapshot.shellEpoch, snapshot.revision, next])
        : '';
      if (key === fingerprint) return;
      key = fingerprint;
      if (
        !next ||
        !presentation ||
        next.memberId !== presentation.ownerId ||
        next.tenantId !== presentation.tenantId ||
        next.deviceId !== presentation.clientId ||
        next.providerId !== presentation.providerId
      ) {
        presentation = undefined;
        memberProfile = undefined;
      }
      profileRetryAt = 0;
      profileFailures = 0;
      profileRead = undefined;
      isolationPending = true;
      const expected = fingerprint;
      publishing = publishing
        .catch(() => {})
        .then(async () => {
          const view = next
            ? {
                tenantId: next.tenantId,
                ownerId: next.memberId,
                hostId: next.deviceId,
              }
            : undefined;
          for (const gate of gates) await gate(view);
          if (closed || expected !== key) return;
          principal = next
            ? Object.freeze({
                tenantId: next.tenantId,
                ownerId: next.memberId,
                clientId: next.deviceId,
                providerId: next.providerId,
                empNo: next.empNo,
              })
            : undefined;
          presentation = principal;
          isolationPending = false;
          if (principal) {
            models?.syncAuthority(broker.state.authorization?.() ?? null);
            network?.login();
            void beginTeam();
            if (contexts) void refreshProfile(expected);
          } else {
            models?.logout();
            network?.logout();
          }
          for (const listener of listeners)
            void Promise.resolve()
              .then(listener)
              .catch(() => {});
        })
        .catch(() => {
          principal = undefined;
          isolationPending = true;
        });
    },
  });
  if (installed && (installed.stateFactory || broker.state.ipcReady?.()))
    diagnostics.record('INFO', 'runtime', 'broker_ready', {
      state: 'connected',
      duration_ms: elapsedMs(startup),
    });
  /** @param {{keepModels:boolean}} opts */
  function retireBoundSessions({ keepModels }) {
    mailAgents?.revoke();
    if (!keepModels) models?.logout();
    // Model-key continuity does not extend network/operation authority.
    network?.logout();
    key = '';
    contexts?.invalidate();
    enterpriseContexts?.invalidate();
    teamGeneration++;
    startingTeam?.close();
    void closeStorage(startingVault);
    team?.close();
    team = undefined;
    void closeStorage(teamVault);
    teamVault = undefined;
    communication = 'idle';
  }
  /** @param {{keepPresentation:boolean}} opts */
  function clearResidentAuth({ keepPresentation }) {
    principal = undefined;
    if (!keepPresentation) {
      presentation = undefined;
      memberProfile = undefined;
      probeEvidence = undefined;
    }
    resetTeamRetry();
    retireBoundSessions({ keepModels: false });
    for (const listener of listeners)
      void Promise.resolve()
        .then(listener)
        .catch(() => {});
  }
  shellNow.current = () => broker.state.current();
  const stopLocalProof = installed?.ipc
    ? bindLocalUacProof({ identity: localUac, broker, diagnostics })
    : Object.assign(() => {}, { flush: async () => {} });
  models = createNativeModelLifecycle({ broker });
  if (principal)
    void models.syncAuthority(broker.state.authorization?.() ?? null);
  const recoveringPlatform = (/** @type {any} */ s) =>
    Boolean(presentation && (!s || s.state === 'unreachable'));
  // Ops/admission identity only while authenticated after isolation gates.
  // Presentation stays resident across retainable non-logout projections.
  const identity = () =>
    broker.state.current()?.state === 'authenticated' ? principal : undefined;
  const presentationIdentity = () => {
    if (!presentation) return undefined;
    const s = broker.state.current();
    if (
      s &&
      !['authenticated', 'unreachable', 'authenticating'].includes(s.state)
    )
      return undefined;
    return presentation;
  };
  // Fence by verified member/device identity, not the rotating shell authorization
  // UUID. Token self-heal remints authorization and must not bust the marketplace
  // cache or force a full catalog prefetch.
  const catalogGeneration = () => {
    const who = presentationIdentity();
    if (!who) return undefined;
    return createHash('sha256')
      .update('auriga-desktop-catalog-identity:')
      .update(
        JSON.stringify([
          who.tenantId,
          who.ownerId,
          who.clientId,
          who.providerId,
        ]),
      )
      .digest('hex');
  };
  contexts = createHostContexts({ broker, identity, ctx });
  // A native desktop session uses the current platform login for each new tool.
  // Keep these handles separate from the existing Team and network sessions.
  const taskContexts = createHostContexts({
    broker,
    identity,
    ctx,
    pinSessionOwner: !!expectedIdentity,
  });
  enterpriseContexts = taskContexts;
  const sessionContexts = contexts;
  const controlInstallation = createControlInstallation({
    config,
    directory: join(directory, 'network'),
    getScope: () => {
      const who = identity();
      return (
        who && {
          tenant_id: who.tenantId,
          realm: config.network?.realm,
          target_id: who.clientId,
        }
      );
    },
  });
  const networkProvider =
    config.network || config.platformOrigin?.startsWith('https://')
      ? createBrokerNetworkProvider({
          desktop: !!desktop,
          async migratePreferences(owner) {
            const member = catalogGeneration();
            if (!member || !identity() || closed || isolationPending)
              throw new Error('networkPreferencesUnavailable');
            await createNetworkPreferences(
              join(dirname(directory), 'auriga-settings'),
              () => owner,
            ).migrateDesktop(
              JSON.stringify(['desktop', config.platformOrigin, member]),
            );
          },
          broker,
          contexts,
          issuer: config.issuer ?? config.platformOrigin,
          origin: config.platformOrigin,
          installation: config.network,
          loadInstallation: (scope, installation) =>
            config.network
              ? controlInstallation.prepare(scope)
              : createControlInstallation({
                  config: { ...config, network: installation },
                  directory: join(directory, 'network'),
                }).prepare(scope),
        })
      : undefined;
  const remoteAgentOwner = () =>
    desktop && identity() && !closed && !isolationPending
      ? network?.preferenceOwner
      : undefined;
  const networkSettings = createNetworkPreferences(
    join(dirname(directory), 'auriga-settings'),
    remoteAgentOwner,
    !!desktop,
  );
  network = createNetworkLifecycle({
    directory: join(directory, 'network'),
    ...(desktop
      ? {
          async networkPreferences() {
            // A pending login is not a user opt-out. Never submit a disabled
            // receive_set from a transiently unavailable account or node.
            const owner = remoteAgentOwner();
            if (!owner) throw new Error('networkPreferencesUnavailable');
            const { preferences, receiveRevision, consentSince } =
              await networkSettings.load();
            if (owner !== remoteAgentOwner())
              throw new Error('networkPreferencesUnavailable');
            return { ...preferences, receiveRevision, consentSince };
          },
        }
      : {
          async acceptsNewConversations() {
            return (await networkSettings.load()).legacyAcceptNewConversations;
          },
        }),
    ctx,
    installation: config.network,
    offlineControl: controlInstallation,
    defaultProvider: networkProvider,
    getAccess: async () => {
      broker.state.fence();
      return '';
    },
    authorizeLocal: async (context) =>
      !!identity() &&
      (authorizeLocal
        ? await authorizeLocal(context)
        : typeof context === 'object' &&
          context !== null &&
          requests.has(context)),
  });
  if (identity()) network.login();

  async function refreshProfile(/** @type {string} */ expected) {
    const who = identity();
    if (closed || !who || profileRead || Date.now() < profileRetryAt) return;
    const read = {};
    profileRead = read;
    try {
      const check = broker.state.fence();
      const result = await broker.call('profile_read', {});
      check();
      if (closed || expected !== key || who !== identity()) return;
      profileFailures = 0;
      profileRetryAt = Date.now() + 5 * 60_000;
      if (result.body.memberId !== who.ownerId) return;
      const displayName = memberName(result.body.displayName);
      const avatarUrl = memberAvatar(result.body.avatarUrl);
      memberProfile =
        displayName || avatarUrl
          ? {
              ...(displayName ? { displayName } : {}),
              ...(avatarUrl ? { avatarUrl } : {}),
            }
          : undefined;
      for (const listener of listeners)
        void Promise.resolve()
          .then(listener)
          .catch(() => {});
    } catch {
      // Presentation failure cannot change identity authority. Retry the fixed
      // profile operation with bounded backoff, never ask the user to reload.
      if (!closed && expected === key && who === identity()) {
        profileRetryAt =
          Date.now() +
          Math.min(60_000, 5000 * 2 ** Math.min(profileFailures++, 4));
      }
    } finally {
      if (profileRead === read) profileRead = undefined;
    }
  }
  function resetTeamRetry() {
    clearTimeout(teamRetry);
    teamRetry = undefined;
    teamRetryDelay = 5000;
  }
  async function beginTeam() {
    if (
      config.legacyTeam !== true ||
      !contexts ||
      closed ||
      !identity() ||
      team ||
      teamStarting ||
      teamRetry ||
      typeof ctx.tools?.register !== 'function'
    )
      return;
    const expected = teamGeneration,
      who = identity();
    communication = 'connecting';
    const work = (async () => {
      const partition = createHash('sha256')
        .update(
          JSON.stringify([
            who.tenantId,
            who.ownerId,
            who.clientId,
            who.providerId,
          ]),
        )
        .digest('hex');
      openingTeamVault = createVault(join(directory, 'team', partition));
      let saved;
      try {
        saved = await openingTeamVault;
      } catch {
        if (expected === teamGeneration) communication = 'unavailable';
        return;
      } finally {
        openingTeamVault = undefined;
      }
      startingVault = saved;
      let candidate;
      try {
        if (closed || expected !== teamGeneration || !identity()) {
          void closeStorage(saved);
          return;
        }
        const check = broker.state.fence();
        candidate = createTeam({
          broker,
          diagnostics,
          vault: saved,
          ctx,
          getSessionContext: sessionContexts.session,
          getToolContext: sessionContexts.tool,
          finishToolContext: sessionContexts.finish,
          readStream: (id) => runtime.readStream(id),
          assertActive: check,
          label: config.deviceName ?? 'Auriga DSH',
          onState(value) {
            if (expected === teamGeneration)
              communication = value.connected ? 'ready' : 'unavailable';
          },
        });
        startingTeam = candidate;
        await candidate.start();
        check();
        if (closed || expected !== teamGeneration) {
          candidate.close();
          void closeStorage(saved);
          return;
        }
        team = candidate;
        teamVault = saved;
        resetTeamRetry();
        communication = candidate.connected ? 'ready' : 'idle';
      } catch {
        candidate?.close();
        void closeStorage(saved);
        if (expected === teamGeneration) communication = 'unavailable';
      } finally {
        if (startingTeam === candidate) startingTeam = undefined;
        if (startingVault === saved) startingVault = undefined;
      }
    })();
    teamStarting = work;
    try {
      await work;
    } finally {
      teamStarting = undefined;
      if (!closed && identity() && !team) {
        if (expected !== teamGeneration) {
          // The new identity may have been published while the old vault drained.
          void beginTeam();
        } else {
          teamRetry = setTimeout(() => {
            teamRetry = undefined;
            void beginTeam();
          }, teamRetryDelay);
          teamRetry.unref();
          teamRetryDelay = Math.min(teamRetryDelay * 2, 300_000);
        }
      }
    }
  }
  enterprise = createEnterpriseAuth({
    snapshot: broker.state.current,
    binding: broker.state.authorization,
    ownerProof: (id) => taskContexts.ownerProof(id),
    getOwner: (id) => taskContexts.owner(id),
    config:
      enterpriseConfig ??
      (() => {
        const path = join(directory, 'enterprise.json');
        try {
          const stat = lstatSync(path);
          if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65536)
            throw new Error();
          return JSON.parse(readFileSync(path, 'utf8'));
        } catch (error) {
          if (/** @type {any} */ (error).code === 'ENOENT') return {};
          return { allowRawAgentToken: false, outboundAllowedHosts: [] };
        }
      }),
    async credentials(_id, purpose, executionContextId, execution, retained) {
      if (
        executionContextId &&
        !taskContexts.valid(executionContextId) &&
        execution
      )
        executionContextId = (await taskContexts.tool(execution, retained))
          .executionContextId;
      if (!executionContextId || !taskContexts.valid(executionContextId))
        return refuse('common.unauthenticated');
      const result = await broker.credentials(executionContextId, purpose);
      if (!taskContexts.valid(executionContextId))
        return refuse('common.unauthenticated');
      const s = broker.state.current(),
        binding = result.binding;
      if (
        !s?.identity ||
        !binding ||
        ['tenantId', 'memberId', 'deviceId', 'providerId'].some(
          (k) => binding[k] !== s.identity[k],
        ) ||
        Date.parse(binding.expiresAt) <= Date.now() ||
        !Number.isSafeInteger(result.credentialVersion) ||
        result.credentialVersion < 1 ||
        (binding.credentialVersion !== undefined &&
          binding.credentialVersion !== result.credentialVersion) ||
        (s.identity.uacSessionBinding &&
          ['sourceSessionId', 'authGeneration', 'providerId'].some(
            (k) => binding[k] !== s.identity.uacSessionBinding[k],
          ))
      )
        return refuse('common.conflict');
      return { ...result, executionContextId };
    },
    onRevoke(id) {
      void taskContexts.finish(id);
    },
  });
  const environmentBinding = ctx.inject?.(
    ['shellEnv', 'webServer'],
    (/** @type {any} */ child) => {
      if (
        typeof child.shellEnv?.register !== 'function' ||
        typeof child.on !== 'function' ||
        typeof child.effect !== 'function'
      )
        return;
      const toolEnvironment = createEnterpriseEnvironment({
        auth: enterprise,
        getServer: () => child.webServer,
        authorization: broker.state.authorization,
        localUacCredentials: () => localUac?.credentials?.() ?? null,
        retain: (id) => taskContexts.retain(id),
        finishContext: (id) => void taskContexts.finish(id),
        async prepare(execution) {
          try {
            const tool = await taskContexts.tool(execution);
            await team?.activateSession(tool.hostSessionId).catch(() => {});
            return tool.executionContextId;
          } catch {
            return undefined;
          }
        },
      });
      const restoreLocalEnv = takeLocalUacEnvironment?.();
      let unregister;
      try {
        const contributor = toolEnvironment.contributor;
        // On the Linux portal, the image-owned entry supplies the caller's
        // live credentials. Local team helpers must not override them.
        if (
          process.platform === 'linux' &&
          process.env.AURIGA_CLOUD_MEMBER === '1'
        ) {
          const { DSH_TEAM_TASK_CAPABILITY, DSH_TEAM_BASE, DSH_TEAM_HELPERS } =
            contributor.variables;
          unregister = child.shellEnv.register({
            name: contributor.name,
            variables: {
              DSH_TEAM_TASK_CAPABILITY,
              DSH_TEAM_BASE,
              DSH_TEAM_HELPERS,
            },
            resolve(/** @type {any} */ execution) {
              const values = contributor.resolve(execution);
              return {
                DSH_TEAM_TASK_CAPABILITY: values.DSH_TEAM_TASK_CAPABILITY,
                DSH_TEAM_BASE: values.DSH_TEAM_BASE,
                DSH_TEAM_HELPERS: values.DSH_TEAM_HELPERS,
              };
            },
          });
        } else unregister = child.shellEnv.register(contributor);
      } catch (error) {
        restoreLocalEnv?.();
        throw error;
      }
      environment = toolEnvironment;
      child.effect(
        () => () => {
          toolEnvironment.dispose();
          unregister?.();
          restoreLocalEnv?.();
        },
        'auriga: enterprise task lifetime',
      );
      child.on(
        'tools/execute',
        (/** @type {any} */ exec, /** @type {()=>any} */ next) =>
          toolEnvironment.run(exec, next),
      );
      child.on(
        'tools/result',
        (/** @type {any} */ exec, /** @type {any} */ result) =>
          toolEnvironment.finish(exec, result, child.jobs),
      );
    },
  );
  /** @param {{signal?:AbortSignal,check?:()=>void}} [options] */
  async function probeProvider({ signal, check } = {}) {
    const started = performance.now();
    /** @type {(() => void) | undefined} */ let probeFence;
    const stillCurrent = () => {
      if (closed || !probeFence) return false;
      try {
        probeFence();
        return true;
      } catch {
        return false;
      }
    };
    let result;
    try {
      result = await broker.call(
        'provider_diagnostic',
        {},
        {
          onDispatch(fence) {
            // A settings probe may have waited for the same session to recover.
            probeFence = fence;
          },
        },
      );
    } catch (error) {
      signal?.throwIfAborted();
      check?.();
      if (stillCurrent()) {
        const { category, code } = localFailureDiagnostic(error);
        const failure =
          /** @type {{status?:number,correlationId?:string}|null} */ (error);
        const status = diagnosticStatus(failure?.status);
        const health = status ? 'degraded' : 'unavailable';
        observeLink(health);
        if (status)
          probeEvidence = {
            reachable: true,
            lastSuccessAt: new Date().toISOString(),
          };
        diagnostics.record(
          'WARN',
          'runtime',
          'provider_diagnostic',
          {
            state: health,
            reason: category,
            code,
            status,
            correlation_id: failure?.correlationId,
            duration_ms: elapsedMs(started),
          },
          30000,
        );
      }
      throw error;
    }
    check?.();
    signal?.throwIfAborted();
    if (!stillCurrent()) return result;
    const status = diagnosticStatus(result.statusCode);
    const available = result.body?.available;
    const reason =
      !status || status < 200 || status >= 300
        ? 'provider_http_error'
        : typeof available !== 'boolean'
          ? 'provider_invalid_response'
          : !available
            ? 'provider_not_ready'
            : undefined;
    probeEvidence = {
      reachable: true,
      lastSuccessAt: new Date().toISOString(),
    };
    observeLink(reason ? 'degraded' : 'healthy');
    if (reason)
      diagnostics.record(
        'WARN',
        'runtime',
        'provider_diagnostic',
        {
          state: 'degraded',
          reason,
          status,
          duration_ms: elapsedMs(started),
        },
        30000,
      );
    return result;
  }
  const runtime = {
    baseTools: {
      generation: () => key,
      getState: () => ({
        loggedIn: !!identity(),
        verified: !!identity(),
        memberId: identity()?.ownerId,
        displayName: memberProfile?.displayName,
        origin: config.platformOrigin || null,
        reachable: probeEvidence?.reachable ?? null,
        lastSuccessAt: probeEvidence?.lastSuccessAt ?? null,
        network: network.status,
        remoteAvailable: communication === 'ready',
        reason: identity()
          ? 'not_ready'
          : config.platformOrigin
            ? 'unauthorized'
            : 'unconfigured',
      }),
      async readLocal() {
        const who = identity();
        if (!who) return null;
        const check = broker.state.fence();
        // The shell identity supplies only the existing local cache namespace.
        const saved = await readDeviceLedger(join(directory, 'network'), {
          claims: {
            iss: config.issuer ?? config.platformOrigin,
            tid: who.tenantId,
            did: who.clientId,
            memberId: who.ownerId,
          },
        });
        check();
        return saved;
      },
      async probe(
        /** @type {string} */ path,
        /** @type {AbortSignal} */ signal,
      ) {
        signal.throwIfAborted();
        if (path !== DIAGNOSTIC_PATH) return refuse('common.validation_failed');
        const check = broker.state.fence();
        try {
          const result = await probeProvider({ signal, check });
          const available = result.body?.available === true;
          return {
            httpStatus: result.statusCode,
            apiReady: available,
            reason: available ? null : 'unknown',
          };
        } catch (error) {
          signal.throwIfAborted();
          check();
          const status = diagnosticStatus(
            /** @type {{status?:number}} */ (error)?.status,
          );
          if (!status) throw error;
          const reason = connectionReason(error);
          return {
            httpStatus: status,
            apiReady: false,
            reason: reason === 'hq_unreachable' ? 'unknown' : reason,
          };
        }
      },
    },
    config,
    broker,
    get desktop() {
      return desktop?.();
    },
    probeProvider,
    diagnostics() {
      const s = broker.state.current();
      return {
        authState: shellStates.has(s?.state) ? s.state : 'unavailable',
        linkHealth: s ? linkHealth : 'unavailable',
        ...diagnostics.snapshot(),
      };
    },
    reportHandoff(/** @type {string} */ reason) {
      if (closed || !handoffReasons.has(reason)) return;
      const s = broker.state.current();
      diagnostics.record(
        reason === 'exchange_failed' ? 'WARN' : 'INFO',
        'uac',
        'handoff_followup',
        {
          reason,
          state: shellStates.has(s?.state) ? s.state : 'unavailable',
          code: s?.loginError?.code,
          correlation_id: s?.loginError?.correlationId,
        },
        12000,
      );
    },
    enterprise,
    operations: installed?.operations ?? [],
    identity,
    catalogGeneration,
    // Compatibility for resource lifecycle subscriptions, with no credential store.
    vault: {
      snapshot: () => ({
        resourceIsolationPending:
          isolationPending || vault.snapshot().resourceIsolationPending,
      }),
      subscribeResourceIdentity(/** @type {()=>Promise<void>} */ listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      subscribeResourceIdentityGate(
        /** @type {(identity:any)=>Promise<void>} */ gate,
      ) {
        gates.add(gate);
        return () => gates.delete(gate);
      },
    },
    nativeRequest(/** @type {any} */ peer) {
      if (peer?.principal?.kind !== 'owner') return refuse('common.forbidden');
      const req = { headers: {} };
      requests.add(req);
      return req;
    },
    bindNativeRequest(/** @type {any} */ peer, /** @type {any} */ req) {
      if (peer?.principal?.kind !== 'owner') return null;
      requests.add(req);
      return this.resolve(req);
    },
    resolve(/** @type {any} */ req) {
      return requests.has(req) ? identity() : undefined;
    },
    checkCsrf(/** @type {any} */ req) {
      return requests.has(req) && req.headers?.['x-auriga-csrf'] === csrf;
    },
    status(/** @type {any} */ req) {
      const s = broker.state.current(),
        live = requests.has(req) ? identity() : undefined,
        who = requests.has(req) ? presentationIdentity() : undefined,
        recovering = recoveringPlatform(s);
      // Unreachable / reauth / revoked snapshots omit identity; rebuild a
      // presentation binding from the retained principal for resident UI.
      const bindingSource =
        s?.state === 'authenticated'
          ? s
          : who && s
            ? {
                state: 'authenticated',
                shellEpoch: s.shellEpoch,
                revision: s.revision,
                identity: {
                  tenantId: who.tenantId,
                  memberId: who.ownerId,
                  deviceId: who.clientId,
                  providerId: who.providerId,
                  ...(who.empNo ? { empNo: who.empNo } : {}),
                },
              }
            : s;
      return {
        available: true,
        configured: !!config.platformOrigin,
        loggedIn: !!who,
        // Platform authentication and Team transport are independent signals.
        connected: !!live && !recovering,
        recovering,
        communication,
        connection: live && team ? team.summary : null,
        platform: s?.state ?? 'unreachable',
        reason: s?.reason,
        ...(requests.has(req) && s?.inlineLogin
          ? {
              inlineLogin: {
                ...s.inlineLogin,
                ...(s.inlineLogin.step.type === 'qr'
                  ? { qr: qrPath(s.inlineLogin.step.content) }
                  : {}),
              },
            }
          : {}),
        ...(requests.has(req) && s?.deviceAttempt
          ? { deviceAttempt: s.deviceAttempt }
          : {}),
        ...(s?.loginError ? { loginError: s.loginError } : {}),
        ...(s?.localUacProof ? { localUacProof: true } : {}),
        ...(requests.has(req) &&
        s &&
        ['signed_out', 'reauth_required', 'revoked'].includes(s.state) &&
        localUac?.status?.().state === 'authenticated'
          ? { canRetryLocalUac: true }
          : {}),
        brokerAvailable: !!s,
        modelState: models?.status.state,
        migrationRequired: legacy && !who,
        account: who
          ? {
              subject: who.ownerId,
              profileBinding: memberProfileBinding(bindingSource),
              catalogGeneration: catalogGeneration(),
              ...(s?.identity?.empNo
                ? { empNo: s.identity.empNo }
                : who.empNo
                  ? { empNo: who.empNo }
                  : {}),
              ...(memberProfile ? memberProfile : {}),
            }
          : null,
        csrf: requests.has(req) ? csrf : undefined,
        ...(live && s?.uacLoginInfo ? { uacLoginInfo: s.uacLoginInfo } : {}),
        network: network.status,
        models: models?.status ?? { available: false, state: 'idle' },
        capabilities: { consent: !!live && network.consentAvailable },
      };
    },
    prepare(/** @type {any} */ req) {
      return { body: this.status(req) };
    },
    /** One verified snapshot for cross-route presentation correlation only. */
    platformIdentity() {
      const s = broker.state.current();
      const who = presentationIdentity();
      if (s?.state === 'authenticated' && s.identity?.empNo)
        return {
          empNo: s.identity.empNo,
          profileBinding: memberProfileBinding(s),
        };
      if (who?.empNo && s)
        return {
          empNo: who.empNo,
          profileBinding: memberProfileBinding({
            state: 'authenticated',
            shellEpoch: s.shellEpoch,
            revision: s.revision,
            identity: {
              tenantId: who.tenantId,
              memberId: who.ownerId,
              deviceId: who.clientId,
              providerId: who.providerId,
              empNo: who.empNo,
            },
          }),
        };
      return undefined;
    },
    /** Platform-verified employee number, used only to show local UAC association. */
    platformEmployee() {
      const s = broker.state.current();
      if (s?.state === 'authenticated') return s.identity?.empNo;
      return presentationIdentity()?.empNo;
    },
    async command(
      /** @type {any} */ req,
      /** @type {string} */ action,
      /** @type {any} */ input = undefined,
    ) {
      if (!requests.has(req)) return refuse('common.forbidden');
      if (action === 'retry_local_uac' || action === 'reconnect') {
        if (input !== undefined) return refuse('common.validation_failed');
        if (action === 'reconnect') {
          resetTeamRetry();
          void beginTeam();
        }
        // The settings view can outlive its IPC lease. Rediscover the owner
        // before issuing an epoch-bound command; never reuse the old epoch.
        if (!broker.state.current()) await broker.state.connect(true);
        if (action === 'retry_local_uac') {
          const admitted = broker.state.current()?.state === 'authenticated';
          // Deliver even when an old account still has a platform session. The
          // broker must observe a changed local identity before revalidating it.
          if (!admitted || localUac?.status?.().state === 'authenticated') {
            await stopLocalProof.flush();
            if (broker.state.current()?.state !== 'authenticated') {
              await broker.state.command('retry_local_uac');
              return this.status(req);
            }
            // The scan itself just established this session; no refresh needed.
            if (!admitted) return this.status(req);
          }
        }
        // Discovery only restores IPC. The fixed broker command must also force
        // platform credential refresh/revalidation without opening a new login.
        await broker.state.command('reconnect');
        await publishing;
        if (identity()) void beginTeam();
      } else {
        // Explicit logout must drop resident UI before the remote round-trip.
        if (action === 'logout') clearResidentAuth({ keepPresentation: false });
        await broker.state.command(action, input);
      }
      return this.status(req);
    },
    async resetAuthentication() {
      clearResidentAuth({ keepPresentation: false });
      broker.close();
    },
    attachNetwork: network.attach,
    attachModels: models.attach,
    get networkStatus() {
      return network.status;
    },
    get modelStatus() {
      return models.status;
    },
    get consentAvailable() {
      return network.consentAvailable;
    },
    consentUI: network.consentUI,
    messagingUI: network.messagingUI,
    get mailAgents() {
      return mailAgents;
    },
    get mailAvailable() {
      return (
        !closed &&
        !!desktop &&
        !desktopStarting?.() &&
        !desktop()?.status().required &&
        !!identity()
      );
    },
    networkControl: {
      get remoteAgentOwner() {
        return remoteAgentOwner();
      },
      get available() {
        return controlInstallation.available;
      },
      importPackage: (/** @type {any} */ input) =>
        network.importControlOffline(input),
    },
    isReady() {
      return (
        !!identity() &&
        communication === 'ready' &&
        !desktopStarting?.() &&
        !desktop?.()?.status().required
      );
    },
    async upload(/** @type {Buffer} */ bytes, /** @type {string} */ mediaType) {
      const opened = (
        await broker.call('upload_open', {
          sizeBytes: bytes.length,
          sha256: createHash('sha256').update(bytes).digest('hex'),
          mediaType,
        })
      ).body;
      // One chunk at a time; every chunk must be durably acknowledged.
      let ack = -1,
        error = false;
      /** @type {(()=>void)|undefined} */ let acknowledged;
      try {
        await broker.subscribeStream(opened.streamId, (event) => {
          if (event?.type === 'upload_ack') ack = event.ackSequence;
          else error = true;
          acknowledged?.();
        });
        for (
          let offset = 0, sequence = 0;
          offset < bytes.length;
          offset += 65536, sequence++
        ) {
          if (error) return refuse();
          await broker.streamCommand({
            streamId: opened.streamId,
            action: 'upload_chunk',
            sequence,
            data: bytes.subarray(offset, offset + 65536).toString('base64'),
          });
          if (!error && ack !== sequence)
            await new Promise((resolve, reject) => {
              const timer = setTimeout(
                () => reject(new Error('common.unavailable')),
                30000,
              );
              acknowledged = () => {
                if (error || ack !== sequence) {
                  clearTimeout(timer);
                  reject(new Error('common.conflict'));
                } else {
                  clearTimeout(timer);
                  resolve(undefined);
                }
                acknowledged = undefined;
              };
            });
          if (error || ack !== sequence) return refuse();
        }
        if (error) return refuse();
        return (
          await broker.call('upload_finish', { uploadId: opened.uploadId })
        ).body;
      } catch (error) {
        await broker
          .streamCommand({ streamId: opened.streamId, action: 'cancel' })
          .catch(() => {});
        throw error;
      }
    },
    async readStream(/** @type {string} */ streamId) {
      const check = broker.state.fence();
      return new Promise((resolve, reject) => {
        const parts = /** @type {Buffer[]} */ ([]);
        const windowBytes = 1048576;
        let sequence = 0,
          bytes = 0,
          creditDue = windowBytes,
          creditPending = false,
          ended = false;
        /** @type {unknown} */ let creditError;
        const fail = (/** @type {unknown} */ error) => {
          if (ended) return;
          ended = true;
          clearTimeout(timer);
          reject(error);
          void broker
            .streamCommand({ streamId, action: 'cancel' })
            .catch(() => {});
        };
        const idleTimeout = () =>
          setTimeout(
            () => fail(creditError ?? new Error('common.unavailable')),
            30000,
          );
        let timer = idleTimeout();
        // A credit command replies with the next event. Coalesce consumed
        // bytes so multiple events from one window never race a pending reply.
        const grantCredit = async () => {
          if (
            ended ||
            creditError ||
            creditPending ||
            creditDue < windowBytes / 2
          )
            return;
          creditPending = true;
          const creditBytes = creditDue;
          creditDue = 0;
          try {
            await broker.streamCommand({
              streamId,
              action: 'credit',
              creditBytes,
            });
          } catch (error) {
            // The shell retires a completed stream before its queued end event
            // reaches this subscriber. Let that ordered event settle the read.
            creditError = error ?? new Error('common.unavailable');
            try {
              check();
            } catch (identityError) {
              fail(identityError);
            }
          } finally {
            creditPending = false;
          }
          if (creditDue >= windowBytes / 2) void grantCredit();
        };
        void broker
          .subscribeStream(streamId, (event) => {
            if (ended) return;
            try {
              check();
              if (!event || event.sequence !== sequence++)
                throw new Error('common.conflict');
              if (event.type === 'end') {
                ended = true;
                clearTimeout(timer);
                resolve(Buffer.concat(parts));
                return;
              }
              if (event.type !== 'data') throw new Error('common.unavailable');
              const data = Buffer.from(event.data, 'base64');
              if (
                data.toString('base64') !== event.data ||
                data.length > 65536 ||
                (bytes += data.length) > 536870912
              )
                throw new Error('common.validation_failed');
              if (!data.length) return;
              parts.push(data);
              clearTimeout(timer);
              timer = idleTimeout();
              creditDue += data.length;
              void grantCredit();
            } catch (error) {
              fail(error);
            }
          })
          .then(grantCredit, fail);
      });
    },
    close() {
      if (closed) return closing;
      closed = true;
      mailAgents?.revoke();
      stopLocalProof();
      resetTeamRetry();
      clearInterval(profileRetry);
      contexts?.close();
      taskContexts.close();
      teamGeneration++;
      startingTeam?.close();
      team?.close();
      const storage = [
        closeStorage(teamVault),
        closeStorage(startingVault),
        openingTeamVault?.then(closeStorage),
        closeStorage(vault),
        ...storageDrains,
      ];
      environment?.dispose();
      enterprise?.close();
      const modelsClosed = models?.close();
      const networkClosed = network?.close();
      networkProvider?.close();
      broker.close();
      closing = Promise.allSettled([
        ...storage,
        networkClosed,
        modelsClosed,
        Promise.resolve().then(() => environmentBinding?.dispose?.()),
        Promise.resolve().then(() => executionBinding?.dispose?.()),
        Promise.resolve().then(() => mailBinding?.dispose?.()),
      ]);
      return closing;
    },
  };
  const mailBinding = (() => {
    if (!desktop) return;
    const agents = createMailAgents({
      runtime,
      identity,
      directory: join(dirname(directory), 'auriga-settings', 'mail'),
    });
    mailAgents = agents;
    if (typeof ctx.inject !== 'function') return;
    return ctx.inject(
      [
        'tools',
        'agents',
        'sessions',
        'sessionPersistence',
        'workspaceRegistry',
        'sessionController',
      ],
      (/** @type {any} */ native) => {
        if (typeof native.effect === 'function' && native.tools?.register)
          native.effect(() => agents.attach(native), 'auriga: local mail');
      },
    );
  })();
  const executionBinding =
    typeof ctx.inject === 'function'
      ? ctx.inject(
          ['agents', 'sessionPersistence', 'workspaceRegistry'],
          (/** @type {any} */ native) => {
            if (typeof native.effect !== 'function') return;
            contexts.setHost(native);
            taskContexts.setHost(native);
            native.effect(
              () => () => {
                contexts?.setHost(undefined);
                taskContexts.setHost(undefined);
              },
              'auriga: native execution source',
            );
          },
        )
      : undefined;
  const profileRetry = setInterval(() => {
    void refreshProfile(key);
  }, 5000);
  profileRetry.unref();
  void beginTeam();
  void refreshProfile(key);
  return runtime;
}
