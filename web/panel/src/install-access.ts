import { isUuid, type DesktopPlan, type SkillPackage } from './resources';

export function canReadPackage(pack: SkillPackage) {
  const access = pack.installAccess;
  if (access === undefined) return true; // Legacy filtered directory.
  return (
    access?.state === 'allowed' &&
    (access.expiresAt === undefined ||
      Date.parse(access.expiresAt) > Date.now())
  );
}

export function needsDesktopPlan(pack: SkillPackage) {
  return pack.kind === 'plugin' && pack.installAccess && canReadPackage(pack);
}

export function plannedTarget(pack: SkillPackage) {
  const plan = pack.desktopPlan;
  if (plan && plan !== 'unavailable' && plan.status === 'ready')
    return plan.identity;
}

export function installVersionId(pack: SkillPackage) {
  if (!canReadPackage(pack)) return;
  return pack.desktopPlan
    ? plannedTarget(pack)?.versionId
    : pack.defaultVersionId;
}

type PlanItem = DesktopPlan & { packageId: string };
export function applyDesktopPlan(packages: SkillPackage[], items: unknown) {
  const byId = new Map<string, PlanItem | undefined>();
  if (Array.isArray(items)) {
    for (const item of items as PlanItem[]) {
      if (typeof item?.packageId !== 'string') continue;
      byId.set(item.packageId, byId.has(item.packageId) ? undefined : item);
    }
  }
  return packages.map((pack): SkillPackage => {
    if (!needsDesktopPlan(pack)) return pack;
    const plan = byId.get(pack.id);
    const target = plan?.identity;
    // Never guess a default version from a missing, ambiguous or mismatched result.
    const valid =
      plan &&
      ['required', 'default', 'optional'].includes(plan.installationMode) &&
      Number.isSafeInteger(plan.installationRevision) &&
      plan.installationRevision >= 0;
    // A version awaiting approval is never a readable or installable target.
    if (plan?.status === 'approval_required')
      return {
        ...pack,
        desktopPlan: plan,
        installAccess: {
          state:
            valid && isUuid(plan.approvalVersionId)
              ? 'requestable'
              : 'restricted',
        },
      };
    const usable =
      valid &&
      plan.approvalVersionId === undefined &&
      ['ready', 'incompatible', 'conflict', 'blocked', 'opted_out'].includes(
        plan.status,
      ) &&
      (plan.status !== 'ready' ||
        (target?.packageId === pack.id &&
          target.kind === pack.kind &&
          target.tenantId === pack.tenantId &&
          typeof target.versionId === 'string' &&
          target.versionId &&
          typeof target.version === 'string' &&
          target.version &&
          (target.versionId !== pack.defaultVersionId ||
            !pack.market ||
            pack.market.version === target.version)));
    return { ...pack, desktopPlan: usable ? plan : 'unavailable' };
  });
}
