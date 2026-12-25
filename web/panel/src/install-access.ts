import {
  isUuid,
  type DesktopPlan,
  type InstallAccess,
  type SkillPackage,
} from './resources';
import { parseSemver } from './version';

// Legacy plans omit the state. A receipt must pass status validation first.
export function approvalAccess(
  state: unknown = 'requestable',
  reason?: string,
  reapply = false,
): InstallAccess {
  if (state === 'rejected') return { state, reason };
  if (state === 'requestable') return { state, reapply };
  return { state: state === 'pending' ? state : 'restricted' };
}

function active({ installAccess: access }: SkillPackage) {
  return (
    access?.expiresAt === undefined || Date.parse(access.expiresAt) > Date.now()
  );
}

export function canReadPackage(pack: SkillPackage) {
  return (
    pack.installAccess === undefined ||
    (pack.installAccess?.state === 'allowed' && active(pack))
  );
}

export function needsDesktopPlan(pack: SkillPackage) {
  const access = pack.installAccess;
  return (
    pack.kind === 'plugin' &&
    access &&
    active(pack) &&
    !(access.state === 'restricted' && access.reason)
  );
}

export function canRequest(pack: SkillPackage) {
  const { desktopPlan: plan, installAccess: access } = pack;
  return (
    (access?.state === 'requestable' || access?.state === 'rejected') &&
    (!plan || (plan !== 'unavailable' && plan.status === 'approval_required'))
  );
}

export function plannedTarget(pack: SkillPackage) {
  const plan = pack.desktopPlan;
  if (plan && plan !== 'unavailable' && plan.status === 'ready')
    return plan.identity;
}

export function installVersionId(pack: SkillPackage) {
  if (pack.desktopPlan)
    return active(pack) ? plannedTarget(pack)?.versionId : undefined;
  if (canReadPackage(pack)) return pack.defaultVersionId;
}

export function canInstallVersion(pack: SkillPackage, id: string) {
  return pack.desktopPlan
    ? installVersionId(pack) === id
    : canReadPackage(pack);
}

export function applyDesktopPlan(packages: SkillPackage[], items: unknown) {
  const byId = new Map<string, DesktopPlan | undefined>();
  if (Array.isArray(items)) {
    for (const item of items as DesktopPlan[]) {
      const id = item?.packageId;
      if (typeof id === 'string') byId.set(id, byId.has(id) ? undefined : item);
    }
  }
  return packages.map((pack): SkillPackage => {
    if (!needsDesktopPlan(pack)) return pack;
    const plan = byId.get(pack.id);
    const target = plan?.identity;
    const readable = canReadPackage(pack);
    // Never guess a default version from a missing, ambiguous or mismatched result.
    const valid =
      plan &&
      ['required', 'default', 'optional'].includes(plan.installationMode) &&
      Number.isSafeInteger(plan.installationRevision) &&
      plan.installationRevision >= 0;
    // A version awaiting approval is never a readable or installable target.
    if (plan?.status === 'approval_required') {
      const candidate = valid && isUuid(plan.approvalVersionId);
      return {
        ...pack,
        desktopPlan: candidate ? plan : 'unavailable',
        installAccess: candidate
          ? approvalAccess(plan.approvalState, plan.approvalReason, readable)
          : readable
            ? { state: 'restricted' }
            : pack.installAccess,
      };
    }
    const usable =
      valid &&
      plan.approvalVersionId === undefined &&
      [
        'ready',
        'incompatible',
        'conflict',
        'blocked',
        'opted_out',
        'no_downgrade',
      ].includes(plan.status) &&
      (plan.status !== 'ready' ||
        (target?.packageId === pack.id &&
          target.kind === pack.kind &&
          target.tenantId === pack.tenantId &&
          isUuid(target.versionId) &&
          typeof target.version === 'string' &&
          target.version.length <= 128 &&
          parseSemver(target.version) &&
          typeof target.manifestDigest === 'string' &&
          /^sha256:[0-9a-f]{64}$/.test(target.manifestDigest) &&
          (readable ||
            (isUuid(plan.planId) &&
              isUuid(pack.id) &&
              isUuid(pack.tenantId) &&
              target.versionId !== pack.defaultVersionId)) &&
          (target.versionId !== pack.defaultVersionId ||
            !pack.market ||
            pack.market.version === target.version)));
    // Failure to select a target does not erase a directory decision.
    if (!usable || plan.status !== 'ready')
      return { ...pack, desktopPlan: usable ? plan : 'unavailable' };
    return {
      ...pack,
      desktopPlan: plan,
      packageName: plan.packageName ?? pack.packageName,
      localObservation: plan.localObservation ?? pack.localObservation,
      installAccess: readable
        ? pack.installAccess
        : { state: 'restricted', expiresAt: pack.installAccess?.expiresAt },
    };
  });
}
