import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { desiredState } from './selection-state.js';
import { join } from 'node:path';
import { createFileLedgerStore } from '../network/host/store.js';
import { assertLocalPath } from './host-lock.js';
import { canonicalize, parseStrictJson } from './json.js';
import { requireSchema, schemaValid } from './schema.js';
import { exact, refuse, uuid } from './trust.js';
import { verifyTrust } from './unified-trust.js';
import { marketPluginName } from './plugin-version.js';
import { sameMarketTarballSource } from './host.js';

const instanceKey = Symbol.for('auriga.catalog.plugin-process-instance');
const processState = /** @type {any} */ (process);
const instance = (processState[instanceKey] ??= randomUUID());
// Keep a confirmed native answer available if the following atomic write fails.
// A restart loses the cache, so inventory can only recover installation evidence.
/** @type {Map<string,boolean>} */
const uncommittedOutcomes = new Map();

/** @param {{home?:string,who:any,packageId:string}} options */
function releaseDirectory({ home, who, packageId }) {
  if (!home || ![who.tenantId, who.ownerId, who.hostId, packageId].every(uuid))
    refuse('resource.storage_unavailable');
  return join(
    home,
    'auriga/resources',
    who.tenantId,
    who.ownerId,
    who.hostId,
    'plugin-release',
    packageId,
  );
}

/** @param {any} state */
function validateState(state) {
  const keys = ['schemaVersion', 'watermarks', 'revocation'];
  if (state?.market !== undefined) keys.push('market');
  if (state?.pending !== undefined) keys.push('pending');
  if (
    !exact(state, keys) ||
    state.schemaVersion !== 1 ||
    (state.revocation !== null &&
      !schemaValid('signatures', 'RevocationList', state.revocation))
  )
    refuse('resource.storage_unavailable');
  requireSchema('UnifiedHighWatermarksFile', state.watermarks);
  if (state.market !== undefined) validateMarket(state.market);
  if (state.pending !== undefined) {
    if (!exact(state.pending, ['watermark', 'market']))
      refuse('resource.storage_unavailable');
    requireSchema('UnifiedHighWatermarksFile', {
      ...state.watermarks,
      entries: [state.pending.watermark],
    });
    validateMarket(state.pending.market);
  }
}

/** @param {any} market */
function validateMarket(market) {
  if (
    !exact(market, [
      'name',
      'version',
      'source',
      'origin',
      'instance',
      'restartRequired',
    ]) ||
    !marketPluginName(market.name) ||
    typeof market.version !== 'string' ||
    typeof market.source !== 'string' ||
    typeof market.origin !== 'string' ||
    !uuid(market.instance) ||
    (market.restartRequired !== null &&
      typeof market.restartRequired !== 'boolean')
  )
    refuse('resource.storage_unavailable');
}

/** @param {any} state @param {string} tenantId @param {string} packageId */
function pending(state, tenantId, packageId) {
  const intent = state.pending;
  if (
    intent &&
    (intent.watermark.tenantId !== tenantId ||
      intent.watermark.packageId !== packageId)
  )
    refuse('resource.storage_unavailable');
  return intent;
}

/** @param {any} state @param {string} tenantId @param {string} packageId
 * @returns {{watermark:any,market:any,legacy?:{name:string,version:string}}|undefined} */
function previous(state, tenantId, packageId) {
  const entries = state.watermarks.entries;
  if (!entries.length) return;
  if (
    entries.length !== 1 ||
    entries[0].tenantId !== tenantId ||
    entries[0].packageId !== packageId
  )
    refuse('resource.storage_unavailable');
  return { watermark: entries[0], market: state.market ?? null };
}

/** Read committed local evidence only; reads never acquire a writer or create state.
 * @param {{home?:string,who:any,packageId:string}} options */
function readLedger(options) {
  const file = join(releaseDirectory(options), 'ledger.json');
  assertLocalPath(file);
  if (!existsSync(file)) return;
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > 4194304)
    refuse('resource.storage_unavailable');
  const state = parseStrictJson(readFileSync(file), true);
  validateState(state);
  return state;
}

/** @param {{home?:string,who:any,packageId:string}} options */
export function readPluginReleaseReceipt(options) {
  const state = readLedger(options);
  if (state) return previous(state, options.who.tenantId, options.packageId);
}

/** @param {{home?:string,who:any,packageId:string}} options */
export function readPendingPluginRelease(options) {
  const state = readLedger(options);
  if (state) return pending(state, options.who.tenantId, options.packageId);
}

