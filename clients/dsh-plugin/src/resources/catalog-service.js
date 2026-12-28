import { randomUUID } from 'node:crypto';
import { desiredState } from './selection-state.js';
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  statfsSync,
} from 'node:fs';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import {
  assertLocalPath,
  hostTime,
  inspectHostLock,
  reclaimStaleHostLock,
} from './host-lock.js';
/* global FormData, Blob */
import { join, resolve } from 'node:path';
import { catalogApi, catalogIdentity } from './catalog-api.js';
import { nativePluginPolicy } from './native-policy.js';
import { pluginState } from './plugin-state.js';
import {
  openPluginReleaseGate,
  readPluginReleaseReceipt,
  readPendingPluginRelease,
  readLegacyPluginReceipt,
  currentPluginOutcome,
  matchesPluginRelease,
} from './plugin-release-gate.js';
import {
  marketTarballRoot,
  marketTarballSource,
  sameMarketTarballSource,
} from './host.js';
import { inventoryPluginEvidence, inventoryTtl } from './local-inventory.js';
import {
  higherPluginVersion,
  marketPluginName,
  validPluginVersion,
  validOverwriteSourceId,
} from './plugin-version.js';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { desktopSkills, sha } from './desktop-skills.js';
import { packSkill } from './skill-package.js';
import {
  readSubmissionMarket,
  submissionManifestName,
} from './submission-manifest.js';
import { canonicalize, parseStrictJson } from './json.js';
import { schemaValid, requireSchema } from './schema.js';
import { readResourceRoots, refuse, uuid } from './trust.js';
import {
  diagnoseResource,
  recentResourceAudits,
  recordResourceAudit,
  resourceStage,
  resourceFailure,
  rethrowVerificationWindowError,
} from './diagnostics.js';
import { automaticDistribution, desktopPlan } from './desktop-distribution.js';
import { verifyTrust } from './unified-trust.js';
import { validateArchive } from './archive.js';

const localPluginPlatform =
  process.platform === 'win32' ? 'windows' : process.platform;

/** @param {unknown} os @param {string} platform */
function requirePluginPlatform(os, platform) {
  if (os === 'any' || ((os === 'windows' || os === 'linux') && os === platform))
    return;
  throw resourceFailure(
    'resource.platform_incompatible',
    'plugin_platform_incompatible',
    'plugin',
  );
}

export const desktopSkillRestartAvailable = () =>
  process.env.AURIGA_DESKTOP_SKILL_RESTART === '1' &&
  process.connected === true &&
  typeof process.send === 'function';

/** Retry only a read-only availability probe before any selection write.
 * The finite attempts also bound fake/frozen clocks. Never recover/delete a lock here.
 * @param {()=>any} available @param {()=>void} check
 * @param {{clock?:()=>number,wait?:(ms:number)=>Promise<any>}} [timing] */
