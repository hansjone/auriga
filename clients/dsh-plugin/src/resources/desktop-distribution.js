import { randomUUID } from 'node:crypto';
import { diagnoseResource } from './diagnostics.js';
import { requireSchema } from './schema.js';
import { refuse, uuid } from './trust.js';

/** The desktop supervisor, not the DSH child, owns the once-per-launch flag.
 * No secrets or command arguments are accepted via the reply.
 * @param {any} who @returns {Promise<boolean>} */
function claimDistribution(who) {
  if (
    !process.connected ||
    !process.send ||
    !process.env.AURIGA_DESKTOP_DSH_VERSION
  )
    return Promise.resolve(false);
  return new Promise((resolve) => {
    const operationId = randomUUID();
    const finish = (/** @type {boolean} */ accepted) => {
      clearTimeout(timeout);
      process.off('message', receive);
      process.off('disconnect', lost);
      resolve(accepted);
    };
    const receive = (/** @type {any} */ message) => {
      if (
        message?.aurigaDesktop === 'distribution-result' &&
        message.operationId === operationId
      )
        finish(message.accepted === true);
    };
    const lost = () => finish(false);
    const timeout = setTimeout(lost, 5000);
    timeout.unref();
    process.on('message', receive);
    process.once('disconnect', lost);
    try {
      process.send?.(
        {
          aurigaDesktop: 'distribution-claim',
          operationId,
          tenantId: who.tenantId,
          memberId: who.ownerId,
          deviceId: who.clientId,
        },
        undefined,
        undefined,
        (error) => {
          if (error) lost();
        },
      );
    } catch {
      lost();
    }
  });
}

/** Only published shell identities (after isolation), never cached UI identity.
 * @param {any} runtime @param {()=>any} current
 * @param {(check:()=>void)=>Promise<void>} execute @param {typeof claimDistribution} [claim] */
export function watchDesktopConnection(
  runtime,
  current,
  execute,
  claim = claimDistribution,
) {
  if (runtime.catalogSession || !runtime.vault?.subscribeResourceIdentity)
    return () => {};
  let closed = false,
    consumed = false,
    claiming = false,
    epoch = 0;
  const notify = async () => {
    const who = runtime.identity?.();
    if (!who || closed || current() !== runtime) {
      epoch++;
      return;
    }
    if (
      claiming ||
      consumed ||
      runtime.vault.snapshot?.()?.resourceIsolationPending
    )
      return;
    const entry = epoch;
    const generation = runtime.catalogGeneration?.();
    const check = () => {
      const live = runtime.identity?.();
      if (
        closed ||
        current() !== runtime ||
        entry !== epoch ||
        !live ||
        generation !== runtime.catalogGeneration?.() ||
        live.ownerId !== who.ownerId ||
        live.tenantId !== who.tenantId ||
        live.clientId !== who.clientId
      )
        refuse('common.unauthenticated');
    };
    claiming = true;
    try {
      if (!(await claim(who))) return;
      consumed = true;
      check();
      await execute(check);
    } catch (error) {
      diagnoseResource(error, 'catalog');
    } finally {
      claiming = false;
    }
  };
  const unsubscribe = runtime.vault.subscribeResourceIdentity(notify);
  void notify();
  return () => {
    closed = true;
    unsubscribe();
  };
}

/** Never accept device attributes from a panel or model.
 * @param {any} api @param {any} runtime @param {string[]} [packageIds] @param {string} [dshVersion] */
export async function desktopPlan(
  api,
  runtime,
  packageIds,
  dshVersion = process.env.AURIGA_DESKTOP_DSH_VERSION,
) {
  if (
    runtime.catalogSession ||
    !dshVersion ||
    !['win32', 'linux'].includes(process.platform) ||
    !['x64', 'arm64'].includes(process.arch)
  )
    refuse('common.unavailable');
  if (
    packageIds !== undefined &&
    (!Array.isArray(packageIds) ||
      !packageIds.length ||
      packageIds.length > 200 ||
      !packageIds.every(uuid) ||
      new Set(packageIds).size !== packageIds.length)
  )
    refuse('common.validation_failed');
  const { value } = await api.requestDesktopPlan({
    clientId: api.who.hostId,
    os: process.platform === 'win32' ? 'windows' : 'linux',
    arch: process.arch,
    dshVersion,
    nodeVersion: process.versions.node,
    supportsNoDowngrade: true,
    ...(packageIds && { packageIds }),
  });
  const seen = new Set();
  requireSchema('UnifiedDesktopPlanResult', value);
  for (const item of value.items) {
    if (
      !uuid(item?.packageId) ||
      seen.has(item.packageId) ||
      (packageIds && !packageIds.includes(item.packageId)) ||
      (item.approvalVersionId !== undefined && !uuid(item.approvalVersionId))
    )
      refuse('common.validation_failed');
    seen.add(item.packageId);
    if (item.status === 'ready' || item.status === 'no_downgrade') {
      requireSchema('UnifiedResourceIdentity', item.identity);
      if (
        (item.status === 'ready'
          ? !uuid(item.planId)
          : item.planId !== undefined) ||
        item.identity.tenantId !== api.who.tenantId ||
        item.identity.packageId !== item.packageId ||
        item.identity.kind !== 'plugin' ||
        !Number.isSafeInteger(item.installationRevision) ||
        item.installationRevision < 0 ||
        !Number.isSafeInteger(item.releaseSequence) ||
        item.releaseSequence < 1
      )
        refuse('common.validation_failed');
    }
  }
  return value;
}

/** One bad package cannot prevent the rest. A lost session cancels the batch.
 * @param {any} plan @param {()=>void} check @param {(item:any)=>Promise<string|void|{status:string,version:string,enabled:boolean}>} apply */
export async function automaticDistribution(plan, check, apply) {
  const results = [];
  for (const item of plan.items) {
    check();
    let status = item.status === 'approval_required' ? 'blocked' : item.status;
    if (item.status === 'unsupported') status = 'skipped';
    if (item.status === 'ready' || item.status === 'no_downgrade') {
      status = 'skipped';
      if (['required', 'default'].includes(item.installationMode)) {
        try {
          const outcome = await apply(item);
          if (outcome && typeof outcome === 'object') {
            const { status, version, enabled } = outcome;
            results.push({
              packageId: item.packageId,
              status,
              version,
              enabled,
            });
            continue;
          }
          status = outcome ?? 'unknown';
        } catch (error) {
          check();
          diagnoseResource(error, 'plugin');
          status = 'failed';
        }
      }
    }
    results.push({
      packageId: item.packageId,
      status,
      ...(item.identity?.version && { version: item.identity.version }),
    });
  }
  check();
  return results;
}