/** Previous Desktop clients published a per-owner installation receipt and
 * committed the matching verified release to Guardian high water. Read both,
 * and verify the cached exact manifest bytes before using the npm identity.
 * @param {{home?:string,who:any,packageId:string}} options */
export function readLegacyPluginReceipt(options) {
  const { home, who, packageId } = options;
  releaseDirectory(options);
  if (!home) return;
  const read = (
    /** @type {string} */ path,
    /** @type {number} */ max = 4194304,
  ) => {
    assertLocalPath(path);
    if (!existsSync(path)) return;
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > max)
      refuse('resource.storage_unavailable');
    return readFileSync(path);
  };
  const root = join(
    home,
    'auriga/resources',
    who.tenantId,
    who.ownerId,
    who.hostId,
    'skills',
  );
  const directory = join(root, 'receipts', packageId);
  assertLocalPath(directory);
  if (!existsSync(directory)) return;
  const watermarkBytes = read(
    join(home, 'auriga/guardian/high-watermarks.json'),
  );
  if (!watermarkBytes) return;
  const watermarks = parseStrictJson(watermarkBytes, true);
  requireSchema('UnifiedHighWatermarksFile', watermarks);
  const matches = watermarks.entries.filter(
    (/** @type {any} */ entry) =>
      entry.tenantId === who.tenantId && entry.packageId === packageId,
  );
  if (matches.length !== 1) return;
  const watermark = matches[0];
  const bytes = read(join(directory, watermark.versionId + '.json'), 524288);
  if (!bytes) return;
  const receipt = parseStrictJson(bytes, true);
  requireSchema('UnifiedReceiptFile', receipt);
  const identity = receipt.resource?.identity;
  if (
    receipt.recordType !== 'installation' ||
    receipt.writer !== 'plugin' ||
    !['tenantId', 'ownerId', 'hostId'].every(
      (key) => receipt[key] === who[key],
    ) ||
    identity?.kind !== 'plugin' ||
    identity.tenantId !== who.tenantId ||
    identity.packageId !== packageId ||
    identity.versionId !== watermark.versionId ||
    receipt.resource.releaseSequence !== watermark.releaseSequence ||
    !watermark.verifiedDigestAliases.includes(identity.manifestDigest) ||
    desiredState(receipt.resource) !== 'ENABLED'
  )
    return;
  const raw = read(
    join(root, 'cache', identity.manifestDigest.slice(7), 'bytes'),
    262144,
  );
  if (
    !raw ||
    'sha256:' + createHash('sha256').update(raw).digest('hex') !==
      identity.manifestDigest
  )
    return;
  const manifest = parseStrictJson(raw, true);
  if (
    !schemaValid('package', 'Manifest', manifest) ||
    manifest.kind !== 'plugin' ||
    manifest.version !== identity.version ||
    !marketPluginName(manifest.plugin.packageName)
  )
    return;
  return {
    watermark,
    market: null,
    legacy: { name: manifest.plugin.packageName, version: identity.version },
  };
}

/** @param {any} receipt @param {any} row */
export function currentPluginOutcome(receipt, row) {
  return receipt?.market &&
    receipt.watermark.versionId === row.resource.identity.versionId &&
    receipt.watermark.verifiedDigestAliases.includes(
      row.resource.identity.manifestDigest,
    )
    ? { ...receipt.market, sameProcess: receipt.market.instance === instance }
    : undefined;
}

/** @param {any} market @param {any} actual */
export function matchesPluginRelease(market, actual) {
  return (
    actual?.state === 'installed' &&
    actual.installed === true &&
    actual.owned === true &&
    actual.name === market.name &&
    typeof actual.enabled === 'boolean' &&
    actual.version === market.version &&
    sameMarketTarballSource(actual.source, market.source)
  );
}

/** One explicit installation holds the ledger lock through native installation.
 * Guardian watermarks are read-only; this gate never controls native lifecycle.
 * @param {{home?:string,who:any,packageId:string}} options */
export async function openPluginReleaseGate({ home, who, packageId }) {
  if (!home) refuse('resource.storage_unavailable');
  const directory = releaseDirectory({ home, who, packageId });
  assertLocalPath(directory);
  const store = await createFileLedgerStore({ dir: directory }).open();
  return openPluginReleaseLedger(store, who.tenantId, packageId, () => {
    const guardian = join(home, 'auriga/guardian/high-watermarks.json');
    assertLocalPath(guardian);
    return existsSync(guardian)
      ? parseStrictJson(readFileSync(guardian), true)
      : undefined;
  });
}