export async function waitForHostAvailability(available, check, timing = {}) {
  const clock = timing.clock ?? (() => performance.now());
  const wait = timing.wait ?? delay;
  const deadline = clock() + 3000;
  for (let attempt = 0; ; attempt++) {
    check();
    try {
      return available();
    } catch (error) {
      const remaining = deadline - clock();
      if (
        /** @type {any} */ (error).hostLockOccupied !== true ||
        attempt >= 6 ||
        remaining <= 0
      )
        throw error;
      await wait(Math.min(200 * (attempt + 1), 600, remaining));
      check();
      if (clock() >= deadline) throw error;
    }
  }
}
/** @param {{runtime:any,current:()=>any,home?:string,privateSkills:any,host:any,pluginHost?:any,invalidateInventory?:()=>void,trustFile?:string,roots?:()=>Promise<any>,fetchImpl?:typeof fetch,desktop?:ReturnType<typeof desktopSkills>,now?:()=>number}} options */
export function catalogService(options) {
  const who = catalogIdentity(options.runtime);
  const portal = !!options.runtime.catalogSession;
  const policy = options.home
    ? nativePluginPolicy({
        home: options.home,
        who,
        origin: options.runtime.config.platformOrigin,
      })
    : undefined;
  const api = catalogApi({
    runtime: options.runtime,
    current: options.current,
    fetchImpl: options.fetchImpl,
    supportsAutoInstall: options.pluginHost?.supportsAutoInstall,
    policy,
  });
  /** @type {ReturnType<typeof desktopSkills>|undefined} */ let desktop;
  /** @type {string|undefined} */ let storageReason;
  try {
    desktop =
      options.desktop ??
      (options.home
        ? desktopSkills({ home: options.home, perPackage: portal })
        : undefined);
  } catch {
    storageReason = 'local_storage_path';
  }
  const confirmations = new Map();
  const plugins = options.home
    ? pluginState({ home: options.home, who })
    : undefined;
  const now = options.now ?? (() => performance.now());
  /** @type {{packageId:string,versionId:string,phase:string,attempt?:{index:number,total:number}}|undefined} */
  let activePlugin;
  /** Track plugins currently queued or running background install so concurrent
   * list()/syncPlugins() never misreports them as removed mid-install. */
  /** @type {Map<string,string>} */
  const installingPlugins = new Map();
  let activePrefetches = 0;
  const MAX_CONCURRENT_PREFETCH = 2;
  /** Serialize background plugin host installations so pluginHost.install never
   * writes concurrently. */
  /** @type {Promise<any>} */ let pluginInstallTail = Promise.resolve();
  /** @template T @param {any} row @param {string} phase @param {(progress:(phase:string,attempt?:{index:number,total:number})=>void)=>Promise<T>} work */
  async function pluginProgress(row, phase, work) {
    const { kind, packageId, versionId } = row.resource.identity;
    if (kind !== 'plugin') return work(() => {});
    const progress = (
      /** @type {string} */ phase,
      /** @type {{index:number,total:number}|undefined} */ attempt = undefined,
    ) => {
      activePlugin = {
        packageId,
        versionId,
        phase,
        ...(attempt && { attempt }),
      };
    };
    progress(phase);
    try {
      return await work(progress);
    } finally {
      activePlugin = undefined;
    }
  }
  let nextRefresh = 0,
    retryAfter = 0,
    failures = 0,
    fastFollow = false,
    backoffBypassed = false,
    busyRefreshes = 0;
  /** @type {Promise<any>} */ let tail = Promise.resolve();
  /** Only in-flight reads are shared. A queued mutation is a barrier, even if it fails. */
  /** @type {Promise<any>|undefined} */ let listing;
  /** @type {Promise<any>|undefined} */ let listingReadOnly;
  /** @template T @param {()=>Promise<T>} work @param {boolean} [mutation] */
  function serial(work, mutation = true) {
    if (mutation) {
      listing = undefined;
      listingReadOnly = undefined;
      invalidatePluginSync();
    }
    const result = tail.then(work);
    tail = result.catch(() => {});
    return result;
  }
  /** Clone the JSON DTO without normalizing strict-parser null prototypes.
   * Define properties explicitly so even a data key named __proto__ stays data.
   * @param {any} value @returns {any} */
  function cloneListing(value) {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(cloneListing);
    const copy = Object.create(Object.getPrototypeOf(value));
    for (const key of Object.keys(value))
      Object.defineProperty(copy, key, {
        value: cloneListing(value[key]),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    return copy;
  }
  /** @type {{value:any, expires:number}|undefined} */ let cachedTrust;
  async function trust() {
    if (!options.roots && cachedTrust && now() < cachedTrust.expires)
      return cachedTrust.value;
    const roots = await resourceStage('trust_roots', () =>
      (options.roots ?? (() => readResourceRoots(options.trustFile)))(),
    );
    const value = Object.fromEntries(
      [
        ['release', roots.releaseKeys],
        ['revocation', roots.revocationKeys],
      ].map(([kind, map]) => [
        kind,
        [...map].map(([kid, key]) => ({
          kid,
          publicKeySpkiBase64: key
            .export({ format: 'der', type: 'spki' })
            .toString('base64'),
        })),
      ]),
    );
    if (!options.roots) cachedTrust = { value, expires: now() + 60000 };
    return value;
  }
  /** @type {number | undefined} */
  let notifiedRevision;
  async function finish() {
    if (!desktop) return;
    api.check();
    const currentIdentity = () => {
      try {
        api.check();
        return true;
      } catch {
        return false;
      }
    };
    // One synchronous coordination scope; never retain the host lock across I/O awaits.
    let ledger;
    if (desktop.coordinate) ledger = desktop.coordinate(who, currentIdentity);
    else {
      desktop.switchIdentity(who);
      ledger = desktop.finish(who, currentIdentity);
    }
    // Notify after releasing the host lock, before syncReports reads the public
    // catalog. A revision change is a reason to re-scan, never proof of discovery.
    if (
      portal &&
      ledger?.revision !== undefined &&
      ledger.revision !== notifiedRevision &&
      options.host.directoryChanged?.()
    ) {
      notifiedRevision = ledger.revision;
      options.invalidateInventory?.();
    }
  }
  /** @param {any} local @param {any} row */
  function recordedSkill(local, row) {
    return local?.installations.find(
      (/** @type {any} */ i) =>
        i.resource.identity.packageId === row.resource.identity.packageId &&
        i.installationRevision === row.installationRevision &&
        i.selectionRevision === row.selectionRevision &&
        i.generation === row.generation &&
        canonicalize(i.resource.identity) ===
          canonicalize(row.resource.identity),
    );
  }
  /** Reconcile desktop receipts; read-only listings can project a committed skill install.
   * @param {any[]} items @param {boolean} [reconcile] */
  async function syncReports(items, reconcile = true) {
    let reportPending = false;
    /** @type {any[] | undefined} */
    let discovered;
    const local = items.some((row) => row.resource.identity.kind !== 'plugin')
      ? reconcile
        ? desktop?.read(who)
        : desktop?.readSnapshot?.(who)
      : undefined;
    for (const row of items) {
      if (reconcile && row.resource.identity.kind !== 'plugin')
        delete row.nativeResourceId;
      if (row.resource.identity.kind === 'plugin' || row.pluginFailure)
        continue;
      const recorded = recordedSkill(local, row);
      if (
        !recorded ||
        ![
          'applied',
          'expired',
          'revoked',
          'disabled',
          'removed',
          'superseded',
          'failed',
          'pending_restart',
        ].includes(recorded.state)
      )
        continue;
      let state = recorded.state;
      if (state === 'applied') {
        if (!['applying', 'pending_restart', 'applied'].includes(row.state))
          continue;
        const name = recorded.resource.envelope.statement.name;
        if (portal) {
          // A directory swap does not prove the running DSH discovered it.
          // Read the host once for this batch without creating a session.
          if (!discovered) {
            try {
              const snapshot = await options.host.list();
              discovered = Array.isArray(snapshot?.skills)
                ? snapshot.skills
                : [];
            } catch {
              discovered = [];
            }
            api.check();
          }
          const expected =
            options.home &&
            join(
              options.home,
              'auriga/skills-active/current',
              name,
              'SKILL.md',
            );
          const found = discovered?.find((skill) => skill.name === name);
          if (
            !expected ||
            found?.provider !== 'auriga-shared' ||
            typeof found.path !== 'string' ||
            resolve(found.path) !== resolve(expected)
          )
            state = 'pending_restart';
        }
        if (state === 'applied') row.nativeResourceId = 'skill:' + name;
        if (!reconcile) {
          reportPending ||= row.state !== state;
          row.state = state;
          continue;
        }
      } else if (!reconcile) continue;
      if (recorded.state === 'disabled')
        row.nativeResourceId =
          'skill:' + recorded.resource.envelope.statement.name;
      if (
        recorded.state === 'pending_restart' &&
        !['applying', 'pending_restart'].includes(row.state)
      )
        continue;
      if (
        ['disabled', 'removed'].includes(recorded.state) &&
        !desktop?.confirmDisabled(who, row)
      )
        continue;
      if (row.state !== state) {
        try {
          await api.report({
            clientId: who.hostId,
            identity: row.resource.identity,
            installationRevision: row.installationRevision,
            selectionRevision: row.selectionRevision,
            generation: row.generation,
            observedGeneration: row.generation,
            state,
            reportSource: 'member',
            observedAt: new Date().toISOString(),
            ...(['failed', 'expired', 'revoked'].includes(state)
              ? {
                  errorCode:
                    state === 'revoked'
                      ? 'resource.signature_invalid'
                      : 'resource.apply_failed',
                }
              : {}),
          });
        } catch (error) {
          if (/** @type {any} */ (error)?.code === 'common.conflict') continue;
          reportPending = true;
        }
      }
      row.state = state;
    }
    return { items, reportPending };
  }
  /** @param {any} error */
  const occupied = (error) =>
    ['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'].includes(error?.code);
  /** @param {any} error */
  const selectionChanged = (error) =>
    [
      'common.unauthenticated',
      'common.forbidden',
      'common.conflict',
      'common.precondition_failed',
    ].includes(error?.code);
  /** @param {any} row @param {string} state */
  const pluginReport = (row, state) => ({
    clientId: who.hostId,
    identity: row.resource.identity,
    installationRevision: row.installationRevision,
    selectionRevision: row.selectionRevision,
    generation: row.generation,
    observedGeneration: row.generation,
    state,
    reportSource: 'member',
    observedAt: new Date().toISOString(),
    ...(['failed', 'expired', 'revoked'].includes(state)
      ? { errorCode: 'resource.apply_failed' }
      : {}),
  });
  /** @param {any} row @param {'prepare'|'host'} phase @param {{reason:string,trace_id:string,stage?:string,detail?:string}} value @param {boolean} [recorded] */
  async function recordPluginFailure(row, phase, value, recorded = false) {
    api.check();
    const diagnostic = {
      reason: value.reason,
      trace_id: value.trace_id,
      ...(typeof value.stage === 'string' && value.stage
        ? { stage: value.stage }
        : {}),
      ...(typeof value.detail === 'string' && value.detail.trim()
        ? { detail: value.detail.trim().slice(0, 4000) }
        : {}),
    };
    if (!recorded && plugins) {
      try {
        await plugins.writeFailure(row, phase, diagnostic);
      } catch (error) {
        // The disk can be full. The process still holds the failure for this selection.
        diagnoseResource(error, 'storage');
      }
    }
    api.check();
    if (row.state !== 'failed') {
      try {
        await api.report(pluginReport(row, 'failed'));
      } catch (error) {
        api.check();
        if (selectionChanged(error)) throw error;
        diagnoseResource(error, 'platform');
      }
    }
    row.state = 'failed';
    row.pluginFailure = diagnostic;
  }
  /** Re-attach persisted local prepare/host failure diagnostics on list() reads
   * so deferred plugin install failures surface their real reason instead of
   * falling back to an unconfirmed/unknown status in the UI.
   * @param {any[]} rows */
  function attachPluginFailures(rows) {
    if (!plugins) return rows;
    return rows.map((row) => {
      if (
        row.resource.identity.kind !== 'plugin' ||
        row.pluginFailure ||
        installingPlugins.has(row.resource.identity.packageId) ||
        desiredState(row.resource) !== 'ENABLED' ||
        !['applying', 'failed'].includes(row.state)
      )
        return row;
      try {
        const attempt = plugins.readFailure(row);
        const diagnostic = attempt && plugins.failure(attempt, row);
        if (!diagnostic) return row;
        return { ...row, state: 'failed', pluginFailure: diagnostic };
      } catch {
        return row;
      }
    });
  }
  /** @type {Map<string, {reason:string, stage:string, trace_id:string, detail?:string, selectionRevision:number, generation:number}>} */
  const skillFailures = new Map();
  /** Attach guardian/timeout failure diagnostics to failed skill rows.
   * @param {any[]} rows */
  function attachSkillFailures(rows) {
    const guardianReason = desktop?.readGuardianDiagnostic?.();
    const guardianDetail = desktop?.readGuardianDiagnosticDetail?.();
    return rows.map((row) => {
      if (row.resource.identity.kind !== 'skill') return row;
      const pkgId = row.resource.identity.packageId;
      if (row.state !== 'failed') {
        const stored = skillFailures.get(pkgId);
        if (
          stored &&
          (row.state !== 'applying' ||
            row.selectionRevision !== stored.selectionRevision ||
            row.generation !== stored.generation)
        )
          skillFailures.delete(pkgId);
        return row;
      }
      const stored = skillFailures.get(pkgId);
      if (stored) {
        if (
          stored.selectionRevision === row.selectionRevision &&
          stored.generation === row.generation
        ) {
          return {
            ...row,
            skillFailure: {
              reason: stored.reason,
              stage: stored.stage,
              trace_id: stored.trace_id,
              ...(stored.detail ? { detail: stored.detail } : {}),
            },
          };
        }
        skillFailures.delete(pkgId);
      }
      if (guardianReason) {
        return {
          ...row,
          skillFailure: {
            reason: guardianReason,
            stage: 'guardian',
            trace_id: '',
            ...(guardianDetail ? { detail: guardianDetail } : {}),
          },
        };
      }
      return row;
    });
  }
  /** @param {any[]} rows */
  async function restorePreparationFailures(rows) {
    for (const row of rows) {
      if (
        row.resource.identity.kind !== 'plugin' ||
        desiredState(row.resource) !== 'ENABLED' ||
        row.pluginFailure
      )
        continue;
      const attempt = plugins?.readFailure(row);
      const previous =
        attempt?.phase === 'prepare' && plugins?.failure(attempt, row);
      if (previous) await recordPluginFailure(row, 'prepare', previous, true);
    }
  }
  /** @param {any[]} rows */
  const preparationCandidates = (rows) =>
    rows.filter((row) => !row.pluginFailure);
  /** All compatible installs, including queued downloads, validate the
   * signed release against the current clock and the locked local ledger.
   * @param {Awaited<ReturnType<typeof openPluginReleaseGate>>} gate
   * @param {any} release @param {any} download */
  async function checkPluginRelease(gate, release, download) {
    // Only the cloud Agent has a separate trust boundary. A standalone
    // desktop has no launcher metadata but must verify the same evidence.
    if (!portal) {
      const roots = await trust();
      const list = parseStrictJson(download.revocations, true);
      if (
        list.revision !== download.ref.lease.revocationRevision ||
        release.envelope.releaseSequence !== download.ref.releaseSequence
      )
        refuse('resource.signature_invalid');
      release.now = new Date().toISOString();
      try {
        verifyTrust('revocation', { release, list }, roots);
      } catch (error) {
        rethrowVerificationWindowError(error, {
          release,
          list,
          packageName:
            download.ref?.envelope?.statement?.name ??
            download.ref?.identity?.packageId,
        });
      }
      const watermark = gate.previous()?.watermark;
      if (watermark) {
        try {
          verifyTrust('watermark', { release, watermark }, roots);
        } catch (error) {
          rethrowVerificationWindowError(error, {
            release,
            list,
            packageName:
              download.ref?.envelope?.statement?.name ??
              download.ref?.identity?.packageId,
          });
        }
      }
    }
    await gate.check(release);
  }

  /** Revalidate and stage the exact current server selection; never resolve latest on retry.
   * @param {any[]} rows
   * @param {Awaited<ReturnType<typeof openPluginReleaseGate>>} [gate] */
  async function prepareRows(rows, explicitPlugin = false, gate) {
    if (!explicitPlugin && !desktop) refuse('resource.storage_unavailable');
    if (!explicitPlugin) desktop?.available();
    const downloads = [];
    const pluginNames = new Set();
    if (!explicitPlugin) await restorePreparationFailures(rows);
    const enabled = rows.filter(
      (r) => !r.pluginFailure && desiredState(r.resource) === 'ENABLED',
    );
    for (const installation of enabled) {
      const plugin = installation.resource.identity.kind === 'plugin';
      // The service may retain a deprecated selection but refuse fresh
      // downloads of it. Reuse only a complete, identical local installation.
      // prepare() will rebuild the view from verified cache, not live files.
      // A report records host discovery, which may lag until the next sync.
      // Only the verified bytes and the exact enabled selection decide reuse.
      if (portal && !plugin) {
        try {
          if (desktop?.confirm(who, installation)) continue;
        } catch (error) {
          // A missing cache entry can be fetched again. Changed bytes or
          // conflicting ownership must still fail closed.
          if (/** @type {any} */ (error).code !== 'ENOENT') throw error;
        }
      }
      try {
        const download = await pluginProgress(installation, 'downloading', () =>
            resourceStage('download', () => api.download(installation)),
          ),
          manifest = parseStrictJson(download.manifest);
        const release = {
          protocol: 2,
          envelope: download.ref.envelope,
          rawManifest: download.manifest.toString('utf8'),
          artifactBytes: Object.fromEntries(
            download.ref.artifacts.map(
              (/** @type {any} */ a, /** @type {number} */ i) => [
                a.artifactId,
                download.artifacts[i].toString('base64'),
              ],
            ),
          ),
          expected: download.ref.identity,
          now: new Date().toISOString(),
        };
        await pluginProgress(installation, 'verifying', async () => {
          if (
            !['skill', 'plugin'].includes(manifest.kind) ||
            manifest.kind !== download.ref.identity.kind ||
            sha(download.manifest) !== download.ref.identity.manifestDigest ||
            manifest.version !== download.ref.identity.version ||
            canonicalize(
              download.ref.artifacts
                .map((/** @type {any} */ a) => [
                  a.artifactId,
                  a.digest,
                  a.sizeBytes,
                ])
                .sort(),
            ) !==
              canonicalize(
                manifest.artifacts
                  .map((/** @type {any} */ a) => [a.id, a.digest, a.sizeBytes])
                  .sort(),
              ) ||
            download.ref.artifacts.some(
              (/** @type {any} */ a, /** @type {number} */ i) =>
                sha(download.artifacts[i]) !== a.digest,
            )
          )
            refuse('resource.signature_invalid');
          if (manifest.kind === 'plugin') {
            if (
              manifest.plugin.packageName === 'auriga-dsh' ||
              pluginNames.has(manifest.plugin.packageName)
            )
              refuse('resource.state_conflict');
            pluginNames.add(manifest.plugin.packageName);
            await validateArchive(download.artifacts[0], {
              name: manifest.plugin.packageName,
              version: manifest.version,
            });
          }
          if (explicitPlugin && plugin) {
            if (!gate) refuse('resource.storage_unavailable');
            await checkPluginRelease(gate, release, download);
          }
        });
        downloads.push(download);
      } catch (error) {
        if (!plugin || occupied(error) || selectionChanged(error)) throw error;
        await recordPluginFailure(
          installation,
          'prepare',
          diagnoseResource(error, 'verification').body,
        );
      }
    }

    if (explicitPlugin)
      return { downloads, candidates: preparationCandidates(rows) };
    const candidates = preparationCandidates(rows);
    if (!candidates.length) return { candidates };
    if (portal) {
      // Concurrent revocation or reassignment during a download must not
      // activate a stale selection. Compare each row, including renewed refs.
      const current = (await api.list()).filter(
        (r) => r.resource.identity.kind === 'skill',
      );
      const selected = new Map(
        current.map((r) => [r.resource.identity.packageId, r]),
      );
      for (const r of candidates) {
        const latest = selected.get(r.resource.identity.packageId);
        if (!latest && desiredState(r.resource) === 'REMOVED') continue;
        if (
          !latest ||
          latest.installationRevision !== r.installationRevision ||
          latest.selectionRevision !== r.selectionRevision ||
          latest.generation !== r.generation ||
          canonicalize(latest.resource) !== canonicalize(r.resource)
        )
          refuse('common.conflict');
        selected.delete(r.resource.identity.packageId);
      }
      if (selected.size) refuse('common.conflict');
    }
    const failedIds = new Set(
      rows
        .filter((row) => row.pluginFailure)
        .map((row) => row.resource.identity.packageId),
    );
    api.check();
    desktop?.acceptRevocations(
      who,
      downloads.map((d) => d.revocations),
    );
    api.check();
    desktop?.prepare(who, candidates, downloads, failedIds);
    return { candidates };
  }
  /** Native observations are facts; cloud selection and old ledgers never repair them. */
  const pluginNames = new Map();
  // Display slugs are hints only. Never use them to assert ownership or
  // installation state. Each session retains a bounded window of market rows.
  /** @type {Map<string,string>} */
  const marketNames = new Map();
  /** @param {any[]} rows @param {{allowInstalling?:boolean,check?:()=>void,checkReport?:()=>void,batch?:any}} [optionsOverride] */
  async function syncPlugins(rows, optionsOverride = {}) {
    const guard = optionsOverride.check ?? api.check;
    const batch = optionsOverride.batch;
    const allowInstalling = optionsOverride.allowInstalling === true;
    for (const row of rows.filter(
      (r) => r.resource.identity.kind === 'plugin',
    )) {
      guard();
      delete row.nativeResourceId;
      if (
        !allowInstalling &&
        installingPlugins.has(row.resource.identity.packageId)
      )
        continue;
      /** @type {any} */ let actual = { state: 'unknown' };
      let nativeOutcome;
      try {
        const receipt =
          options.home &&
          (await reconcilePluginRelease(
            row.resource.identity.packageId,
            guard,
          ));
        const outcome = currentPluginOutcome(receipt, row);
        if (outcome?.origin === options.runtime.config.platformOrigin)
          nativeOutcome = outcome;
      } catch {
        /* Receipt corruption is never eligibility or a restart decision. */
      }
      try {
        const { packageId, versionId } = row.resource.identity;
        let name = pluginNames.get(packageId);
        if (!name) {
          try {
            name = desktop?.pluginName(who, row);
          } catch {
            /* Old metadata is only a name hint. */
          }
        }
        if (!name) {
          const { value } = await api.request(
            '/api/resource/v1/catalog/packages/' +
              packageId +
              '/versions/' +
              versionId,
          );
          name = value?.manifest?.plugin?.packageName;
        }
        if (typeof name === 'string' && options.pluginHost) {
          pluginNames.set(packageId, name);
          // Exact manifest/native package identity, not a display-name claim.
          row.nativeResourceId = 'plugin:' + name;
          actual = (batch === undefined
            ? await options.pluginHost.observe(name, !!nativeOutcome)
            : batch?.lookup(name, !!nativeOutcome)) ?? { state: 'unknown' };
          actual = {
            ...actual,
            state:
              actual.state ??
              (actual.installed === true
                ? 'installed'
                : actual.installed === false
                  ? 'not_installed'
                  : 'unknown'),
          };
        }
      } catch {
        /* Unknown is not proof of absence, including lost cloud access. */
      }
      guard();
      const {
        source,
        sourceId: _sourceId,
        owned,
        development,
        ...observation
      } = actual;
      row.pluginObservation = observation;
      // A directory link can match the catalog version without being the
      // selected market artifact. Keep it visible but never attest that release.
      if (development) continue;
      if (row.pluginFailure || row.nativeRestartRequired) continue;
      if (
        nativeOutcome?.sameProcess &&
        nativeOutcome.restartRequired &&
        (actual.state === 'unknown' ||
          (actual.installed === true &&
            owned === true &&
            sameMarketTarballSource(source, nativeOutcome.source) &&
            actual.version === nativeOutcome.version))
      ) {
        row.nativeRestartRequired = true;
        row.state = 'pending_restart';
        continue;
      }
      const nativeApplied =
        !!nativeOutcome &&
        nativeOutcome.sameProcess &&
        nativeOutcome.restartRequired === false &&
        owned === true &&
        sameMarketTarballSource(source, nativeOutcome.source) &&
        actual.version === nativeOutcome.version;
      if (
        nativeOutcome?.sameProcess &&
        nativeOutcome.restartRequired === null &&
        actual.enabled === true &&
        matchesPluginRelease(nativeOutcome, actual)
      ) {
        // The bundle record is on disk, but the currently running fiber can
        // still be the old version when the native reply was interrupted.
        if (['failed', 'pending_restart'].includes(row.state))
          row.state = 'applying';
        continue;
      }
      if (
        nativeOutcome &&
        !nativeApplied &&
        actual.installed === true &&
        actual.enabled === true &&
        actual.version === nativeOutcome.version &&
        !actual.active
      ) {
        // Native inventory cannot infer a new restart requirement. A persisted
        // native restart answer applies only to its originating running process.
        if (row.state === 'pending_restart') row.state = 'applying';
        continue;
      }
      if (!(
        (actual.state === 'installed' && actual.installed === true) ||
        (actual.state === 'not_installed' && actual.installed === false)
      ))
        continue;
      if (
        actual.state === 'unknown' ||
        (actual.installed === true &&
          (typeof actual.enabled !== 'boolean' ||
            actual.version !== row.resource.identity.version))
      )
        continue;
      const state = actual.installed
        ? actual.enabled
          ? actual.active || nativeApplied
            ? 'applied'
            : 'pending_restart'
          : 'disabled'
        : 'removed';
      if (row.state !== state) {
        try {
          guard();
          await api.report(
            pluginReport(row, state),
            optionsOverride.checkReport,
          );
        } catch (error) {
          guard();
          if (/** @type {any} */ (error)?.code === 'common.conflict') continue;
          row.reportPending = true;
        }
      }
      row.state = state;
    }
  }
  let pluginSyncEpoch = 0;
  /** @type {Promise<void>|undefined} */ let pluginSyncTask;
  /** @type {{key:string,rows:any[],epoch:number}|undefined} */ let pluginSyncNext;
  /** @type {{rows:Map<string,any>,expires:number}|undefined} */ let pluginSyncResult;
  /** @type {{key?:string,epoch:number}|undefined} */ let pluginSyncWork;
  const invalidatePluginSync = () => {
    pluginSyncEpoch++;
    pluginSyncNext = pluginSyncResult = undefined;
  };
  /** @param {any} row */
  const pluginRowKey = (row) =>
    canonicalize([
      row.resource.identity,
      row.installationRevision,
      row.selectionRevision,
      row.generation,
      row.resource.desiredState ?? null,
    ]);
  /** @param {any[]} items */
  const pluginRows = (items) =>
    items.filter(
      (row) =>
        row.resource.identity.kind === 'plugin' &&
        !installingPlugins.has(row.resource.identity.packageId),
    );
  /** @param {{key?:string,rows?:any[],epoch:number}} work */
  function queuePluginSync({ key, rows, epoch }) {
    let reportDispatched = false;
    const check = () => {
      api.check();
      if (epoch !== pluginSyncEpoch) refuse('common.conflict');
    };
    const checkReport = () => {
      check();
      reportDispatched = true;
    };
    pluginSyncWork = { key, epoch };
    pluginSyncTask = Promise.resolve()
      .then(async () => {
        // A report from the previous job may have committed. Read the current
        // ledger after it settles so the corrective report uses fresh revisions.
        if (!rows) {
          await tail;
          api.check();
          const allowed = api.personalPluginsAllowed();
          rows = pluginRows(await api.list());
          if (allowed !== api.personalPluginsAllowed())
            options.invalidateInventory?.();
          epoch = pluginSyncEpoch;
        }
        check();
        if (!rows.length) return;
        const batch = await options.pluginHost?.snapshot?.().catch(() => null);
        const synchronized = cloneListing(rows);
        await syncPlugins(synchronized, { check, checkReport, batch });
        check();
        pluginSyncResult = {
          rows: new Map(
            rows.map((row, index) => {
              const {
                state,
                nativeResourceId,
                pluginObservation,
                reportPending,
                nativeRestartRequired,
              } = synchronized[index];
              return [
                pluginRowKey(row),
                {
                  fromState: row.state,
                  state,
                  nativeResourceId,
                  pluginObservation,
                  reportPending,
                  nativeRestartRequired,
                },
              ];
            }),
          ),
          expires: now() + inventoryTtl,
        };
      })
      .catch((error) => {
        diagnoseResource(error, 'catalog');
      })
      .finally(() => {
        pluginSyncTask = undefined;
        pluginSyncWork = undefined;
        const next = pluginSyncNext;
        pluginSyncNext = undefined;
        if (reportDispatched && epoch !== pluginSyncEpoch) {
          // Coalesce invalidations during the outbound report into one serial
          // follow-up. Identity checks also fence this fresh ledger read.
          queuePluginSync({ epoch: pluginSyncEpoch });
        } else if (next && next.epoch === pluginSyncEpoch)
          queuePluginSync(next);
      });
  }
  /** @param {any[]} items */
  function pluginSnapshot(items) {
    const rows = pluginRows(items);
    if (!rows.length) return items;
    const cached = pluginSyncResult;
    if (
      !cached ||
      now() >= cached.expires ||
      rows.some((row) => {
        const observation = cached.rows.get(pluginRowKey(row));
        return (
          !observation ||
          (row.state !== observation.fromState &&
            row.state !== observation.state)
        );
      })
    ) {
      const key = rows
        .map((row) => pluginRowKey(row) + ':' + row.state)
        .sort()
        .join('\n');
      const work = { key, rows: cloneListing(rows), epoch: pluginSyncEpoch };
      if (!pluginSyncTask) queuePluginSync(work);
      else
        pluginSyncNext =
          pluginSyncWork?.key === key && pluginSyncWork.epoch === work.epoch
            ? undefined
            : work;
    }
    return items.map((row) => {
      if (
        row.resource.identity.kind !== 'plugin' ||
        installingPlugins.has(row.resource.identity.packageId)
      )
        return row;
      const cachedRow = cached?.rows.get(pluginRowKey(row));
      if (!cachedRow) return row;
      const { fromState, state, ...observed } = cachedRow;
      return {
        ...row,
        ...observed,
        state: row.state === fromState ? state : row.state,
      };
    });
  }
  async function enforcePersonalPolicy() {
    // Cloud policy controls downloads/uploads, never the user's DSH profile.
    return { blocked: [], restartRequired: false };
  }
  const catalogBase = '/api/resource/v1/catalog/packages/';
  /** @param {any} pack @param {string} id */
  function openMarketPackage(pack, id) {
    return (
      pack?.id === id &&
      pack.kind === 'plugin' &&
      pack.tenantId === who.tenantId &&
      pack.enabled === true &&
      pack.archived === false
    );
  }
  /** @param {string} packageId @param {string} versionId */
  const versionPath = (packageId, versionId) =>
    catalogBase + packageId + '/versions/' + versionId;
  /** @param {any} version @param {string} packageId @param {string} versionId */
  function openMarketVersion(version, packageId, versionId) {
    return (
      version?.id === versionId &&
      version.packageId === packageId &&
      version.kind === 'plugin' &&
      version.state === 'published' &&
      version.manifest?.kind === 'plugin' &&
      version.manifest.version === version.version &&
      marketPluginName(version.manifest.plugin?.packageName)
    );
  }
  /** Bind prior admitted market provenance to fresh native inventory. Cloud
   * selections/observational reports alone do not prove an Auriga install.
   * @param {string} packageId @param {string} name @param {string} version
   * @param {any} receipt @param {boolean} [readHistoricalManifest] @param {any} [observed] */
  async function upgradePrior(
    packageId,
    name,
    version,
    receipt,
    readHistoricalManifest = true,
    observed,
  ) {
    if (!marketPluginName(name) || !options.pluginHost)
      refuse('resource.state_conflict');
    const actual = observed ?? (await options.pluginHost.observe(name, true));
    if (
      actual?.state !== 'installed' ||
      actual.installed !== true ||
      actual.owned !== true ||
      typeof actual.enabled !== 'boolean' ||
      !higherPluginVersion(version, actual.version)
    )
      refuse('resource.state_conflict');
    const source = marketTarballSource(actual?.source);
    const base = {
      sourceId: actual.sourceId,
      version: actual.version,
      enabled: actual.enabled,
      active: actual.active === true,
    };
    // Provenance-matched upgrade when this account's market/legacy receipt
    // still describes the live owned install. Missing or mismatched proof falls
    // through to an overwrite candidate (caller may confirm).
    if (receipt) {
      const { market, watermark, legacy } = receipt;
      if (
        market &&
        market.origin === options.runtime.config.platformOrigin &&
        market.name === name &&
        source &&
        marketTarballSource(market.source) === source &&
        market.version === actual.version
      )
        return { ...base, source, overwrite: false };
      if (
        !market &&
        legacy &&
        legacy.name === name &&
        legacy.version === actual.version &&
        source
      )
        return { ...base, source, overwrite: false };
      if (!market && !legacy && readHistoricalManifest && source && watermark) {
        // Older native installs already left a committed admitted release and a
        // distinctive file dependency. Resolve its immutable catalog identity;
        // do not substitute current selection, display name or a filename alone.
        try {
          const { value: raw } = await api.request(
            versionPath(packageId, watermark.versionId) + '/manifest',
            { binary: true, max: 262144 },
          );
          if (watermark.verifiedDigestAliases.includes(sha(raw))) {
            const historical = parseStrictJson(raw);
            if (
              schemaValid('package', 'Manifest', historical) &&
              historical.kind === 'plugin' &&
              historical.version === actual.version &&
              historical.plugin?.packageName === name
            )
              return { ...base, source, overwrite: false };
          }
        } catch {
          /* Incomplete historical proof is not eligibility; overwrite below. */
        }
      }
    }
    return { ...base, source, overwrite: true };
  }
  /** @param {string} packageId */
  const receiptOptions = (packageId) => ({
    home: options.home,
    who,
    packageId,
  });
  /** @param {string} packageId */
  const upgradeReceipt = (packageId) =>
    readPluginReleaseReceipt(receiptOptions(packageId)) ??
    readLegacyPluginReceipt(receiptOptions(packageId));
  /** @param {string} packageId @param {()=>void} [check] */
  async function reconcilePluginRelease(packageId, check = api.check) {
    const scope = receiptOptions(packageId);
    const origin = options.runtime.config.platformOrigin;
    const intent = readPendingPluginRelease(scope);
    if (intent?.market.origin === origin && options.pluginHost) {
      const actual = await options.pluginHost.observe(intent.market.name, true);
      if (matchesPluginRelease(intent.market, actual)) {
        check();
        const gate = await openPluginReleaseGate(scope);
        try {
          const pending = gate.pending();
          if (pending?.market.origin === origin) {
            const fresh = await options.pluginHost.observe(
              pending.market.name,
              true,
            );
            check();
            await gate.settle(fresh, origin);
          }
        } finally {
          await gate.close();
        }
      }
    }
    return readPluginReleaseReceipt(scope);
  }
  /** Pre-download and verify a queued plugin concurrently while an earlier plugin
   * runs installBundle. Never touches the release gate ledger or DSH profile.
   * @param {any} row */
  async function prefetchPlugin(row) {
    const download = await resourceStage('download', () => api.download(row));
    const manifest = parseStrictJson(download.manifest);
    const release = {
      protocol: 2,
      envelope: download.ref.envelope,
      rawManifest: download.manifest.toString('utf8'),
      artifactBytes: Object.fromEntries(
        download.ref.artifacts.map(
          (/** @type {any} */ a, /** @type {number} */ i) => [
            a.artifactId,
            download.artifacts[i],
          ],
        ),
      ),
      expected: download.ref.identity,
      now: new Date().toISOString(),
    };
    if (
      manifest.kind !== 'plugin' ||
      manifest.kind !== download.ref.identity.kind ||
      sha(download.manifest) !== download.ref.identity.manifestDigest ||
      manifest.version !== download.ref.identity.version ||
      canonicalize(
        download.ref.artifacts
          .map((/** @type {any} */ a) => [a.artifactId, a.digest, a.sizeBytes])
          .sort(),
      ) !==
        canonicalize(
          manifest.artifacts
            .map((/** @type {any} */ a) => [a.id, a.digest, a.sizeBytes])
            .sort(),
        ) ||
      download.ref.artifacts.some(
        (/** @type {any} */ a, /** @type {number} */ i) =>
          sha(download.artifacts[i]) !== a.digest,
      )
    )
      refuse('resource.signature_invalid');
    if (manifest.plugin.packageName === 'auriga-dsh')
      refuse('resource.state_conflict');
    await validateArchive(download.artifacts[0], {
      name: manifest.plugin.packageName,
      version: manifest.version,
    });
    return { download, release };
  }
  /** Recheck the exact selected release and rule snapshot, independent of
   * whether the plan was obtained manually or at launch.
   * @param {any} row @param {any} fresh @param {string} planId @param {string} [mode] */
  function validateSelection(row, fresh, planId, mode) {
    if (
      fresh?.status !== 'ready' ||
      fresh.planId !== planId ||
      (mode && fresh.installationMode !== mode) ||
      fresh.installationRevision !== row.installationRevision ||
      fresh.releaseSequence !== row.resource.releaseSequence ||
      canonicalize(fresh.identity) !== canonicalize(row.resource.identity)
    )
      refuse('resource.state_conflict');
  }
  /** @param {any} row @param {{name:string,version:string,prior:any}|undefined} upgrade
   * @param {{prefetched?:ReturnType<typeof prefetchPlugin>, automatic?:{check:()=>void,validate:()=>Promise<void>,name:string}, manualPlanId?:string}} intent */
  async function installPlugin(
    row,
    upgrade,
    { prefetched, automatic, manualPlanId },
  ) {
    const gate = await openPluginReleaseGate({
      home: options.home,
      who,
      packageId: row.resource.identity.packageId,
    });
    try {
      /** @type {any[]|undefined} */ let downloads;
      if (prefetched) {
        let shouldFallback = false;
        try {
          const ready = await pluginProgress(row, 'verifying', async () => {
            const item = await prefetched;
            await checkPluginRelease(gate, item.release, item.download);
            return item;
          });
          if (ready) downloads = [ready.download];
        } catch (error) {
          if (occupied(error) || selectionChanged(error)) throw error;
          const diag = diagnoseResource(error, 'verification').body;
          if (
            diag.reason === 'signature_invalid' ||
            diag.reason === 'release_expired' ||
            diag.reason === 'revocation_expired' ||
            diag.reason === 'clock_skew'
          ) {
            shouldFallback = true;
          } else {
            await recordPluginFailure(row, 'prepare', diag);
          }
        }
        if (shouldFallback && !row.pluginFailure) {
          ({ downloads } = await prepareRows([row], true, gate));
        }
      } else {
        automatic?.check();
        ({ downloads } = await prepareRows([row], true, gate));
      }
      if (row.pluginFailure || !downloads?.length) return;
      const download = downloads[0];
      const manifest = parseStrictJson(download.manifest);
      requirePluginPlatform(manifest.artifacts[0]?.os, localPluginPlatform);
      const name = manifest.plugin.packageName;
      if (!marketPluginName(name) || (automatic && automatic.name !== name))
        refuse('resource.state_conflict');
      if (
        upgrade &&
        (name !== upgrade.name || manifest.version !== upgrade.version)
      )
        refuse('resource.signature_invalid');
      pluginNames.set(
        row.resource.identity.packageId,
        manifest.plugin.packageName,
      );
      const tmpRoot = marketTarballRoot();
      try {
        const fsInfo = statfsSync(tmpRoot);
        const freeBytes = Number(fsInfo.bavail) * Number(fsInfo.bsize);
        const requiredBytes = Math.max(
          download.artifacts[0].byteLength * 3,
          64 * 1024 * 1024,
        );
        if (Number.isFinite(freeBytes) && freeBytes < requiredBytes) {
          throw resourceFailure(
            'resource.apply_failed',
            'plugin_install_disk_full',
            'storage',
            `Insufficient disk space in ${tmpRoot}: free=${Math.round(freeBytes / (1024 * 1024))}MB, required=${Math.round(requiredBytes / (1024 * 1024))}MB`,
          );
        }
      } catch (error) {
        if (/** @type {any} */ (error)?.reason === 'plugin_install_disk_full')
          throw error;
      }
      const directory = await mkdtemp(join(tmpRoot, 'auriga-plugin-'));
      try {
        const file = join(directory, 'payload.tgz');
        const market = await pluginProgress(row, 'verifying', async () => {
          await writeFile(file, download.artifacts[0], { mode: 0o600 });
          if (upgrade) {
            const { packageId, versionId } = row.resource.identity;
            const { value: pack } = await api.request(catalogBase + packageId);
            const { value: version } = await api.request(
              versionPath(packageId, versionId),
            );
            if (
              !openMarketPackage(pack, packageId) ||
              !openMarketVersion(version, packageId, versionId) ||
              version.digest !== row.resource.identity.manifestDigest ||
              version.version !== manifest.version ||
              version.manifest.plugin.packageName !== name
            )
              refuse('resource.state_conflict');
            const selected = (await api.list()).find(
              (r) => r.resource.identity.packageId === packageId,
            );
            if (
              !selected ||
              canonicalize(selected.resource.identity) !==
                canonicalize(row.resource.identity) ||
              selected.installationRevision !== row.installationRevision ||
              selected.selectionRevision !== row.selectionRevision ||
              selected.generation !== row.generation ||
              desiredState(selected.resource) !== 'ENABLED'
            )
              refuse('resource.state_conflict');
            const fresh = await upgradePrior(
              packageId,
              name,
              manifest.version,
              gate.previous() ??
                readLegacyPluginReceipt(receiptOptions(packageId)),
            );
            if (
              fresh.version !== upgrade.prior.version ||
              fresh.enabled !== upgrade.prior.enabled ||
              Boolean(fresh.overwrite) !== Boolean(upgrade.prior.overwrite) ||
              fresh.source !== upgrade.prior.source ||
              fresh.sourceId !== upgrade.prior.sourceId
            )
              refuse('resource.state_conflict');
          }
          const source = marketTarballSource('file:' + file);
          if (!source) refuse('resource.storage_unavailable');
          const staged = {
            name,
            version: manifest.version,
            source,
            origin: options.runtime.config.platformOrigin,
          };
          api.check();
          // Queued downloads can outlive an access grant. Recheck the explicit
          // selection, not the automatic plan (which may honor a prior opt-out).
          if (automatic) await automatic.validate();
          else if (manualPlanId) {
            const { identity } = row.resource;
            const {
              items: [fresh],
            } = await desktopPlan(api, options.runtime, [identity.packageId]);
            validateSelection(row, fresh, manualPlanId);
          } else {
            // Older clients/servers have no plan. Re-authorize the exact
            // selection and revision without downloading the archive again.
            await api.downloadTicket(row);
          }
          await gate.stage(staged);
          return staged;
        });
        const outcome = await pluginProgress(
          row,
          'installing_dependencies',
          (progress) =>
            options.pluginHost.install(file, name, progress, {
              version: manifest.version,
              prior: upgrade?.prior,
              check: () => {
                automatic?.check();
                api.check();
              },
            }),
        );
        try {
          await gate.admit({
            ...market,
            restartRequired: outcome.restartRequired === true,
          });
        } catch (admitError) {
          throw Object.assign(
            admitError instanceof Error
              ? admitError
              : new Error('release gate admit failed'),
            { admitDeferred: true },
          );
        }
        row.nativeRestartRequired = outcome.restartRequired === true;
        row.state = outcome.restartRequired ? 'pending_restart' : row.state;
        if (outcome.restartRequired) {
          try {
            await api.report(pluginReport(row, 'pending_restart'));
          } catch (error) {
            diagnoseResource(error, 'platform');
          }
        }
        recordResourceAudit({
          operation: upgrade ? 'plugin_upgrade' : 'plugin_install',
          kind: 'plugin',
          packageId: row.resource.identity.packageId,
          versionId: row.resource.identity.versionId,
          stage: 'plugin',
          status: 'ok',
        });
      } finally {
        try {
          await rm(directory, {
            recursive: true,
            force: true,
            maxRetries: 5,
            retryDelay: 100,
          });
        } catch (cleanupError) {
          diagnoseResource(cleanupError, 'storage');
        }
      }
    } finally {
      await gate.close();
    }
  }
  /** @type {Map<string,{fingerprint:string,etag?:string,retryPackageId?:string,expires:number}>} */
  const submissions = new Map();
  /** @typedef {{manifest:any,archive:Uint8Array,reason:string,key:string,packageId?:string,changeNotes?:string}} PreparedSubmission */
  /** @template T @param {'package'|'upload'|'submit'} stage @param {()=>Promise<T>} action */
  async function submissionStage(stage, action) {
    try {
      return await action();
    } catch (error) {
      throw Object.assign(
        error instanceof Error ? error : new Error('common.unavailable'),
        {
          code:
            /** @type {{code?:string}} */ (error)?.code ?? 'common.unavailable',
          stage,
        },
      );
    }
  }
  /** @param {PreparedSubmission} input @param {()=>Promise<void>} [assertCurrent] */
  async function sendPrepared(input, assertCurrent) {
    if (assertCurrent) await assertCurrent();
    api.check();
    if (
      !input ||
      typeof input.key !== 'string' ||
      !/^[A-Za-z0-9_-]{1,64}$/.test(input.key) ||
      typeof input.reason !== 'string' ||
      !input.reason.trim() ||
      input.reason.length > 1024 ||
      (input.changeNotes !== undefined &&
        (typeof input.changeNotes !== 'string' ||
          !input.changeNotes.trim() ||
          input.changeNotes.length > 4096)) ||
      (input.packageId !== undefined && !uuid(input.packageId)) ||
      !(input.archive instanceof Uint8Array) ||
      !['skill', 'plugin'].includes(input.manifest?.kind) ||
      !schemaValid('package', 'BilingualTags', input.manifest.localizedTags) ||
      !schemaValid('package', 'BilingualUsage', input.manifest.usage) ||
      !schemaValid('package', 'Manifest', input.manifest)
    )
      refuse('common.validation_failed');
    const bytes = Buffer.from(JSON.stringify(input.manifest));
    const { kind, name, version, artifacts } = parseStrictJson(bytes, true);
    if (bytes.length > 262144 || input.archive.length > 536870912)
      refuse('common.validation_failed');
    const { key, reason, packageId, changeNotes } = input;
    const manifestDigest = sha(bytes);
    if (
      artifacts.length !== 1 ||
      artifacts[0].sizeBytes !== input.archive.length ||
      artifacts[0].digest !== sha(input.archive)
    )
      refuse('resource.digest_mismatch');

    const archive = new Blob([new Uint8Array(input.archive)], {
      type: 'application/gzip',
    });
    const base = '/api/resource/v1/catalog/packages';
    const fingerprint = canonicalize([
      packageId ?? null,
      manifestDigest,
      reason,
      changeNotes ?? null,
    ]);
    const time = now();
    for (const [key, attempt] of submissions) {
      if (attempt.expires <= time) submissions.delete(key);
    }
    let attempt = submissions.get(key);
    if (attempt && attempt.fingerprint !== fingerprint)
      refuse('common.conflict');
    if (!attempt) {
      if (submissions.size >= 256) refuse('common.rate_limited');
      attempt = { fingerprint, expires: time + 86400000 };
      submissions.set(key, attempt);
    }
    const targetId = packageId ?? attempt.retryPackageId;
    const pack = await submissionStage('package', () =>
      targetId
        ? api.request(base + '/' + targetId, { assertCurrent })
        : api.request(base, {
            body: { name, kind, visibility: 'tenant' },
            etag: '"0"',
            key: key + 'p',
            assertCurrent,
          }),
    );
    if (
      !uuid(pack.value?.id) ||
      (targetId !== undefined && pack.value.id !== targetId) ||
      pack.value.tenantId !== who.tenantId ||
      pack.value.ownerId !== who.ownerId ||
      pack.value.kind !== kind ||
      pack.value.name !== name
    )
      refuse('common.forbidden');
    // Attach reads the current revision again on retry. The server receipt
    // fingerprints the original If-Match, including after a lost response.
    attempt.etag ??= submissionEtag(pack);
    const form = new FormData();
    form.append(
      'metadata',
      new Blob(
        [
          JSON.stringify({
            version,
            expectedDigest: manifestDigest,
            ...(changeNotes ? { changeNotes } : {}),
          }),
        ],
        {
          type: 'application/json',
        },
      ),
    );
    form.append(
      'manifest',
      new Blob([bytes], { type: 'application/json' }),
      'auriga-resource.json',
    );
    form.append('artifacts', archive, 'payload.tgz');

    let uploaded;
    try {
      const etag = attempt.etag;
      uploaded = await submissionStage('upload', () =>
        api.request(base + '/' + pack.value.id + '/versions', {
          form,
          etag,
          key: key + 'v',
          assertCurrent,
        }),
      );
    } catch (error) {
      if (
        /** @type {{code?:string}} */ (error).code ===
        'common.precondition_failed'
      ) {
        attempt.etag = undefined;
        attempt.retryPackageId = pack.value.id;
      }
      throw error;
    }
    /** @param {any} ver @returns {string} */
    function receiptPayloadDigest(ver) {
      const list = ver?.manifest?.artifacts;
      if (
        !Array.isArray(list) ||
        list.length !== 1 ||
        list[0]?.role !== 'payload' ||
        typeof list[0]?.digest !== 'string' ||
        !list[0].digest
      )
        refuse('resource.digest_mismatch');
      return list[0].digest;
    }
    const uploadedPayloadDigest = receiptPayloadDigest(uploaded.value);
    if (
      !uuid(uploaded.value?.id) ||
      uploaded.value.packageId !== pack.value.id ||
      uploaded.value.kind !== kind ||
      uploaded.value.version !== version ||
      uploaded.value.state !== 'draft' ||
      uploaded.value.digest !== manifestDigest ||
      uploadedPayloadDigest !== artifacts[0].digest
    )
      refuse('resource.digest_mismatch');
    const review = await submissionStage('submit', () =>
      api.request(
        base +
          '/' +
          pack.value.id +
          '/versions/' +
          uploaded.value.id +
          '/submissions',
        {
          body: { reason },
          etag: submissionEtag(uploaded),
          key: key + 's',
          assertCurrent,
        },
      ),
    );
    const result = review.value;
    const submittedPayloadDigest = receiptPayloadDigest(result?.version);
    if (submittedPayloadDigest !== artifacts[0].digest)
      refuse('resource.digest_mismatch');
    if (
      !uuid(result?.reviewId) ||
      result.authorId !== who.ownerId ||
      result.status !== 'pending' ||
      result.version?.id !== uploaded.value.id ||
      result.version?.packageId !== pack.value.id ||
      result.version?.kind !== kind ||
      result.version?.version !== version ||
      result.version?.digest !== manifestDigest ||
      result.version?.state !== 'pending_review'
    )
      refuse('common.validation_failed');
    return {
      packageId: pack.value.id,
      versionId: uploaded.value.id,
      state: result.version.state,
      digest: submittedPayloadDigest,
      manifestDigest,
    };
  }
  /** @param {{value:any,etag:string|null}} response */
  function submissionEtag({ value, etag }) {
    const revision = value?.revision;
    if (!Number.isSafeInteger(revision) || revision < 0)
      refuse('common.validation_failed');
    const expected = '"' + revision + '"';
    if (etag !== null && etag !== expected) refuse('common.validation_failed');
    return expected;
  }
  /** The only automatic path. Per-package work shares the same mutation queue
   * and waits for any already accepted explicit background installation.
   * @param {()=>void} sessionCheck @param {()=>Promise<any>} [resolvePlan] */
  async function distribute(
    sessionCheck,
    resolvePlan = () => desktopPlan(api, options.runtime),
  ) {
    if (portal || !options.home || !options.pluginHost)
      refuse('common.forbidden');
    const check = () => {
      sessionCheck();
      api.check();
    };
    check();
    const snapshot =
      options.pluginHost.supportsAutoInstall?.() === true
        ? await options.pluginHost.snapshot(true)
        : undefined;
    check();
    const plan = await resolvePlan();
    const results = await automaticDistribution(plan, check, async (item) => {
      if (!snapshot || options.pluginHost.supportsAutoInstall?.() !== true)
        return 'skipped';
      return serial(async () => {
        await pluginInstallTail;
        check();
        const { identity, packageId, installationMode, planId } = item;
        const { versionId } = identity;
        const { value: version } = await api.request(
          versionPath(packageId, versionId),
        );
        if (
          !openMarketVersion(version, packageId, versionId) ||
          version.digest !== identity.manifestDigest ||
          version.version !== identity.version
        )
          refuse('resource.state_conflict');
        requirePluginPlatform(
          version.manifest.artifacts?.[0]?.os,
          localPluginPlatform,
        );
        const name = version.manifest.plugin.packageName;
        const initial = snapshot.lookup(name, true);
        const receipt = await reconcilePluginRelease(packageId, check);
        const actual = await options.pluginHost.observe(name, true);
        check();
        if (
          !initial ||
          !actual ||
          [
            'state',
            'installed',
            'version',
            'owned',
            'source',
            'sourceId',
            'development',
            'enabled',
          ].some((key) => initial[key] !== actual[key])
        )
          return 'skipped';
        const missing =
          actual.state === 'not_installed' && actual.installed === false;
        const installed =
          actual.state === 'installed' &&
          actual.installed === true &&
          actual.owned === true;
        if (!installed && !missing) return 'unknown';
        // A local observation never selects a release or acknowledges the target.
        // Only the version and switch leave this device, never the source path.
        const local = (/** @type {string} */ status) =>
          validPluginVersion(actual.version) &&
          actual.version.length <= 128 &&
          typeof actual.enabled === 'boolean'
            ? { status, version: actual.version, enabled: actual.enabled }
            : 'unknown';
        if (installed && actual.development === true)
          return local('local_development');
        const market = receipt?.market;
        const managed =
          installed &&
          market &&
          market.origin === options.runtime.config.platformOrigin &&
          matchesPluginRelease(market, actual);
        // The older target does not authorize enabling a different release.
        if (managed && higherPluginVersion(actual.version, identity.version))
          return local('local_newer');
        if (item.status !== 'ready') return 'conflict';
        if (
          installationMode === 'default' &&
          (!missing ||
            receipt ||
            readLegacyPluginReceipt(receiptOptions(packageId)))
        )
          return 'skipped';

        let upgrade;
        if (installed) {
          if (!managed) return 'unknown';
          if (actual.version !== identity.version) {
            const prior = await upgradePrior(
              packageId,
              name,
              identity.version,
              receipt,
              false,
              actual,
            );
            if (prior.overwrite) refuse('resource.state_conflict');
            upgrade = { name, version: identity.version, prior };
          } else if (!currentPluginOutcome(receipt, { resource: { identity } }))
            refuse('resource.state_conflict');
        }
        check();
        installingPlugins.set(packageId, versionId);
        /** @type {any} */ let row;
        try {
          row = await api.select(
            { identity, action: 'install' },
            item.installationRevision,
            randomUUID(),
            planId,
          );
          if (
            row.resource.installationMode !== installationMode ||
            row.resource.releaseSequence !== item.releaseSequence
          )
            refuse('resource.state_conflict');
          const validate = async () => {
            check();
            const fresh = (await resolvePlan()).items.find(
              (/** @type {any} */ next) => next.packageId === packageId,
            );
            check();
            validateSelection(row, fresh, planId, installationMode);
          };
          check();
          if (missing || upgrade)
            await installPlugin(row, upgrade, {
              automatic: { name, check, validate },
            });
          if (row.pluginFailure) return 'failed';
          if (row.nativeRestartRequired) return 'unknown';
          check();
          if (
            installed &&
            actual.enabled === false &&
            installationMode === 'required'
          ) {
            const evidence = currentPluginOutcome(
              await reconcilePluginRelease(packageId, check),
              row,
            );
            const live = await options.pluginHost.observe(name, true);
            if (
              !evidence ||
              evidence.origin !== options.runtime.config.platformOrigin ||
              !matchesPluginRelease(evidence, live)
            )
              refuse('resource.state_conflict');
            if (live.enabled === false) {
              await validate();
              const result = await options.pluginHost.enableManaged(
                name,
                identity.version,
                evidence.source,
                check,
              );
              if (result.restartRequired) {
                row.nativeRestartRequired = true;
                await api.report(pluginReport(row, 'pending_restart'), check);
                return 'unknown';
              }
            }
          }
          check();
          await syncPlugins([row], {
            allowInstalling: true,
            check,
            checkReport: check,
          });
          if (row.state !== 'applied' || row.nativeRestartRequired)
            return row.state === 'failed' ? 'failed' : 'unknown';
          const evidence = currentPluginOutcome(
            await reconcilePluginRelease(packageId, check),
            row,
          );
          const live = await options.pluginHost.observe(name, true);
          check();
          return evidence?.origin === options.runtime.config.platformOrigin &&
            matchesPluginRelease(evidence, live) &&
            live.enabled === true &&
            live.active === true
            ? 'applied'
            : 'unknown';
        } catch (error) {
          check();
          if (row && !selectionChanged(error))
            await recordPluginFailure(
              row,
              'host',
              diagnoseResource(error, 'plugin').body,
            );
          throw error;
        } finally {
          installingPlugins.delete(packageId);
          invalidatePluginSync();
          options.invalidateInventory?.();
        }
      });
    });
    await api.reportDesktopResults(results, check);
    return results;
  }
  return {
    who,
    distribute,
    invalidatePluginSync,
    pluginOperation() {
      api.check();
      if (activePlugin) {
        const queued = [...installingPlugins.keys()].filter(
          (id) => id !== activePlugin?.packageId,
        );
        return queued.length ? { ...activePlugin, queued } : activePlugin;
      }
      const first = installingPlugins.entries().next().value;
      if (!first) return null;
      const queued = [...installingPlugins.keys()].filter(
        (id) => id !== first[0],
      );
      return {
        packageId: first[0],
        versionId: first[1],
        phase: 'checking_installation',
        ...(queued.length ? { queued } : {}),
      };
    },
    /** Merge only at the UI boundary. The platform owns selections and CAS
     * revisions, including explicit removals, failures and outstanding work.
     * @param {any[]} items
     * @param {any[]} [localResources] */
    panelInstallations(items, localResources = []) {
      // The async observation can be missing, stale, or based only on a manifest
      // name. Bind the panel to this scan without awaiting a version RPC.
      const pluginsByName = new Map(
        localResources
          .filter((item) => inventoryPluginEvidence(item))
          .map((item) => [item.name, inventoryPluginEvidence(item)]),
      );
      items = items.map((row) => {
        const id = row.resource.identity;
        if (id.kind !== 'plugin') return row;
        const projected = { ...row };
        delete projected.nativeResourceId;
        delete projected.nativeSourceId;
        if (!options.home || !pluginsByName.size) return projected;
        try {
          const release = currentPluginOutcome(
            readPluginReleaseReceipt(receiptOptions(id.packageId)),
            row,
          );
          if (
            !release ||
            release.origin !== options.runtime.config.platformOrigin ||
            release.version !== id.version
          )
            return projected;
          const actual = pluginsByName.get(release.name);
          if (matchesPluginRelease(release, actual)) {
            projected.nativeResourceId = 'plugin:' + release.name;
            projected.nativeSourceId = actual.sourceId;
            projected.pluginObservation = {
              state: 'installed',
              installed: true,
              enabled: actual.enabled,
              active: actual.active,
              version: actual.version,
            };
          }
        } catch {
          // An unreadable receipt cannot associate a native bundle with a selection.
        }
        return projected;
      });
      if (!desktop?.installedSkills) return items;
      api.check();
      let local;
      try {
        local = desktop.installedSkills(who.tenantId);
      } catch {
        local = new Map();
      }
      /** @param {any} row */
      const awaitingDiscovery = (row) =>
        portal &&
        row.resource.identity.kind === 'skill' &&
        row.state === 'pending_restart' &&
        desiredState(row.resource) === 'ENABLED';
      /** @type {{ installations: any[] } | undefined} */
      let committed;
      if (items.some(awaitingDiscovery)) {
        try {
          committed = desktop.readSnapshot(who);
        } catch {
          // An unreadable ledger cannot rule out an interrupted installation.
        }
      }
      const result = items.map((row) => {
        const id = row.resource.identity;
        if (id.kind !== 'skill') return row;
        const installed = local.get(id.packageId);
        local.delete(id.packageId);
        // Another login can update the installation. An old selection cannot
        // identify the bytes now on disk or authorize their removal.
        const sameRelease =
          installed &&
          canonicalize(installed.resource.identity) === canonicalize(id);
        if (
          installed &&
          (!sameRelease ||
            ['removed', 'superseded', 'disabled', 'failed'].includes(
              row.state,
            )) &&
          !['applying', 'pending_restart'].includes(row.state)
        )
          return {
            ...installed,
            localOnly: true,
            platformRevision: row.installationRevision,
            // A failed selection describes this login's last operation, not
            // the release another login successfully installed on the device.
            ...(row.state === 'failed'
              ? { lastInstallFailed: true, skillFailure: row.skillFailure }
              : {}),
          };
        // Hide redundant enable only for a complete, current portal selection.
        // A matching name or ownership marker alone cannot prove the files survived.
        const waiting = awaitingDiscovery(row);
        if (waiting) {
          if (
            sameRelease &&
            desktop?.matchesActiveSkill?.(who, recordedSkill(committed, row))
          )
            return row;
        } else if (!['applied', 'overridden'].includes(row.state)) return row;
        if (waiting || !installed)
          return {
            ...row,
            skillUnconfirmed: desktop?.skillDirectoryMissing(row)
              ? 'missing'
              : 'unknown',
            nativeResourceId: undefined,
          };
        return { ...row, nativeResourceId: installed.nativeResourceId };
      });
      for (const row of local.values())
        result.push({ ...row, localOnly: true });
      return result;
    },
    /** @param {any[]} rows */
    rememberMarketNames(rows) {
      for (const row of rows) {
        if (row?.kind !== 'plugin' || !uuid(row.id)) continue;
        const name = row.packageName ?? row.market?.packageName ?? row.name;
        if (typeof name !== 'string' || !name) continue;
        marketNames.delete(row.id);
        marketNames.set(row.id, name);
        if (marketNames.size > 1000)
          marketNames.delete(
            /** @type {string} */ (marketNames.keys().next().value),
          );
      }
    },
    /** Attach advisory eligibility for a market row or a trusted compatible
     * plan. Native writes recheck the selection and live ownership.
     * @param {any} value @param {string} pathname */
    async annotatePluginUpgrades(value, pathname) {
      const [, routePackageId, versions] = pathname.split('/');
      const rows = Array.isArray(value.items) ? value.items : [value];
      const planned = pathname === 'desktop-plan';
      if (planned) {
        for (const row of rows) {
          row.upgradeAvailable = false;
          row.upgradeOverwriteConfirm = false;
          delete row.overwriteSourceId;
          delete row.upgradeFromVersion;
          delete row.localObservation;
          delete row.packageName;
        }
      }
      if (!options.pluginHost) return;
      /** @type {any} */ let versionPack;
      if (versions === 'versions' && uuid(routePackageId)) {
        try {
          if (installingPlugins.has(routePackageId)) return;
          versionPack = (await api.request(catalogBase + routePackageId)).value;
          if (!openMarketPackage(versionPack, routePackageId)) return;
        } catch {
          return;
        }
      }
      if (
        !planned &&
        !versionPack &&
        !rows.some((/** @type {any} */ row) => row?.kind === 'plugin')
      )
        return;
      const snapshot = await options.pluginHost
        .snapshot?.(planned)
        .catch(() => undefined);
      api.check();
      if (!snapshot) return;
      const annotate = async (/** @type {any} */ row) => {
        try {
          const pack = versions ? versionPack : row;
          const packageId = planned ? row.packageId : pack?.id;
          const versionId = planned
            ? row.identity?.versionId
            : versions
              ? row.id
              : row.defaultVersionId;
          if (
            !uuid(packageId) ||
            !uuid(versionId) ||
            (planned
              ? row.status !== 'ready' || row.identity?.packageId !== packageId
              : !openMarketPackage(pack, packageId)) ||
            installingPlugins.has(packageId)
          )
            return;
          // A compatible plan contains no npm name. Use a local receipt or
          // known mapping only as a hint to avoid probing uninstalled rows.
          // The exact candidate manifest and live host still decide eligibility.
          const receipt =
            planned && options.home ? upgradeReceipt(packageId) : undefined;
          if (planned) {
            const hint =
              receipt?.market?.name ??
              receipt?.legacy?.name ??
              pluginNames.get(packageId);
            if (hint && snapshot.lookup(hint, true)?.installed !== true) return;
            if (!hint && !receipt) {
              if (!snapshot.resources?.length) return;
              const slug = marketNames.get(packageId)?.split('/').pop();
              if (
                !slug ||
                !snapshot.resources.some(
                  (/** @type {any} */ local) =>
                    local.name?.split('/').pop() === slug,
                )
              ) {
                // Unresolved: a later authorized exact-version lookup may
                // identify an installed npm package even for unrelated slugs.
                delete row.upgradeAvailable;
                delete row.upgradeOverwriteConfirm;
                return;
              }
            }
          }
          const detail =
            versions || pathname !== 'packages'
              ? versions
                ? row
                : (await api.request(versionPath(packageId, versionId))).value
              : undefined;
          if (detail && !openMarketVersion(detail, packageId, versionId))
            return;
          if (
            planned &&
            (!detail ||
              detail.digest !== row.identity.manifestDigest ||
              detail.version !== row.identity.version)
          )
            return;
          // An old install receipt describes the previous payload. Filling in
          // a missing name from it suppresses the panel's manifest lookup and
          // can misidentify a newer release. Let the panel resolve short rows.
          const name =
            detail?.manifest?.plugin?.packageName ??
            row.packageName ??
            row.market?.packageName;
          if (!marketPluginName(name)) return;
          row.packageName = name;
          // Installation is a native fact. Provenance only gates the update below.
          const actual = snapshot.lookup(name);
          if (actual) {
            const {
              state,
              installed,
              version: localVersion,
              enabled,
              active,
            } = actual;
            row.localObservation = {
              state,
              installed,
              version: localVersion,
              enabled,
              active,
            };
          }
          requirePluginPlatform(
            detail
              ? detail.manifest.artifacts?.[0]?.os
              : (row.market?.os ?? 'any'),
            localPluginPlatform,
          );
          const version = detail?.version ?? row.market?.version;
          if (typeof version !== 'string') return;
          const old = await upgradePrior(
            packageId,
            name,
            version,
            planned
              ? receipt
              : options.home
                ? upgradeReceipt(packageId)
                : undefined,
            pathname !== 'packages' && !Array.isArray(value.items),
            snapshot.lookup(name, true) ?? { state: 'unknown' },
          );
          if (planned) {
            const { value: current } = await api.request(
              catalogBase + packageId,
            );
            if (
              !openMarketPackage(current, packageId) ||
              installingPlugins.has(packageId)
            )
              return;
          }
          row.packageName = name;
          row.upgradeAvailable = true;
          row.upgradeFromVersion = old.version;
          delete row.overwriteSourceId;
          if (old.overwrite) {
            row.upgradeOverwriteConfirm = true;
            if (old.sourceId) row.overwriteSourceId = old.sourceId;
          } else if (!planned) delete row.upgradeOverwriteConfirm;
          row.localObservation = {
            state: 'installed',
            installed: true,
            version: old.version,
            enabled: old.enabled,
            active: old.active,
          };
        } catch {
          /* Unavailable scope/provenance/inventory is not eligibility. */
        }
      };
      // A plan contains immutable identities only. Fetch exact candidate
      // details with bounded concurrency and share one fresh host snapshot.
      if (planned) {
        for (let i = 0; i < rows.length; i += 4) {
          api.check();
          await Promise.all(rows.slice(i, i + 4).map(annotate));
        }
      } else {
        for (const row of rows) await annotate(row);
      }
      api.check();
    },
    /** @param {{reconcile?:boolean}} [readOptions] */
    async list({ reconcile: performReconcile = true } = {}) {
      api.check();
      const activeListing = performReconcile
        ? listing
        : (listingReadOnly ?? listing);
      if (activeListing) {
        const result = await activeListing;
        api.check();
        return cloneListing(result);
      }
      // Run read-only list/reconcile outside the mutation serial queue so
      // slow background refreshes never starve explicit install/apply actions.
      const pending = (async () => {
        api.check();
        let pendingRestart = false;
        // Apply the persisted restriction before any potentially failing refresh.
        const cachedPersonal = await enforcePersonalPolicy();
        let items;
        const personalPluginsAllowed = api.personalPluginsAllowed();
        try {
          items = await api.list();
        } catch (error) {
          if (
            !api.personalPluginsAllowed() &&
            /** @type {any} */ (error).code === 'common.unavailable'
          ) {
            return {
              identity: who,
              items: [],
              sharedAvailable: false,
              sharedUnavailableReason: 'platform_offline',
              offline: true,
              reportPending: true,
              allowPersonalPlugins: false,
              blockedPersonalPlugins: cachedPersonal.blocked,
              personalPluginPolicyPendingRestart:
                cachedPersonal.restartRequired === true,
            };
          }
          throw error;
        }
        if (personalPluginsAllowed !== api.personalPluginsAllowed()) {
          invalidatePluginSync();
          options.invalidateInventory?.();
        }
        items = attachPluginFailures(items);
        items = pluginSnapshot(items);
        let hostBusy = false;
        /** @type {ReturnType<ReturnType<typeof desktopSkills>['awaitingGuardian']> | undefined} */
        let waiting;
        let waitExpired = false,
          localApplying = false,
          personal,
          synchronized;
        try {
          let candidates = preparationCandidates(
            items.filter((r) => r.resource.identity.kind !== 'plugin'),
          );
          try {
            waiting = desktop?.awaitingGuardian(who, candidates);
          } catch (error) {
            if (!(/** @type {any} */ (error).guardianWaitExpired)) throw error;
            const waitFailure = desktop?.failGuardianWait(who, candidates);
            if (waitFailure?.failedPackageIds?.length) {
              const traceId = randomUUID().replaceAll('-', '');
              const reason = waitFailure.reason || 'local_apply_timeout';
              const detail = waitFailure.detail;
              recordResourceAudit({
                operation: 'skill_guardian_wait',
                kind: 'skill',
                stage: 'guardian',
                status: 'error',
                reason,
                ...(detail ? { detail } : {}),
                traceId,
              });
              for (const pkgId of waitFailure.failedPackageIds) {
                const matched = candidates.find(
                  (c) => c.resource.identity.packageId === pkgId,
                );
                skillFailures.set(pkgId, {
                  reason,
                  stage: 'guardian',
                  trace_id: traceId,
                  ...(detail ? { detail } : {}),
                  selectionRevision: matched?.selectionRevision ?? 0,
                  generation: matched?.generation ?? 0,
                });
              }
            }
            waitExpired = true;
          }
          if (!waiting && !waitExpired) {
            if (performReconcile) {
              try {
                // No rows means this account makes no changes to the local selection.
                if (candidates.length) await finish();
              } catch (error) {
                if (!occupied(error)) throw error;
                pendingRestart = true;
              }
              if (
                !pendingRestart &&
                candidates.length &&
                desktop?.needsPreparation(who, candidates)
              ) {
                const prepared = await prepareRows(candidates);
                candidates = prepared.candidates;
                pendingRestart = false;
                if (candidates.length) await finish();
              }
              waiting = desktop?.awaitingGuardian(who, candidates);
            } else if (candidates.length) {
              // Keep GET /installations lock-free: never acquire host.lock.d on UI reads.
              // Trigger background reconciliation asynchronously when local state lags.
              const snapshot = desktop?.readSnapshot
                ? desktop.readSnapshot(who)
                : undefined;
              const staleLocal =
                !snapshot ||
                candidates.some(
                  (r) =>
                    !snapshot.installations.some(
                      (/** @type {any} */ old) =>
                        old.selectionRevision === r.selectionRevision &&
                        old.generation === r.generation &&
                        old.installationRevision === r.installationRevision &&
                        canonicalize(old.resource.identity) ===
                          canonicalize(r.resource.identity),
                    ),
                );
              if (staleLocal)
                void this.reconcile({ changed: true }).catch(() => {});
            }
          }
          personal = await enforcePersonalPolicy();
          if (!waiting)
            synchronized = await syncReports(items, performReconcile);
          if (performReconcile && !waiting && !pendingRestart)
            localApplying = !!desktop
              ?.read(who)
              ?.installations.some(
                (/** @type {any} */ r) =>
                  desiredState(r.resource) === 'ENABLED' &&
                  r.state === 'applying' &&
                  (r.resource.identity.kind !== 'plugin' ||
                    !items.some(
                      (item) =>
                        item.resource.identity.packageId ===
                          r.resource.identity.packageId &&
                        item.state !== 'applying',
                    )),
              );
        } catch (error) {
          if (/** @type {any} */ (error).hostLockOccupied !== true) throw error;
          hostBusy = true;
          synchronized = undefined;
        }
        personal ??= await enforcePersonalPolicy();
        const intent = typeof waiting === 'object' ? waiting : undefined;
        const restartIds = new Set(intent?.packageIds);
        const restartAvailable = desktopSkillRestartAvailable();
        // Only overlay "applying" when the host is contended or guardian wait is
        // active. Lock-free reads (reconcile:false) must keep authoritative state.
        if (synchronized == null) {
          if (hostBusy || waiting) {
            synchronized = {
              items: items.map((r) =>
                r.resource.identity.kind !== 'plugin' &&
                desiredState(r.resource) === 'ENABLED' &&
                !r.pluginFailure
                  ? {
                      ...r,
                      state: 'applying',
                      ...(intent &&
                      restartIds.has(r.resource.identity.packageId)
                        ? {
                            activationRestart:
                              intent.activationRestartRequestId &&
                              !restartAvailable
                                ? 'unavailable'
                                : intent.activationRestart,
                            ...(restartAvailable
                              ? {
                                  activationRestartRequestId:
                                    intent.activationRestartRequestId,
                                }
                              : {}),
                          }
                        : {}),
                    }
                  : r,
              ),
              reportPending: hostBusy,
            };
          } else {
            synchronized = { items, reportPending: false };
          }
        }
        synchronized = {
          ...synchronized,
          items: attachSkillFailures(synchronized.items),
        };
        // UI polls must not postpone the worker that switches files and retries reports.
        if (performReconcile) {
          fastFollow = hostBusy || waiting === true || localApplying;
          // Back off contention without delaying explicit reads.
          busyRefreshes = hostBusy ? busyRefreshes + 1 : 0;
          const refreshDelay = hostBusy
            ? Math.min(30000, 1000 * 2 ** Math.min(busyRefreshes - 1, 5))
            : fastFollow
              ? 1000
              : 60000;
          nextRefresh = now() + refreshDelay;
          failures = 0;
          retryAfter = 0;
        }
        return {
          identity: who,
          sharedAvailable: !!desktop,
          sharedUnavailableReason:
            storageReason ?? (!desktop ? 'guardian_missing' : undefined),
          pendingRestart,
          hostBusy,
          allowPersonalPlugins: api.personalPluginsAllowed(),
          policyCacheUnavailable: api.policyCacheUnavailable(),
          blockedPersonalPlugins: personal.blocked,
          personalPluginPolicyPendingRestart: personal.restartRequired === true,
          ...synchronized,
        };
      })();
      if (performReconcile) listing = pending;
      else listingReadOnly = pending;
      try {
        const result = await pending;
        api.check();
        return cloneListing(result);
      } finally {
        if (performReconcile && listing === pending) listing = undefined;
        if (!performReconcile && listingReadOnly === pending)
          listingReadOnly = undefined;
      }
    },
    /** @param {{changed?:boolean}} [event] */
    async reconcile({ changed = false } = {}) {
      if (now() < retryAfter) {
        if (!changed || backoffBypassed) return;
        backoffBypassed = true;
      } else backoffBypassed = false;
      if (!changed && now() < nextRefresh) return;
      if (changed) {
        invalidatePluginSync();
        options.pluginHost?.invalidate?.();
      }
      try {
        const result = await this.list();
        while (pluginSyncTask) await pluginSyncTask;
        api.check();
        if (result.offline)
          throw Object.assign(new Error('offline'), {
            code: 'common.unavailable',
          });
      } catch (error) {
        retryAfter =
          now() + Math.min(300000, 60000 * 2 ** Math.min(failures++, 3));
        throw error;
      }
    },
    /** @param {{packageId:string,versionId:string,action:string,revision:number,key:string,confirmation?:string,upgrade?:true,overwriteFromVersion?:string,overwriteSourceId?:string}} input @param {boolean} [deferPlugin] */
    apply(input, deferPlugin = false) {
      return serial(async () => {
        fastFollow = true;
        nextRefresh = now() + 1000;
        await enforcePersonalPolicy();
        if (
          !uuid(input.packageId) ||
          !uuid(input.versionId) ||
          !['install', 'enable', 'disable', 'remove'].includes(input.action) ||
          (input.upgrade !== undefined &&
            (input.upgrade !== true || input.action !== 'install')) ||
          (input.overwriteFromVersion !== undefined &&
            (input.upgrade !== true ||
              !validPluginVersion(input.overwriteFromVersion))) ||
          (input.overwriteSourceId !== undefined &&
            (input.overwriteFromVersion === undefined ||
              !validOverwriteSourceId(input.overwriteSourceId))) ||
          !Number.isSafeInteger(input.revision) ||
          input.revision < 0 ||
          !/^[A-Za-z0-9_-]{1,64}$/.test(input.key)
        )
          refuse('common.validation_failed');
        let identity;
        let targetVersion;
        /** @type {{name:string,version:string,prior:any}|undefined} */ let upgrade;
        if (['disable', 'remove'].includes(input.action)) {
          const existing = (await api.list()).find(
            (r) =>
              r.resource.identity.packageId === input.packageId &&
              r.resource.identity.versionId === input.versionId,
          );
          if (!existing) refuse('common.not_found');
          if (existing.installationRevision !== input.revision)
            refuse('common.precondition_failed');
          if (existing.resource.identity.kind === 'plugin' && !portal) {
            // Native controls own disable/remove. Acknowledge their completed
            // change even for a historical required assignment. A catalog
            // request alone cannot mutate an arbitrary local bundle.
            if (
              !options.pluginHost ||
              !options.home ||
              installingPlugins.has(input.packageId)
            )
              refuse('resource.state_conflict');
            const evidence = currentPluginOutcome(
              await reconcilePluginRelease(input.packageId),
              existing,
            );
            if (
              !evidence ||
              evidence.origin !== options.runtime.config.platformOrigin
            )
              refuse('common.forbidden');
            const live = await options.pluginHost.observe(evidence.name, true);
            api.check();
            if (
              input.action === 'remove'
                ? live?.state !== 'not_installed' || live.installed !== false
                : !matchesPluginRelease(evidence, live) ||
                  live.enabled !== false
            )
              refuse('resource.state_conflict');
            const state = input.action === 'remove' ? 'removed' : 'disabled';
            await api.report(pluginReport(existing, state));
            return { installation: { ...existing, state }, accepted: true };
          }
          if (existing.resource.installationMode === 'required')
            refuse('resource.installation_required');
          identity = existing.resource.identity;
        } else {
          const { value: version } = await api.request(
            '/api/resource/v1/catalog/packages/' +
              input.packageId +
              '/versions/' +
              input.versionId,
          );
          if (
            version.packageId !== input.packageId ||
            version.id !== input.versionId ||
            !['skill', 'plugin'].includes(version.kind) ||
            version.state !== 'published'
          )
            refuse('common.validation_failed');
          targetVersion = version;
          if (version.kind === 'plugin')
            requirePluginPlatform(
              version.manifest?.artifacts?.[0]?.os,
              localPluginPlatform,
            );
          const name = version.manifest?.name;
          if (typeof name !== 'string') refuse('common.validation_failed');
          const conflicts = [];
          if (
            version.kind === 'skill' &&
            typeof options.privateSkills.list === 'function'
          )
            for (const item of await options.privateSkills.list())
              if (item.name === name && item.enabled)
                conflicts.push({ provider: 'private', name });
          if (
            version.kind === 'skill' &&
            typeof options.host.inspect === 'function'
          ) {
            const observed = await options.host.inspect(name);
            const ownsShared =
              observed.some(
                (/** @type {any} */ item) => item.provider === 'auriga-shared',
              ) &&
              (await api.list()).some(
                (r) => r.resource.identity.packageId === input.packageId,
              );
            for (const item of observed)
              if (item.provider !== 'auriga-shared' || !ownsShared)
                conflicts.push({
                  provider: String(item.provider ?? 'unknown'),
                  name,
                  ...(typeof item.path === 'string' ? { path: item.path } : {}),
                });
          }
          conflicts.sort((a, b) =>
            canonicalize(a).localeCompare(canonicalize(b)),
          );
          if (conflicts.length) {
            const proof = canonicalize({
              who,
              packageId: input.packageId,
              versionId: input.versionId,
              revision: input.revision,
              conflicts,
            });
            const prior =
              input.confirmation && confirmations.get(input.confirmation);
            if (!prior || prior.proof !== proof || prior.expires < Date.now()) {
              for (const [key, value] of confirmations)
                if (value.expires < Date.now()) confirmations.delete(key);
              if (confirmations.size >= 128) refuse('common.conflict');
              const confirmation = globalThis.crypto.randomUUID();
              confirmations.set(confirmation, {
                proof,
                expires: Date.now() + 300000,
              });
              return { confirmationRequired: true, confirmation, conflicts };
            }
          }
          identity = {
            tenantId: who.tenantId,
            kind: version.kind,
            packageId: input.packageId,
            versionId: input.versionId,
            version: version.version,
            manifestDigest: version.digest,
          };
        }
        if (identity.kind === 'plugin' && input.action !== 'install')
          refuse('common.forbidden');
        if (input.upgrade === true && identity.kind !== 'plugin')
          refuse('common.forbidden');
        if (identity.kind === 'plugin') {
          if (installingPlugins.has(input.packageId))
            refuse('resource.state_conflict');
          const name = targetVersion?.manifest?.plugin?.packageName;
          if (!marketPluginName(name) || !options.pluginHost)
            refuse('resource.state_conflict');
          const receipt = await reconcilePluginRelease(input.packageId);
          const exact = currentPluginOutcome(receipt, {
            resource: { identity },
          });
          if (
            exact?.name === name &&
            exact.version === identity.version &&
            exact.origin === options.runtime.config.platformOrigin &&
            matchesPluginRelease(
              exact,
              await options.pluginHost.observe(name, true),
            )
          ) {
            if (input.overwriteFromVersion !== undefined)
              refuse('resource.state_conflict');
            const row = (await api.list()).find(
              (r) =>
                desiredState(r.resource) === 'ENABLED' &&
                canonicalize(r.resource.identity) === canonicalize(identity),
            );
            if (!row) refuse('resource.state_conflict');
            await syncPlugins([row]);
            api.check();
            return { installation: row, accepted: true };
          }
          if (input.upgrade === true) {
            const { value: pack } = await api.request(
              catalogBase + input.packageId,
            );
            if (
              !openMarketPackage(pack, input.packageId) ||
              !openMarketVersion(
                targetVersion,
                input.packageId,
                input.versionId,
              )
            )
              refuse('resource.state_conflict');
            const prior = await upgradePrior(
              input.packageId,
              name,
              identity.version,
              receipt ??
                readLegacyPluginReceipt(receiptOptions(input.packageId)),
            );
            // Consent refers to the exact installed version shown by the panel,
            // including build metadata. Never upgrade a newer local copy on stale consent.
            if (
              (prior.overwrite || input.overwriteFromVersion !== undefined) &&
              (prior.version !== input.overwriteFromVersion ||
                prior.sourceId !== input.overwriteSourceId)
            )
              refuse('resource.state_conflict');
            upgrade = { name, version: identity.version, prior };
          } else {
            const actual = await options.pluginHost.observe(name, true);
            if (actual?.state !== 'not_installed' || actual.installed !== false)
              refuse('resource.state_conflict');
          }
        }
        if (identity.kind !== 'plugin') {
          if (!desktop)
            throw resourceFailure(
              'resource.storage_unavailable',
              'guardian_missing',
              'storage',
            );
          await resourceStage('storage', () =>
            waitForHostAvailability(
              () => desktop?.available(),
              () => api.check(),
            ),
          );
        }
        requireSchema('UnifiedResourceIdentity', identity);
        /** @type {string|undefined} */ let desktopPlanId;
        if (
          identity.kind === 'plugin' &&
          !portal &&
          process.env.AURIGA_DESKTOP_DSH_VERSION &&
          options.runtime.operations?.some(
            (/** @type {any} */ op) => op.operation === 'UnifiedDesktopPlan',
          )
        ) {
          try {
            const plan = await desktopPlan(api, options.runtime, [
              identity.packageId,
            ]);
            const target = plan.items[0];
            if (
              target?.status !== 'ready' ||
              canonicalize(target.identity) !== canonicalize(identity)
            )
              refuse('resource.state_conflict');
            desktopPlanId = target.planId;
          } catch (error) {
            // A server predating compatibility plans still enforces its own
            // exact default-release check on the original manual selection.
            if (/** @type {any} */ (error).code !== 'common.not_found')
              throw error;
          }
        }
        const row = await api.select(
          { identity, action: input.action },
          input.revision,
          input.key,
          desktopPlanId,
        );
        // A successful explicit action proves recovery; stale network backoff
        // must not delay this new installation's guardian follow-up.
        failures = 0;
        retryAfter = 0;
        if (identity.kind === 'plugin') {
          if (deferPlugin) {
            // Return 202 immediately after platform selection; download & install
            // run serially in the background with progress reported via /plugin-progress.
            const pkgId = row.resource.identity.packageId;
            const queuedBehind = installingPlugins.size > 0;
            installingPlugins.set(pkgId, row.resource.identity.versionId);
            activePlugin ??= {
              packageId: pkgId,
              versionId: row.resource.identity.versionId,
              phase: 'downloading',
            };
            const prefetched =
              queuedBehind && activePrefetches < MAX_CONCURRENT_PREFETCH
                ? (() => {
                    activePrefetches++;
                    return prefetchPlugin(row).finally(() => {
                      activePrefetches = Math.max(0, activePrefetches - 1);
                    });
                  })()
                : undefined;
            prefetched?.catch(() => {});
            pluginInstallTail = pluginInstallTail
              .catch(() => {})
              .then(async () => {
                try {
                  await installPlugin(row, upgrade, {
                    prefetched,
                    manualPlanId: desktopPlanId,
                  });
                  await syncPlugins([row], { allowInstalling: true });
                } catch (error) {
                  if (/** @type {any} */ (error)?.admitDeferred === true) {
                    // Native install already succeeded; do not mark host/cloud as failed
                    // so subsequent reconcilePluginRelease + gate.settle() can converge cleanly.
                    diagnoseResource(error, 'storage');
                  } else {
                    try {
                      await recordPluginFailure(
                        row,
                        'host',
                        diagnoseResource(error, 'host').body,
                      );
                    } catch {
                      diagnoseResource(error, 'host');
                    }
                  }
                } finally {
                  installingPlugins.delete(pkgId);
                  invalidatePluginSync();
                  options.invalidateInventory?.();
                  if (activePlugin?.packageId === pkgId)
                    activePlugin = undefined;
                }
              });
            return { installation: row, accepted: true };
          }
          await installPlugin(row, upgrade, { manualPlanId: desktopPlanId });
          const rows = [row];
          await syncPlugins(rows);
          return { installation: row, accepted: true };
        }
        const rows = await api.list();
        if (
          input.action === 'remove' &&
          !rows.some((r) => r.resource.identity.packageId === input.packageId)
        )
          rows.push(row);
        if (
          !rows.some(
            (r) =>
              canonicalize(r.resource.identity) === canonicalize(identity) &&
              r.installationRevision === row.installationRevision,
          )
        )
          refuse('common.conflict');
        try {
          const { candidates } = await prepareRows(
            rows.filter((r) => r.resource.identity.kind !== 'plugin'),
          );
          const selected = rows.find(
            (item) => item.resource.identity.packageId === input.packageId,
          );
          if (selected?.pluginFailure || !candidates.length)
            return {
              installation: selected?.pluginFailure ? selected : row,
              accepted: true,
            };
          await finish();
        } catch (error) {
          if (!occupied(error)) {
            if (portal && row.state === 'applying' && !selectionChanged(error))
              await api.report(pluginReport(row, 'failed')).catch(() => {});
            throw error;
          }
          if (identity.kind === 'plugin')
            throw resourceFailure(
              'resource.storage_unavailable',
              'storage_unavailable',
              'storage',
            );
          await api.report({
            clientId: who.hostId,
            identity: row.resource.identity,
            installationRevision: row.installationRevision,
            selectionRevision: row.selectionRevision,
            generation: row.generation,
            observedGeneration: row.generation,
            state: 'pending_restart',
            reportSource: 'member',
            observedAt: new Date().toISOString(),
            errorCode: 'resource.apply_failed',
          });
          return {
            installation: { ...row, state: 'pending_restart' },
            accepted: true,
          };
        } finally {
          if (identity.kind !== 'plugin') options.invalidateInventory?.();
        }
        const latest = await api.list();
        await enforcePersonalPolicy();
        await syncPlugins(latest);
        const synchronized = await syncReports(latest);
        return {
          installation:
            synchronized.items.find(
              (r) => r.resource.identity.packageId === input.packageId,
            ) ?? row,
          accepted: true,
          reportPending: synchronized.reportPending,
        };
      });
    },
    /** @param {string} packageId @param {string} preset */
    observe(packageId, preset) {
      return serial(async () => {
        await finish();
        const rows = await api.list(),
          row = rows.find((r) => r.resource.identity.packageId === packageId);
        if (!row) refuse('common.not_found');
        if (desiredState(row.resource) !== 'ENABLED') refuse('common.conflict');
        const name = row.resource.envelope.statement.name,
          observed = await options.host.observe(name, preset);
        api.check();
        const expected = options.home
          ? join(options.home, 'auriga/skills-active/current', name, 'SKILL.md')
          : undefined;
        const matches =
          expected &&
          typeof observed.path === 'string' &&
          resolve(observed.path) === resolve(expected) &&
          observed.provider === 'auriga-shared';
        const disk = desktop?.read(who),
          local = disk?.installations.find(
            (/** @type {any} */ i) =>
              i.resource.identity.packageId === packageId,
          );
        const byteProof = desktop?.confirm(who, row);
        const confirmed =
          matches &&
          local &&
          local.installationRevision === row.installationRevision &&
          ['pending_restart', 'applied'].includes(local.state) &&
          byteProof?.contentDigest === observed.contentDigest;
        const state =
          observed.state === 'observed'
            ? confirmed
              ? 'applied'
              : matches
                ? 'pending_restart'
                : 'overridden'
            : 'pending_restart';
        const report = {
          clientId: who.hostId,
          identity: row.resource.identity,
          installationRevision: row.installationRevision,
          selectionRevision: row.selectionRevision,
          generation: row.generation,
          observedGeneration: row.generation,
          state,
          reportSource: 'member',
          observedAt: new Date().toISOString(),
        };
        await api.report(report);
        desktop?.acknowledge(who, report);
        return { state, source: observed };
      });
    },
    /** Only owned matching packages are offered as existing submission targets.
     * @param {string} snapshotId */
    async targets(snapshotId) {
      const frozen = await options.privateSkills.frozen(snapshotId),
        items = [];
      let cursor;
      const seen = new Set();
      for (let page = 0; page < 1000; page++) {
        const result = await api.request(
          '/api/resource/v1/catalog/packages?' +
            new URLSearchParams({
              kind: 'skill',
              limit: '200',
              ...(cursor ? { cursor } : {}),
            }),
        );
        if (
          !Array.isArray(result.value.items) ||
          result.value.items.length > 200
        )
          refuse('common.validation_failed');
        for (const pack of result.value.items) {
          if (
            pack.kind === 'skill' &&
            pack.ownerId === who.ownerId &&
            pack.tenantId === who.tenantId &&
            pack.name === frozen.name
          ) {
            if (!uuid(pack.id) || seen.has(pack.id))
              refuse('common.validation_failed');
            seen.add(pack.id);
            items.push({ id: pack.id, name: pack.name });
          }
        }
        if (!result.value.nextCursor) return { items };
        if (result.value.nextCursor === cursor)
          refuse('common.validation_failed');
        cursor = result.value.nextCursor;
      }
      refuse('common.validation_failed');
    },
    /** Explicit upload of an immutable snapshot, never of a subsequently edited private bundle.
     * @param {{snapshotId:string,version:string,license:string,author:string,reason:string,permissions:any,key:string,packageId?:string,displayName?:any,description?:any}} input */
    submit(input) {
      return serial(async () => {
        api.check();
        const frozen = await options.privateSkills.frozen(input.snapshotId);
        const { [submissionManifestName]: source, ...files } = frozen.files;
        const market = readSubmissionMarket(
          source === undefined ? undefined : Buffer.from(source),
          { kind: 'skill', name: frozen.name },
        );
        const archive = packSkill(files, frozen);
        const manifest = {
          schemaVersion: 1,
          kind: 'skill',
          name: frozen.name,
          ...(input.displayName ? { displayName: input.displayName } : {}),
          version: input.version,
          description: input.description ?? frozen.description,
          author: { displayName: input.author },
          license: input.license,
          permissions: input.permissions,
          runtimes: [],
          ...market,
          artifacts: [
            {
              id: 'payload',
              role: 'payload',
              digest: sha(archive),
              sizeBytes: archive.length,
              mediaType: 'application/gzip',
              os: 'any',
              arch: 'any',
            },
          ],
          signature: { mode: 'detached', algorithm: 'Ed25519' },
          skill: {
            entry: 'SKILL.md',
            contentProfile: 'text-only',
            dshVersionRange: '>=0.3.0-rc.3',
          },
        };
        return sendPrepared({ ...input, manifest, archive });
      });
    },
    /** Trusted host callers submit only a prepared immutable payload.
     * @param {PreparedSubmission} input @param {()=>Promise<void>} [assertCurrent] */
    submitPrepared(input, assertCurrent) {
      return serial(() => sendPrepared(input, assertCurrent));
    },
    /** List catalog packages owned by the current authenticated member.
     * @param {'plugin'|'skill'|undefined} [kind] @param {()=>Promise<void>} [assertCurrent] */
    async ownedPackages(kind, assertCurrent) {
      if (assertCurrent) await assertCurrent();
      api.check();
      const items = [];
      let cursor;
      const seen = new Set();
      for (let page = 0; page < 20; page++) {
        const result = await api.request(
          '/api/resource/v1/catalog/packages?' +
            new URLSearchParams({
              ...(kind ? { kind } : {}),
              limit: '200',
              ...(cursor ? { cursor } : {}),
            }),
          { assertCurrent },
        );
        if (
          !Array.isArray(result.value?.items) ||
          result.value.items.length > 200
        )
          refuse('common.validation_failed');
        for (const pack of result.value.items) {
          if (
            ['plugin', 'skill'].includes(pack.kind) &&
            (!kind || pack.kind === kind) &&
            pack.ownerId === who.ownerId &&
            pack.tenantId === who.tenantId &&
            uuid(pack.id) &&
            !seen.has(pack.id)
          ) {
            seen.add(pack.id);
            let publishedVersion =
              pack.latestVersion?.publishedVersion ??
              pack.market?.version ??
              null;
            let latestVersion = pack.latestVersion?.version ?? null;
            let latestState = pack.latestVersion?.state ?? null;
            let description =
              pack.latestVersion?.description ?? pack.market?.description ?? '';
            let versionsComplete = !!pack.latestVersion;
            if (!pack.latestVersion) {
              try {
                let vCursor;
                const vSeen = new Set();
                /** @type {any} */
                let newest;
                for (let vPage = 0; vPage < 20; vPage++) {
                  const verRes = await api.request(
                    `/api/resource/v1/catalog/packages/${pack.id}/versions?` +
                      new URLSearchParams({
                        limit: '50',
                        ...(vCursor ? { cursor: vCursor } : {}),
                      }),
                    { assertCurrent },
                  );
                  const vers = Array.isArray(verRes.value?.items)
                    ? verRes.value.items
                    : [];
                  if (vers.length) newest = vers.at(-1);
                  if (pack.defaultVersionId && !publishedVersion) {
                    const def = vers.find(
                      (/** @type {any} */ v) =>
                        v.id === pack.defaultVersionId &&
                        v.state === 'published',
                    );
                    if (def?.version) publishedVersion = def.version;
                  }
                  const nextV = verRes.value?.nextCursor;
                  if (!nextV) {
                    versionsComplete = true;
                    break;
                  }
                  if (vSeen.has(nextV)) break;
                  vSeen.add(nextV);
                  vCursor = nextV;
                }
                if (versionsComplete && newest) {
                  latestVersion = newest.version ?? latestVersion;
                  latestState = newest.state ?? latestState;
                  description = newest.manifest?.description ?? description;
                }
                if (pack.defaultVersionId && !publishedVersion) {
                  const defRes = await api.request(
                    `/api/resource/v1/catalog/packages/${pack.id}/versions/${pack.defaultVersionId}`,
                    { assertCurrent },
                  );
                  if (
                    defRes.value?.state === 'published' &&
                    typeof defRes.value?.version === 'string'
                  )
                    publishedVersion = defRes.value.version;
                }
              } catch {
                /* Keep package-level metadata when per-package version read fails. */
              }
            }
            items.push({
              packageId: pack.id,
              kind: pack.kind,
              name: pack.name,
              visibility: pack.visibility,
              enabled: !!pack.enabled,
              defaultVersionId: pack.defaultVersionId ?? null,
              publishedVersion,
              latestVersion,
              latestState,
              versionsComplete,
              description,
            });
          }
        }
        if (!result.value.nextCursor) return { items, complete: true };
        if (result.value.nextCursor === cursor)
          refuse('common.validation_failed');
        cursor = result.value.nextCursor;
      }
      return { items, complete: false };
    },
    /** List versions and package detail for a catalog package visible to the current user.
     * @param {string} packageId @param {()=>Promise<void>} [assertCurrent] */
    async packageVersions(packageId, assertCurrent) {
      if (assertCurrent) await assertCurrent();
      api.check();
      const pkgRes = await api.request(
        `/api/resource/v1/catalog/packages/${packageId}`,
        { assertCurrent },
      );
      const versions = [];
      let cursor;
      const seen = new Set();
      let complete = false;
      for (let page = 0; page < 20; page++) {
        const res = await api.request(
          `/api/resource/v1/catalog/packages/${packageId}/versions?` +
            new URLSearchParams({
              limit: '50',
              ...(cursor ? { cursor } : {}),
            }),
          { assertCurrent },
        );
        const batch = Array.isArray(res.value?.items) ? res.value.items : [];
        for (const v of batch) {
          versions.push({
            versionId: v.id,
            version: v.version,
            state: v.state,
            revision: v.revision,
            digest: v.digest ?? null,
            reviewId: v.reviewId ?? null,
            changeNotes: v.changeNotes ?? null,
            createdAt: v.createdAt ?? null,
          });
        }
        const next = res.value?.nextCursor;
        if (!next) {
          complete = true;
          break;
        }
        if (seen.has(next)) break;
        seen.add(next);
        cursor = next;
      }
      const p = pkgRes.value ?? {};
      return {
        packageId: p.id ?? packageId,
        name: p.name ?? '',
        kind: p.kind ?? '',
        ownerId: p.ownerId ?? '',
        visibility: p.visibility ?? '',
        enabled: !!p.enabled,
        archived: !!p.archived,
        revision: p.revision,
        defaultVersionId: p.defaultVersionId ?? null,
        versions,
        complete,
      };
    },
    /** Cancel a pending_review submission owned by the current user (returns to draft).
     * @param {{packageId:string,versionId:string,reason:string,key:string}} input @param {()=>Promise<void>} [assertCurrent] */
    cancelSubmission(input, assertCurrent) {
      return serial(async () => {
        if (assertCurrent) await assertCurrent();
        api.check();
        const verRes = await api.request(
          `/api/resource/v1/catalog/packages/${input.packageId}/versions/${input.versionId}`,
          { assertCurrent },
        );
        const revision = verRes.value?.revision;
        if (!Number.isInteger(revision)) refuse('common.unavailable');
        const res = await api.request(
          `/api/resource/v1/catalog/packages/${input.packageId}/versions/${input.versionId}/submissions/cancel`,
          {
            method: 'POST',
            key: input.key,
            etag: `"${revision}"`,
            body: { reason: input.reason },
            assertCurrent,
          },
        );
        return res.value;
      });
    },
    /** Delete an unpublished draft/rejected version (owner or publisher).
     * @param {{packageId:string,versionId:string,key:string}} input @param {()=>Promise<void>} [assertCurrent] */
    deleteVersion(input, assertCurrent) {
      return serial(async () => {
        if (assertCurrent) await assertCurrent();
        api.check();
        const verRes = await api.request(
          `/api/resource/v1/catalog/packages/${input.packageId}/versions/${input.versionId}`,
          { assertCurrent },
        );
        const revision = verRes.value?.revision;
        if (!Number.isInteger(revision)) refuse('common.unavailable');
        await api.request(
          `/api/resource/v1/catalog/packages/${input.packageId}/versions/${input.versionId}`,
          {
            method: 'DELETE',
            key: input.key,
            etag: `"${revision}"`,
            assertCurrent,
          },
        );
        return {
          deleted: true,
          packageId: input.packageId,
          versionId: input.versionId,
        };
      });
    },
    /** Delete an unpublished package with no live releases or references (owner or publisher).
     * @param {{packageId:string,key:string}} input @param {()=>Promise<void>} [assertCurrent] */
    deletePackage(input, assertCurrent) {
      return serial(async () => {
        if (assertCurrent) await assertCurrent();
        api.check();
        const pkgRes = await api.request(
          `/api/resource/v1/catalog/packages/${input.packageId}`,
          { assertCurrent },
        );
        const revision = pkgRes.value?.revision;
        if (!Number.isInteger(revision)) refuse('common.unavailable');
        await api.request(
          `/api/resource/v1/catalog/packages/${input.packageId}`,
          {
            method: 'DELETE',
            key: input.key,
            etag: `"${revision}"`,
            assertCurrent,
          },
        );
        return { deleted: true, packageId: input.packageId };
      });
    },
    /** Admin: query review queue, review detail, published list, taxonomy, impact, or cleanup/purge previews.
     * @param {any} input @param {()=>Promise<void>} [assertCurrent] */
    async adminQuery(input, assertCurrent) {
      if (assertCurrent) await assertCurrent();
      api.check();
      switch (input.action) {
        case 'review_queue': {
          const query = new URLSearchParams({
            limit: String(input.limit ?? 50),
            ...(input.kind ? { kind: input.kind } : {}),
            ...(input.cursor ? { cursor: input.cursor } : {}),
          });
          const res = await api.request(
            `/api/resource/v1/catalog/governance/review?${query}`,
            { assertCurrent },
          );
          return res.value;
        }
        case 'published_list': {
          const query = new URLSearchParams({
            limit: String(input.limit ?? 50),
            ...(input.kind ? { kind: input.kind } : {}),
            ...(input.cursor ? { cursor: input.cursor } : {}),
          });
          const res = await api.request(
            `/api/resource/v1/catalog/governance/published?${query}`,
            { assertCurrent },
          );
          return res.value;
        }
        case 'review_detail': {
          const res = await api.request(
            `/api/resource/v1/catalog/governance/reviews/${input.reviewId}`,
            { assertCurrent },
          );
          return res.value;
        }
        case 'taxonomy': {
          const res = await api.request(
            '/api/resource/v1/catalog/governance/taxonomy',
            {
              assertCurrent,
            },
          );
          return res.value;
        }
        case 'impact': {
          const query = input.versionId
            ? '?' + new URLSearchParams({ versionId: input.versionId })
            : '';
          const res = await api.request(
            `/api/resource/v1/catalog/governance/packages/${input.packageId}/impact${query}`,
            { assertCurrent },
          );
          return res.value;
        }
        case 'cleanup_preview': {
          const res = await api.request(
            `/api/resource/v1/catalog/governance/packages/${input.packageId}/cleanup`,
            { assertCurrent },
          );
          return res.value;
        }
        default:
          refuse('common.validation_failed');
      }
    },
    /** Admin: decide review, publish, deprecate, withdraw, archive, or cleanup.
     * @param {any} input @param {()=>Promise<void>} [assertCurrent] */
    adminAction(input, assertCurrent) {
      return serial(async () => {
        if (assertCurrent) await assertCurrent();
        api.check();
        switch (input.action) {
          case 'decide_review': {
            const detail = await api.request(
              `/api/resource/v1/catalog/governance/reviews/${input.reviewId}`,
              { assertCurrent },
            );
            const rev = detail.value;
            const reviewRevision = rev?.revision;
            const versionRevision = rev?.version?.revision;
            const digest = rev?.version?.digest;
            if (
              !Number.isInteger(reviewRevision) ||
              !Number.isInteger(versionRevision) ||
              typeof digest !== 'string' ||
              !digest
            )
              refuse('common.unavailable');
            const body = {
              decision: input.decision,
              reason: input.reason,
              role: input.role ?? 'general',
              versionRevision,
              digest,
              ...(input.riskLevel ? { riskLevel: input.riskLevel } : {}),
              ...(Array.isArray(input.categoryIds)
                ? { categoryIds: input.categoryIds }
                : {}),
            };
            const res = await api.request(
              `/api/resource/v1/catalog/governance/reviews/${input.reviewId}/decisions`,
              {
                method: 'POST',
                key: input.key,
                etag: `"${reviewRevision}"`,
                body,
                assertCurrent,
              },
            );
            return res.value;
          }
          case 'publish': {
            const verRes = await api.request(
              `/api/resource/v1/catalog/governance/packages/${input.packageId}/versions/${input.versionId}`,
              { assertCurrent },
            );
            const revision = verRes.value?.revision;
            if (!Number.isInteger(revision)) refuse('common.unavailable');
            const res = await api.request(
              `/api/resource/v1/catalog/governance/packages/${input.packageId}/versions/${input.versionId}/publications`,
              {
                method: 'POST',
                key: input.key,
                etag: `"${revision}"`,
                body: { reason: input.reason },
                assertCurrent,
              },
            );
            return res.value;
          }
          case 'deprecate': {
            const verRes = await api.request(
              `/api/resource/v1/catalog/governance/packages/${input.packageId}/versions/${input.versionId}`,
              { assertCurrent },
            );
            const revision = verRes.value?.revision;
            if (!Number.isInteger(revision)) refuse('common.unavailable');
            const res = await api.request(
              `/api/resource/v1/catalog/governance/packages/${input.packageId}/versions/${input.versionId}/deprecations`,
              {
                method: 'POST',
                key: input.key,
                etag: `"${revision}"`,
                body: { reason: input.reason },
                assertCurrent,
              },
            );
            return res.value;
          }
          case 'withdraw': {
            const verRes = await api.request(
              `/api/resource/v1/catalog/governance/packages/${input.packageId}/versions/${input.versionId}`,
              { assertCurrent },
            );
            const revision = verRes.value?.revision;
            if (!Number.isInteger(revision)) refuse('common.unavailable');
            const body = {
              mode: input.mode ?? 'withdrawn',
              reason: input.reason,
              ...(input.fallbackVersionId
                ? { fallbackVersionId: input.fallbackVersionId }
                : {}),
            };
            const res = await api.request(
              `/api/resource/v1/catalog/governance/packages/${input.packageId}/versions/${input.versionId}/withdrawals`,
              {
                method: 'POST',
                key: input.key,
                etag: `"${revision}"`,
                body,
                assertCurrent,
              },
            );
            return res.value;
          }
          case 'archive': {
            const pkgRes = await api.request(
              `/api/resource/v1/catalog/governance/packages/${input.packageId}`,
              { assertCurrent },
            );
            const revision = pkgRes.value?.revision;
            if (!Number.isInteger(revision)) refuse('common.unavailable');
            const res = await api.request(
              `/api/resource/v1/catalog/governance/packages/${input.packageId}/archive`,
              {
                method: 'POST',
                key: input.key,
                etag: `"${revision}"`,
                body: {
                  reason: input.reason,
                  ...(typeof input.cascade === 'boolean'
                    ? { cascade: input.cascade }
                    : {}),
                },
                assertCurrent,
              },
            );
            return res.value;
          }
          case 'cleanup': {
            const res = await api.request(
              `/api/resource/v1/catalog/governance/packages/${input.packageId}/cleanup`,
              {
                method: 'POST',
                key: input.key,
                etag: `"${input.token}"`,
                body: {
                  ids: input.ids,
                  token: input.token,
                },
                assertCurrent,
              },
            );
            return res.value;
          }
          default:
            refuse('common.validation_failed');
        }
      });
    },
    /** Sanitized local environment, trust, guardian lease, lock and reconciliation doctor. */
    async doctor() {
      const checkedAt = new Date().toISOString();
      const home = options.home;
      let localPathOk = true;
      let localPathReason;
      if (home) {
        try {
          assertLocalPath(home);
        } catch (error) {
          localPathOk = false;
          const msg = error instanceof Error ? error.message : '';
          localPathReason = msg.includes('link')
            ? 'path_link'
            : msg.includes('alias')
              ? 'path_alias'
              : msg.includes('local') || msg.includes('NTFS')
                ? 'non_local_path'
                : 'path_unavailable';
        }
      }
      let bootIdAvailable = false;
      try {
        hostTime();
        bootIdAvailable = true;
      } catch {
        bootIdAvailable = false;
      }
      let trustInfo = {
        loaded: false,
        releaseKids: /** @type {string[]} */ ([]),
        revocationKids: /** @type {string[]} */ ([]),
        cacheExpiresInMs: cachedTrust
          ? Math.max(0, cachedTrust.expires - now())
          : 0,
        reason: /** @type {string|undefined} */ (undefined),
      };
      // A portal worker has no desktop guardian or local release keyring.
      if (!portal) {
        try {
          const t = await trust();
          trustInfo = {
            loaded: true,
            releaseKids: (t.release ?? []).map((/** @type {any} */ k) => k.kid),
            revocationKids: (t.revocation ?? []).map(
              (/** @type {any} */ k) => k.kid,
            ),
            cacheExpiresInMs: cachedTrust
              ? Math.max(0, cachedTrust.expires - now())
              : 0,
            reason: undefined,
          };
        } catch (error) {
          trustInfo.reason = diagnoseResource(error, 'trust_roots').body.reason;
        }
      }
      let guardianInfo = /** @type {any} */ ({ available: false });
      if (!portal && home) {
        try {
          const stateFile = join(home, 'auriga', 'guardian', 'state.json');
          if (existsSync(stateFile)) {
            const parsed = parseStrictJson(readFileSync(stateFile), true);
            const g = parsed?.guardian;
            const leaseExpiresAt = g?.lease?.expiresAt;
            const leaseRemainingMs =
              typeof leaseExpiresAt === 'string' &&
              Number.isFinite(Date.parse(leaseExpiresAt))
                ? Date.parse(leaseExpiresAt) - Date.now()
                : undefined;
            guardianInfo = {
              available: true,
              state: g?.state ?? 'unknown',
              reason: g?.reason ?? undefined,
              processStopped: g?.processStopped === true,
              ...(leaseExpiresAt ? { leaseExpiresAt, leaseRemainingMs } : {}),
            };
          }
        } catch {
          guardianInfo = { available: false, corrupt: true };
        }
      }
      let hostLock = /** @type {any} */ ({ occupied: false, stale: false });
      let privateLock = /** @type {any} */ ({ occupied: false, stale: false });
      if (home) {
        try {
          const rawLock = inspectHostLock(home);
          hostLock = {
            occupied: rawLock.occupied === true,
            stale: rawLock.stale === true,
            ...(rawLock.expired !== undefined
              ? { expired: rawLock.expired }
              : {}),
            ...(rawLock.bootMatch !== undefined
              ? { bootMatch: rawLock.bootMatch }
              : {}),
            ...(rawLock.ageMillis !== undefined
              ? { ageMillis: rawLock.ageMillis }
              : {}),
            ...(rawLock.corrupt ? { corrupt: true } : {}),
            ...(rawLock.missingOwner ? { missingOwner: true } : {}),
            ...(rawLock.owner?.role ? { role: rawLock.owner.role } : {}),
          };
        } catch {
          hostLock = { occupied: false, error: true };
        }
        try {
          const pLock = join(home, 'auriga', 'private-skills', 'write.lock.d');
          const info = lstatSync(pLock);
          const ageMillis = Math.max(0, Date.now() - info.mtimeMs);
          privateLock = {
            occupied: true,
            ageMillis,
            stale: ageMillis > 120000,
          };
        } catch {
          privateLock = { occupied: false, stale: false };
        }
      }
      let failedPlugins = 0;
      let stagingCount = 0;
      let tempPluginCount = 0;
      let recoveredCount = 0;
      if (home) {
        const scopedSkillsDir = join(
          home,
          'auriga',
          'resources',
          who.tenantId,
          who.ownerId,
          who.hostId,
          'skills',
        );
        try {
          const failDir = join(scopedSkillsDir, 'plugin-installations');
          if (existsSync(failDir)) {
            failedPlugins = readdirSync(failDir).filter((f) =>
              f.endsWith('.failure'),
            ).length;
          }
        } catch {
          /* ignore */
        }
        try {
          const tmpRoot = marketTarballRoot();
          if (existsSync(tmpRoot)) {
            tempPluginCount = readdirSync(tmpRoot).filter((f) =>
              f.startsWith('auriga-plugin-'),
            ).length;
          }
        } catch {
          /* ignore */
        }
        try {
          const recDir = join(home, 'auriga', 'private-skills', 'temporary');
          if (existsSync(recDir)) {
            recoveredCount = readdirSync(recDir).filter((f) =>
              f.endsWith('.recovered'),
            ).length;
          }
        } catch {
          /* ignore */
        }
        try {
          const stDir = join(scopedSkillsDir, 'staging');
          if (existsSync(stDir)) {
            stagingCount = readdirSync(stDir).length;
          }
        } catch {
          /* ignore */
        }
      }
      return {
        checkedAt,
        environment: {
          platform: process.platform,
          desktopAvailable: !!desktop,
          localPathOk,
          ...(localPathReason ? { localPathReason } : {}),
          bootIdAvailable,
        },
        ...(portal ? {} : { trust: trustInfo, guardian: guardianInfo }),
        locks: { hostLock, privateLock },
        reconcile: {
          failures,
          retryAfterMs: Math.max(0, retryAfter - now()),
          nextRefreshMs: Math.max(0, nextRefresh - now()),
          fastFollow,
          busyRefreshes,
          activePlugin: activePlugin ? { ...activePlugin } : null,
          queuedPlugins: installingPlugins.size,
        },
        reconciliation: {
          failedPlugins,
          orphans: {
            stagingCount,
            tempPluginCount,
            recoveredCount,
          },
        },
        recentAudits: recentResourceAudits(25),
      };
    },
    /** Controlled self-healing actions; never bypasses trust or signature checks.
     * @param {'reclaim_stale_lock'|'clean_orphans'|'refresh_trust_and_sync'|'clear_stale_failures'} action */
    async repair(action) {
      api.check();
      if (portal && action === 'refresh_trust_and_sync')
        refuse('common.forbidden');
      return serial(async () => {
        api.check();
        const started = performance.now();
        const home = options.home;
        if (action === 'reclaim_stale_lock') {
          if (!home)
            return { action, ok: true, changed: false, detail: 'cloud_mode' };
          const hostResult = reclaimStaleHostLock(home);
          let privateReclaimed = false;
          const pLock = join(home, 'auriga', 'private-skills', 'write.lock.d');
          try {
            assertLocalPath(pLock);
            const info = lstatSync(pLock);
            if (
              info.isDirectory() &&
              !info.isSymbolicLink() &&
              Date.now() - info.mtimeMs > 120000
            ) {
              rmdirSync(pLock);
              privateReclaimed = true;
            }
          } catch {
            /* ignore */
          }
          const changed = hostResult.reclaimed || privateReclaimed;
          recordResourceAudit({
            operation: 'repair:reclaim_stale_lock',
            stage: 'storage',
            status: 'ok',
            durationMs: performance.now() - started,
          });
          return {
            action,
            ok: true,
            changed,
            hostLockReclaimed: hostResult.reclaimed,
            hostLockReason: hostResult.reason,
            privateLockReclaimed: privateReclaimed,
          };
        }
        if (action === 'clean_orphans') {
          if (!home) return { action, ok: true, changed: false, removed: 0 };
          const cutoff = Date.now() - 10 * 60 * 1000;
          let removed = 0;
          const sweepDir = async (
            /** @type {string} */ dir,
            /** @type {(name:string)=>boolean} */ match,
          ) => {
            if (!existsSync(dir)) return;
            assertLocalPath(dir);
            for (const name of readdirSync(dir)) {
              if (!match(name)) continue;
              const full = join(dir, name);
              try {
                const st = lstatSync(full);
                if (st.isSymbolicLink() || st.mtimeMs > cutoff) continue;
                await rm(full, {
                  recursive: true,
                  force: true,
                  maxRetries: 3,
                  retryDelay: 50,
                });
                removed++;
              } catch {
                /* ignore individual busy entries */
              }
            }
          };
          if (installingPlugins.size === 0) {
            await sweepDir(marketTarballRoot(), (n) =>
              n.startsWith('auriga-plugin-'),
            );
          }
          await sweepDir(
            join(home, 'auriga', 'private-skills', 'temporary'),
            (n) => n.endsWith('.recovered'),
          );
          recordResourceAudit({
            operation: 'repair:clean_orphans',
            stage: 'storage',
            status: 'ok',
            durationMs: performance.now() - started,
          });
          return { action, ok: true, changed: removed > 0, removed };
        }
        if (action === 'refresh_trust_and_sync') {
          cachedTrust = undefined;
          retryAfter = 0;
          failures = 0;
          nextRefresh = 0;
          backoffBypassed = false;
          busyRefreshes = 0;
          invalidatePluginSync();
          options.invalidateInventory?.();
          options.pluginHost?.invalidate?.();
          let trustReloaded = false;
          try {
            await trust();
            trustReloaded = true;
          } catch {
            trustReloaded = false;
          }
          recordResourceAudit({
            operation: 'repair:refresh_trust_and_sync',
            stage: 'trust_roots',
            status: trustReloaded ? 'ok' : 'error',
            ...(trustReloaded ? {} : { reason: 'trust_roots_invalid' }),
            durationMs: performance.now() - started,
          });
          return { action, ok: true, changed: true, trustReloaded };
        }
        if (action === 'clear_stale_failures') {
          if (!home) return { action, ok: true, changed: false, cleared: 0 };
          let cleared = 0;
          const failDir = join(
            home,
            'auriga',
            'resources',
            who.tenantId,
            who.ownerId,
            who.hostId,
            'skills',
            'plugin-installations',
          );
          if (existsSync(failDir)) {
            assertLocalPath(failDir);
            for (const name of readdirSync(failDir)) {
              if (!name.endsWith('.failure')) continue;
              const full = join(failDir, name);
              try {
                const st = lstatSync(full);
                if (st.isSymbolicLink() || !st.isFile()) continue;
                await rm(full, {
                  force: true,
                  maxRetries: 3,
                  retryDelay: 50,
                });
                cleared++;
              } catch {
                /* ignore */
              }
            }
          }
          const clearedSkills = skillFailures.size;
          skillFailures.clear();
          cleared += clearedSkills;
          invalidatePluginSync();
          options.invalidateInventory?.();
          recordResourceAudit({
            operation: 'repair:clear_stale_failures',
            stage: 'plugin',
            status: 'ok',
            durationMs: performance.now() - started,
          });
          return { action, ok: true, changed: cleared > 0, cleared };
        }
        refuse('common.validation_failed');
      });
    },
  };
}
