import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createFileLedgerStore } from '../network/host/store.js';
import { assertLocalPath } from './host-lock.js';
import { canonicalize, parseStrictJson } from './json.js';
import { requireSchema, schemaValid } from './schema.js';
import { exact, refuse, uuid } from './trust.js';
import { verifyTrust } from './unified-trust.js';

/** One explicit installation holds the ledger lock through native installation.
 * Guardian watermarks are read-only; this gate never controls native lifecycle.
 * @param {{home?:string,who:any,packageId:string}} options */
export async function openPluginReleaseGate({ home, who, packageId }) {
  if (!home || ![who.tenantId, who.ownerId, who.hostId, packageId].every(uuid))
    refuse('resource.storage_unavailable');
  const directory = join(
    home,
    'auriga/resources',
    who.tenantId,
    who.ownerId,
    who.hostId,
    'plugin-release',
    packageId,
  );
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
    if (
      !exact(state, ['schemaVersion', 'watermarks', 'revocation']) ||
      state.schemaVersion !== 1 ||
      (state.revocation !== null &&
        !schemaValid('signatures', 'RevocationList', state.revocation))
    )
      refuse('resource.storage_unavailable');
    requireSchema('UnifiedHighWatermarksFile', state.watermarks);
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
      /** Commit the already verified release only after native success. */
      async admit() {
        if (!admitted) refuse('resource.signature_invalid');
        const watermarks = {
          ...state.watermarks,
          revision: state.watermarks.revision + 1,
          entries: [admitted],
        };
        requireSchema('UnifiedHighWatermarksFile', watermarks);
        await store.commit({ ...state, watermarks });
        state = { ...state, watermarks };
        admitted = undefined;
      },
      close: () => store.close(),
    };
  } catch (error) {
    await store.close();
    throw error;
  }
}