/** Shared admission core over a single-writer ledger and read-only inherited watermarks.
 * @param {import('../network/host/store.js').LedgerStoreHandle} store
 * @param {string} tenantId @param {string} packageId
 * @param {()=>any} inheritedWatermarks */
export async function openPluginReleaseLedger(
  store,
  tenantId,
  packageId,
  inheritedWatermarks,
) {
  try {
    const loaded = /** @type {any} */ (await store.load());
    let state = loaded ?? {
      schemaVersion: 1,
      watermarks: {
        schemaVersion: 1,
        revision: 1,
        entries: [],
        migrationMarkers: [],
        consumedDowngradeAuthorizationIds: [],
      },
      revocation: null,
    };
    validateState(state);
    previous(state, tenantId, packageId);
    pending(state, tenantId, packageId);
    /** @type {any} */ let admitted;
    /** @param {any} release @param {any} trust */
    function checkWatermarks(release, trust) {
      const inherited = inheritedWatermarks();
      if (inherited) requireSchema('UnifiedHighWatermarksFile', inherited);
      for (const file of [state.watermarks, inherited]) {
        const watermark = file?.entries.find(
          (/** @type {any} */ entry) =>
            entry.tenantId === tenantId && entry.packageId === packageId,
        );
        if (watermark) verifyTrust('watermark', { release, watermark }, trust);
      }
    }
    /** @param {any} watermark @param {any} [market] */
    async function commitRelease(watermark, market) {
      const next = {
        ...state,
        watermarks: {
          ...state.watermarks,
          revision: state.watermarks.revision + 1,
          entries: [watermark],
        },
      };
      if (market) next.market = market;
      else delete next.market;
      delete next.pending;
      validateState(next);
      await store.commit(next);
      state = next;
    }
    return {
      /** @param {any} release @param {any} list @param {any} trust */
      async check(release, list, trust) {
        admitted = undefined;
        if (
          release.envelope.tenantId !== tenantId ||
          release.envelope.packageId !== packageId
        )
          refuse('resource.signature_invalid');
        verifyTrust('revocation', { release, list }, trust);
        checkWatermarks(release, trust);
        const previous = state.revocation;
        if (
          previous &&
          (list.revision < previous.revision ||
            (list.revision === previous.revision &&
              canonicalize(list) !== canonicalize(previous)))
        )
          refuse('resource.signature_invalid');
        state = { ...state, revocation: list };
        await store.commit(state);
        admitted = {
          tenantId,
          packageId,
          releaseSequence: release.envelope.releaseSequence,
          versionId: release.envelope.versionId,
          verifiedDigestAliases: [release.envelope.statement.manifestDigest],
        };
      },
      previous: () => previous(state, tenantId, packageId),
      pending: () => pending(state, tenantId, packageId),
      /** Persist verified intent before letting the native manager change the profile.
       * @param {{name:string,version:string,source:string,origin:string}} market */
      async stage(market) {
        if (!admitted) refuse('resource.signature_invalid');
        const next = {
          ...state,
          pending: {
            watermark: admitted,
            market: { ...market, instance, restartRequired: null },
          },
        };
        validateState(next);
        await store.commit(next);
        state = next;
      },
      /** Recover historical evidence from the exact native installation. This
       * does not authorize a download, install, or a launch.
       * @param {any} actual @param {string} origin */
      async settle(actual, origin) {
        const intent = pending(state, tenantId, packageId);
        if (
          !intent ||
          intent.market.origin !== origin ||
          !matchesPluginRelease(intent.market, actual)
        )
          return;
        const { source } = intent.market;
        const restartRequired =
          intent.market.instance === instance
            ? (uncommittedOutcomes.get(source) ?? null)
            : null;
        await commitRelease(intent.watermark, {
          ...intent.market,
          restartRequired,
        });
        uncommittedOutcomes.delete(source);
        return previous(state, tenantId, packageId);
      },
      /** Commit the already verified release only after native success.
       * @param {{name:string,version:string,source:string,origin:string,restartRequired:boolean}} [market] */
      async admit(market) {
        if (!admitted) refuse('resource.signature_invalid');
        try {
          await commitRelease(admitted, market && { ...market, instance });
        } catch (error) {
          if (market) {
            if (uncommittedOutcomes.size >= 128) {
              const oldest = uncommittedOutcomes.keys().next();
              if (!oldest.done) uncommittedOutcomes.delete(oldest.value);
            }
            uncommittedOutcomes.set(market.source, market.restartRequired);
          }
          throw error;
        }
        admitted = undefined;
      },
      close: () => store.close(),
    };
  } catch (error) {
    await store.close();
    throw error;
  }
}
