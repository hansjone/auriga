import type { components } from '../../shared/src/generated/resource';

export type ResourcePackage = components['schemas']['Package'];
export type ResourceVersion = components['schemas']['Version'];
export type PackagePage = components['schemas']['PackagePage'];
export type VersionPage = components['schemas']['VersionPage'];
export interface LocalObservation {
  state: 'installed' | 'not_installed' | 'unknown';
  installed?: boolean;
  version?: string;
  enabled?: boolean;
  active?: boolean;
}
export interface LocalResource {
  nativeSourceId?: string;
  lastKnown?: true;
  id: string;
  kind: 'plugin' | 'skill';
  name: string;
  state: 'installed';
  version?: string;
  description?: string;
  provider?: string;
  enabled?: boolean;
  active?: boolean;
}
// Desktop catalog projection, not cloud package metadata or native name matching.
interface PluginUpgradeOffer {
  upgradeAvailable?: boolean;
  upgradeFromVersion?: string;
  /** Owned local install without verified market receipt/source; UI confirms overwrite. */
  upgradeOverwriteConfirm?: boolean;
  overwriteSourceId?: string;
}

export type InstallAccess = {
  state: 'allowed' | 'requestable' | 'pending' | 'rejected' | 'restricted';
  /** The default grant does not cover this device's candidate. */
  reapply?: boolean;
  reason?: string;
  expiresAt?: string;
};

type DesktopTarget = components['schemas']['UnifiedDesktopTarget'];
// Manual market plans reject automatic-only outcomes in applyDesktopPlan.
export type DesktopPlan = DesktopTarget &
  PluginUpgradeOffer & {
    status: Exclude<DesktopTarget['status'], 'unsupported'>;
    packageName?: string;
    localObservation?: LocalObservation;
    approvalState?: 'pending' | 'rejected' | 'requestable';
    approvalReason?: string;
  };

export type SkillPackage = components['schemas']['UnifiedPackage'] &
  PluginUpgradeOffer & {
    installAccess?: InstallAccess;
    /** Resolved locally from desktop-plan, never from a list response. */
    desktopPlan?: DesktopPlan | 'unavailable';
    packageName?: string;
    market?: NonNullable<components['schemas']['UnifiedPackage']['market']> & {
      packageName?: string;
    };
    localObservation?: LocalObservation;
  };
export type SkillVersion = components['schemas']['UnifiedVersion'] &
  PluginUpgradeOffer & {
    localObservation?: LocalObservation;
  };
export type SkillInstallation = components['schemas']['UnifiedInstallation'] & {
  /** Host-resolved native identity; never derived from a market display name. */
  nativeResourceId?: string;
  nativeSourceId?: string;
  /** Display-only device release. Never reuse the installer's selection. */
  localOnly?: true;
  platformRevision?: number;
  lastInstallFailed?: true;
  skillUnconfirmed?: 'missing' | 'unknown';
  activationRestart?: 'pending' | 'deferred' | 'unavailable';
  activationRestartRequestId?: string;
  pluginFailure?: {
    reason: string;
    trace_id: string;
    stage?: string;
    detail?: string;
  };
  skillFailure?: {
    reason: string;
    trace_id: string;
    stage?: string;
    detail?: string;
  };
  pluginObservation?: {
    state: 'installed' | 'not_installed' | 'unknown';
    installed?: boolean;
    enabled?: boolean;
    active?: boolean;
    version?: string;
  };
};

// The host owns authentication. Never fall back to window.fetch or apiBase.
interface NativePluginMeta {
  title?: string | Readonly<Record<string, string>>;
  description?: string | Readonly<Record<string, string>>;
}

export interface NativePluginComponent {
  /** Live DSH entry id; absent when the parent bundle is disabled and only declared. */
  entryId?: string;
  moduleName: string;
  title?: string;
  description?: string;
  meta?: NativePluginMeta;
  enabled: boolean;
  fiberPhase?: string;
  error?: string;
}

export interface NativePluginBundle {
  name: string;
  version?: string;
  description?: string;
  meta?: NativePluginMeta;
  enabled: boolean;
  installed: boolean;
  removable?: boolean;
  source?: string;
  error?: string;
  components: NativePluginComponent[];
}

export interface NativePluginManager {
  inspect: (packageName: string) => Promise<NativePluginBundle | null>;
  setBundleEnabled: (
    name: string,
    enabled: boolean,
  ) => Promise<{ restartRequired?: boolean }>;
  setPluginEnabled: (
    entryId: string,
    enabled: boolean,
  ) => Promise<{ restartRequired?: boolean }>;
  removeBundle: (name: string) => Promise<{ restartRequired?: boolean }>;
}

