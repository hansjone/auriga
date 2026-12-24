import type { DesktopPlan, SkillPackage } from './resources';

export function canReadPackage(pack: SkillPackage) {
  const access = pack.installAccess;
  if (access === undefined) return true; // Legacy filtered directory.
  return (
    access?.state === 'allowed' &&
    (access.expiresAt === undefined ||
      Date.parse(access.expiresAt) > Date.now())
  );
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

type PlanItem = DesktopPlan &
  Pick<SkillPackage, 'installAccess'> & { packageId: string };
export function applyDesktopPlan(packages: SkillPackage[], items: unknown) {
  const byId = new Map<string, PlanItem | undefined>();
  if (Array.isArray(items)) {
    for (const item of items as PlanItem[]) {
      if (typeof item?.packageId !== 'string') continue;
      byId.set(item.packageId, byId.has(item.packageId) ? undefined : item);
    }
  }
  return packages.map((pack) => {
    if (pack.kind !== 'plugin' || !pack.installAccess || !canReadPackage(pack))
      return pack;
    const plan = byId.get(pack.id);
    const target = plan?.identity;
    // Never guess a default version from a missing, ambiguous or mismatched result.
    const valid =
      plan &&
      ['required', 'default', 'optional'].includes(plan.installationMode) &&
      ['ready', 'incompatible', 'conflict', 'blocked', 'opted_out'].includes(
        plan.status,
      ) &&
      Number.isSafeInteger(plan.installationRevision) &&
      plan.installationRevision >= 0 &&
      (plan.status !== 'ready' ||
        (target?.packageId === pack.id &&
          target.kind === pack.kind &&
          target.tenantId === pack.tenantId &&
          typeof target.versionId === 'string' &&
          target.versionId.length > 0 &&
          typeof target.version === 'string' &&
          target.version.length > 0 &&
          (target.versionId !== pack.defaultVersionId ||
            !pack.market ||
            pack.market.version === target.version)));
    if (!valid) return { ...pack, desktopPlan: 'unavailable' as const };
    // A compatible build can require permissions outside the default grant.
    // A plan may narrow directory access, never grant it.
    if (
      plan.status === 'blocked' &&
      plan.installAccess &&
      plan.installAccess.state !== 'allowed'
    )
      return { ...pack, desktopPlan: plan, installAccess: plan.installAccess };
    return { ...pack, desktopPlan: plan };
  });
}