export interface PanelContext {
  mode?: 'connect' | 'standalone';
  protocol?: number;
  locale?: string;
  theme?: 'dark' | 'light';
  apiBase?: string;
  fetch?: (path: string, init?: RequestInit) => Promise<Response>;
  listInstalled?: () => Promise<unknown>;
  nativePluginManager?: NativePluginManager;
  onCloudPluginsPending?: (keys: string[]) => void;
  catalogSession?: { ownerId: string; generation?: string; portal?: true };
  memberResources?: {
    list: (signal: AbortSignal) => Promise<unknown>;
    apply: (
      input: import('./members').MemberInput,
      signal: AbortSignal,
    ) => Promise<unknown>;
  };
}

export type Failure =
  | 'unavailable'
  | 'auth'
  | 'forbidden'
  | 'missing'
  | 'limited'
  | 'invalid'
  | 'verification'
  | 'setup'
  | 'conflict'
  | 'stepup';
export class ResourceError extends Error {
  constructor(public readonly reason: Failure) {
    super(reason);
  }
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const oneOf = (value: unknown, choices: string[]) =>
  typeof value === 'string' && choices.includes(value);
const id = (value: unknown): value is string =>
  typeof value === 'string' && uuid.test(value);
export { id as isUuid };
const shortText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max;
const revision = (value: unknown) =>
  Number.isSafeInteger(value) && Number(value) > 0;

function isPackage(value: unknown): value is ResourcePackage {
  return (
    record(value) &&
    id(value.id) &&
    id(value.tenantId) &&
    id(value.ownerId) &&
    shortText(value.name, 214) &&
    value.kind === 'plugin' &&
    oneOf(value.level, ['l0', 'l1', 'l2', 'l3', 'l4']) &&
    oneOf(value.visibility, ['tenant', 'members', 'groups', 'private']) &&
    Array.isArray(value.groupIds) &&
    value.groupIds.every(id) &&
    revision(value.revision) &&
    typeof value.createdAt === 'string' &&
    Number.isFinite(Date.parse(value.createdAt)) &&
    typeof value.enabled === 'boolean' &&
    (value.defaultVersionId === null || id(value.defaultVersionId))
  );
}

export function isVersion(value: unknown): value is ResourceVersion {
  return (
    record(value) &&
    id(value.id) &&
    id(value.packageId) &&
    shortText(value.version, 128) &&
    typeof value.digest === 'string' &&
    /^sha256:[0-9a-f]{64}$/.test(value.digest) &&
    revision(value.sizeBytes) &&
    Number(value.sizeBytes) <= 536870912 &&
    value.mediaType === 'application/gzip' &&
    revision(value.revision) &&
    oneOf(value.state, [
      'draft',
      'pending_review',
      'approved',
      'rejected',
      'published',
      'deprecated',
      'withdrawn',
    ]) &&
    typeof value.createdAt === 'string' &&
    Number.isFinite(Date.parse(value.createdAt))
  );
}

function page<T>(
  value: unknown,
  valid: (item: unknown) => item is T,
): { items: T[]; nextCursor?: string } {
  if (
    !record(value) ||
    !Array.isArray(value.items) ||
    value.items.length > 200 ||
    !value.items.every(valid) ||
    (value.nextCursor !== undefined && typeof value.nextCursor !== 'string')
  ) {
    throw new ResourceError('invalid');
  }
  return {
    items: value.items,
    // The response contract permits an empty string for the terminal page.
    nextCursor: value.nextCursor === '' ? undefined : value.nextCursor,
  };
}

export function canReadResources(context?: PanelContext): boolean {
  return (
    context?.mode === 'connect' &&
    context.protocol === 1 &&
    typeof context.fetch === 'function'
  );
}

export type InstalledResource =
  | {
      id: string;
      name: string;
      enabled: boolean | 'conditional';
      phase: string | null;
      version?: string;
      preset?: string;
      unavailable?: false;
    }
  | {
      id: string;
      name: string;
      unavailable: true;
    };

// DSH public pluginInventory.list projection; never infer package IDs from module names.
export async function readInstalledResources(
  context?: PanelContext,
): Promise<InstalledResource[]> {
  if (context?.protocol !== 1 || !context.listInstalled)
    throw new ResourceError('unavailable');
  const value = await context.listInstalled();
  if (
    !record(value) ||
    !Array.isArray(value.entries) ||
    value.entries.length > 10000
  )
    throw new ResourceError('invalid');
  const result: InstalledResource[] = [];
  const versions = new Map<string, string | undefined>();
  let bundleRows = 0;
  if (value.bundles !== undefined) {
    if (!Array.isArray(value.bundles) || value.bundles.length > 10000)
      throw new ResourceError('invalid');
    for (const bundle of value.bundles) {
      if (
        !record(bundle) ||
        !shortText(bundle.name, 214) ||
        (bundle.version !== undefined && !shortText(bundle.version, 128)) ||
        !Array.isArray(bundle.rows) ||
        bundle.rows.length > 10000
      )
        throw new ResourceError('invalid');
      for (const row of bundle.rows) {
        if (++bundleRows > 10000) throw new ResourceError('invalid');
        if (!record(row) || !shortText(row.moduleName, 1024))
          throw new ResourceError('invalid');
        versions.set(
          row.moduleName,
          versions.has(row.moduleName)
            ? undefined
            : (bundle.version as string | undefined),
        );
      }
    }
  }
  function append(row: unknown, preset?: string) {
    if (
      !record(row) ||
      !shortText(row.moduleName, 1024) ||
      !(shortText(row.entryId, 1024) || (preset && row.entryId === null)) ||
      !(
        typeof row.enabled === 'boolean' ||
        (preset && row.enabled === 'conditional')
      ) ||
      !(
        row.fiberPhase === null ||
        oneOf(row.fiberPhase, [
          'pending',
          'loading',
          'active',
          'failed',
          'unloading',
        ])
      )
    )
      throw new ResourceError('invalid');
    result.push({
      id: String(row.entryId ?? result.length),
      name: row.moduleName,
      enabled: row.enabled as boolean | 'conditional',
      phase: row.fiberPhase as string | null,
      version: versions.get(row.moduleName),
      preset,
    });
  }
  value.entries.forEach((row) => append(row));
  if (value.agentPresets !== undefined) {
    if (!Array.isArray(value.agentPresets) || value.agentPresets.length > 1000)
      throw new ResourceError('invalid');
    for (const preset of value.agentPresets) {
      if (
        !record(preset) ||
        !shortText(preset.id, 1024) ||
        !Array.isArray(preset.rows)
      )
        throw new ResourceError('unavailable');
      if (preset.rows.length + result.length > 10000)
        throw new ResourceError('invalid');
      if (preset.broken !== undefined) {
        if (typeof preset.broken !== 'string' || preset.rows.length !== 0)
          throw new ResourceError('invalid');
        result.push({
          id: preset.id,
          name: shortText(preset.name, 1024) ? preset.name : preset.id,
          unavailable: true,
        });
        continue;
      }
      preset.rows.forEach((row) =>
        append(
          row,
          typeof preset.name === 'string' ? preset.name : (preset.id as string),
        ),
      );
    }
  }
  return result;
}

export function createResourceReader(context: PanelContext) {
  if (!canReadResources(context)) throw new ResourceError('unavailable');
  const hostFetch = context.fetch!;
  async function read(path: string, signal: AbortSignal): Promise<unknown> {
    let response: Response;
    try {
      response = await hostFetch(path, {
        method: 'GET',
        signal,
        cache: 'no-store',
        redirect: 'error',
        headers: { accept: 'application/json' },
      });
    } catch {
      throw new ResourceError('unavailable');
    }
    if (!response.ok) {
      const reasons: Record<number, Failure> = {
        401: 'auth',
        403: 'forbidden',
        404: 'missing',
        429: 'limited',
      };
      throw new ResourceError(reasons[response.status] ?? 'unavailable');
    }
    if (
      !response.headers
        .get('content-type')
        ?.toLowerCase()
        .startsWith('application/json')
    )
      throw new ResourceError('invalid');
    try {
      return await response.json();
    } catch {
      throw new ResourceError('invalid');
    }
  }
  const base = '/api/resource/v1/packages';
  const query = (cursor?: string) =>
    `?${new URLSearchParams({ limit: '50', ...(cursor ? { cursor } : {}) })}`;
  function packagePath(packageId: string) {
    if (!id(packageId)) throw new ResourceError('invalid');
    return `${base}/${packageId}`;
  }
  return {
    async list(signal: AbortSignal, cursor?: string): Promise<PackagePage> {
      return page(await read(base + query(cursor), signal), isPackage);
    },
    async detail(
      packageId: string,
      signal: AbortSignal,
    ): Promise<ResourcePackage> {
      const value = await read(packagePath(packageId), signal);
      if (!isPackage(value) || value.id !== packageId)
        throw new ResourceError('invalid');
      return value;
    },
    async versions(
      packageId: string,
      signal: AbortSignal,
      cursor?: string,
    ): Promise<VersionPage> {
      const value = page(
        await read(
          packagePath(packageId) + '/versions' + query(cursor),
          signal,
        ),
        isVersion,
      );
      if (value.items.some((item) => item.packageId !== packageId))
        throw new ResourceError('invalid');
      return value;
    },
    async version(
      packageId: string,
      versionId: string,
      signal: AbortSignal,
    ): Promise<ResourceVersion> {
      if (!id(versionId)) throw new ResourceError('invalid');
      const value = await read(
        `${packagePath(packageId)}/versions/${versionId}`,
        signal,
      );
      if (
        !isVersion(value) ||
        value.id !== versionId ||
        value.packageId !== packageId
      )
        throw new ResourceError('invalid');
      return value;
    },
  };
}
