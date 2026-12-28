import {
  readResourceTagOptions,
  type ResourceTagOptions,
  type ResourceTags,
} from '../../shared/src/resource-metadata';
import {
  allPluginPackages,
  readCategoryOptions,
  type CategoryOption,
  validateStar,
  type MarketSort,
} from '../../shared/src/plugin-market';
import {
  ResourceDiagnosticError,
  resourceResponseError,
} from './resource-diagnostics';
import {
  applyDesktopPlan,
  approvalAccess,
  canInstallVersion,
  canReadPackage,
  canRequest,
  installVersionId,
  needsDesktopPlan,
} from './install-access';
import type {
  PanelContext,
  LocalResource,
  SkillInstallation,
  SkillPackage,
  SkillVersion,
} from './resources';

type HostFetch = NonNullable<PanelContext['fetch']>;
type CatalogScope = NonNullable<PanelContext['catalogSession']>;
type Kind = 'plugin' | 'skill';
const skillFastPollMs = 30_000;
const skillPollBudgetMs = 300_000;
type Action = {
  packageId: string;
  versionId: string;
  revision: number;
  key?: string;
  action?: string;
  upgrade?: true;
  overwriteFromVersion?: string;
  overwriteSourceId?: string;
};
const samePluginSelection = (a: Action, b: Action) =>
  a.packageId === b.packageId &&
  a.versionId === b.versionId &&
  a.action === b.action &&
  a.upgrade === b.upgrade &&
  a.overwriteFromVersion === b.overwriteFromVersion &&
  a.overwriteSourceId === b.overwriteSourceId;

type PluginOperation = {
  packageId: string;
  versionId: string;
  phase: string;
  attempt?: { index: number; total: number };
  queued?: string[];
};

export interface InstallationSnapshot {
  identity?: { ownerId: string; tenantId: string };
  items: SkillInstallation[];
  cloudUnavailable?: boolean;
  localResources?: LocalResource[];
  inventoryRevision?: number;
  inventoryEpoch?: string;
  inventoryScan?: number;
  unknownPlugins?: string[];
  localInventory?: {
    plugins: 'available' | 'unknown';
    skills: 'available' | 'unknown';
  };
  sharedAvailable?: boolean;
  sharedUnavailableReason?: string;
  pendingRestart?: boolean;
  hostBusy?: boolean;
  policyCacheUnavailable?: boolean;
  blockedPersonalPlugins?: string[];
  personalPluginPolicyPendingRestart?: boolean;
  allowPersonalPlugins?: boolean;
}

export function validateInstallations(value: InstallationSnapshot) {
  if (
    !value ||
    [
      'cloudUnavailable',
      'sharedAvailable',
      'pendingRestart',
      'hostBusy',
      'policyCacheUnavailable',
      'personalPluginPolicyPendingRestart',
      'allowPersonalPlugins',
    ].some(
      (key) =>
        key in value &&
        typeof value[key as keyof InstallationSnapshot] !== 'boolean',
    ) ||
    [value.inventoryRevision, value.inventoryScan].some(
      (n) => n !== undefined && (!Number.isSafeInteger(n) || n < 1),
    ) ||
    (value.inventoryEpoch !== undefined &&
      typeof value.inventoryEpoch !== 'string') ||
    !Array.isArray(value.items) ||
    value.items.length > 10000 ||
    value.items.some(
      (row) =>
        !row?.resource?.identity ||
        !['plugin', 'skill'].includes(row.resource.identity.kind) ||
        (row.activationRestart !== undefined &&
          (row.resource.identity.kind !== 'skill' ||
            row.state !== 'applying' ||
            !['pending', 'deferred', 'unavailable'].includes(
              row.activationRestart,
            ))) ||
        (row.activationRestartRequestId !== undefined &&
          ((row.activationRestart !== 'pending' &&
            row.activationRestart !== 'deferred') ||
            typeof row.activationRestartRequestId !== 'string' ||
            !/^[a-f0-9-]{36}$/.test(row.activationRestartRequestId))) ||
        (row.pluginObservation !== undefined &&
          (!row.pluginObservation ||
            !['installed', 'not_installed', 'unknown'].includes(
              row.pluginObservation.state,
            ) ||
            ['installed', 'enabled', 'active'].some(
              (key) =>
                key in row.pluginObservation! &&
                typeof row.pluginObservation![
                  key as 'installed' | 'enabled' | 'active'
                ] !== 'boolean',
            ) ||
            (row.pluginObservation.version !== undefined &&
              typeof row.pluginObservation.version !== 'string'))),
    )
  )
    throw new Error('invalid');
  if (
    value.localResources !== undefined &&
    (!Array.isArray(value.localResources) ||
      value.localResources.length > 10000 ||
      value.localResources.some(
        (row) =>
          !row ||
          typeof row.id !== 'string' ||
          typeof row.name !== 'string' ||
          !['plugin', 'skill'].includes(row.kind) ||
          row.state !== 'installed' ||
          ['version', 'description', 'provider'].some(
            (key) =>
              key in row && typeof row[key as keyof LocalResource] !== 'string',
          ) ||
          ['enabled', 'active'].some(
            (key) =>
              key in row &&
              typeof row[key as keyof LocalResource] !== 'boolean',
          ),
      ))
  )
    throw new Error('invalid');
  if (
    value.localInventory !== undefined &&
    (!value.localInventory ||
      !['available', 'unknown'].includes(value.localInventory.plugins) ||
      !['available', 'unknown'].includes(value.localInventory.skills))
  )
    throw new Error('invalid');
  const blocked = value.blockedPersonalPlugins ?? [];
  const unknown = value.unknownPlugins ?? [];
  if (
    [blocked, unknown].some(
      (names) =>
        !Array.isArray(names) ||
        names.length > 10000 ||
        names.some((name) => typeof name !== 'string' || name.length > 214),
    )
  )
    throw new Error('invalid');
  return value;
}

export async function catalogRequest(
  fetch: HostFetch,
  path: string,
  parent?: AbortSignal,
  body?: unknown,
  scope?: CatalogScope,
  summaryList = false,
  inventoryRefresh = false,
) {
  const controller = new AbortController();
  let cancel: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const aborted = new Promise<never>((_, reject) => {
    cancel = () => {
      controller.abort();
      reject(new ResourceDiagnosticError('platform_unreachable'));
    };
    parent?.addEventListener('abort', cancel, { once: true });
    if (parent?.aborted) cancel();
    else timer = setTimeout(cancel, body === undefined ? 25000 : 90000);
  });
  try {
    return await Promise.race([
      aborted,
      (async () => {
        if (controller.signal.aborted) throw new Error('unavailable');
        let response: Response;
        try {
          response = await fetch('catalog/' + path, {
            method: body === undefined ? 'GET' : 'POST',
            cache: 'no-store',
            redirect: 'error',
            signal: controller.signal,
            headers: {
              accept: 'application/json',
              ...(summaryList ? { 'x-auriga-catalog-view': 'summary' } : {}),
              ...(inventoryRefresh
                ? { 'x-auriga-inventory-refresh': '1' }
                : {}),
              ...(scope ? { 'x-auriga-catalog-owner': scope.ownerId } : {}),
              ...(scope?.generation
                ? { 'x-auriga-catalog-generation': scope.generation }
                : {}),
              ...(body === undefined
                ? {}
                : {
                    'content-type': 'application/json',
                    'x-auriga-catalog': '1',
                  }),
            },
            body: body === undefined ? undefined : JSON.stringify(body),
          });
        } catch (error) {
          if (error instanceof ResourceDiagnosticError) throw error;
          throw new ResourceDiagnosticError('platform_unreachable');
        }
        if (!response.ok)
          throw Object.assign(await resourceResponseError(response), {
            status: response.status,
          });
        if (
          !response.headers.get('content-type')?.startsWith('application/json')
        )
          throw new Error('invalid');
        return response.json();
      })(),
    ]);
  } finally {
    clearTimeout(timer);
    if (cancel) parent?.removeEventListener('abort', cancel);
  }
}

export function catalogStatus(error: unknown) {
  return error instanceof ResourceDiagnosticError
    ? (error as ResourceDiagnosticError & { status?: number }).status
    : undefined;
}

export function isCatalogAccessError(error: unknown) {
  const status = catalogStatus(error);
  return status === 401 || status === 403;
}

type NativeInventory = Pick<
  InstallationSnapshot,
  'localInventory' | 'localResources' | 'unknownPlugins'
>;

function isHostBusy(error: unknown) {
  return (
    error instanceof ResourceDiagnosticError && error.reason === 'host_busy'
  );
}

function isTransientCatalogError(error: unknown) {
  const status = catalogStatus(error);
  return (
    isHostBusy(error) ||
    status === 401 ||
    status === 408 ||
    status === 429 ||
    (status !== undefined && status >= 500) ||
    (status === undefined &&
      error instanceof ResourceDiagnosticError &&
      error.reason === 'platform_unreachable')
  );
}

// Distinguish a contradictory account response from an unqualified HTTP 401.
class CatalogIdentityMismatch extends ResourceDiagnosticError {
  readonly status = 401;
  constructor() {
    super('unauthenticated');
  }
}

// A denial or contradictory identity must win over concurrent transport errors.
function preferredCatalogFailure(failures: unknown[]) {
  return (
    failures.find((error) => error instanceof CatalogIdentityMismatch) ??
    failures.find((error) => catalogStatus(error) === 403) ??
    failures.find((error) => !isTransientCatalogError(error)) ??
    failures.find((error) => catalogStatus(error) === 401) ??
    failures[0]
  );
}

function isHardCatalogFailure(error: unknown) {
  return (
    error instanceof CatalogIdentityMismatch ||
    catalogStatus(error) === 403 ||
    catalogStatus(error) === 401 ||
    !isTransientCatalogError(error)
  );
}

async function readTogether<T extends readonly unknown[]>(tasks: T) {
  const results = await Promise.allSettled(tasks);
  const failures = results.flatMap((result) =>
    result.status === 'rejected' ? [result.reason as unknown] : [],
  );
  if (failures.length) throw preferredCatalogFailure(failures);
  return results.map(
    (result) => (result as PromiseFulfilledResult<unknown>).value,
  ) as {
    -readonly [K in keyof T]: Awaited<T[K]>;
  };
}

/** Local inventory may commit even when the market side is only transiently down. */
async function readInstallationsWithMarket<I, M>(
  installationsTask: Promise<I> | I,
  marketTask: Promise<M> | M,
): Promise<
  | { installations: I; marketPage: M }
  | { installations: I; marketError: unknown }
> {
  const results = await Promise.allSettled([
    Promise.resolve(installationsTask),
    Promise.resolve(marketTask),
  ]);
  const installationsResult = results[0];
  const marketResult = results[1];
  if (installationsResult.status === 'rejected') {
    throw preferredCatalogFailure(
      marketResult.status === 'rejected'
        ? [installationsResult.reason, marketResult.reason]
        : [installationsResult.reason],
    );
  }
  if (marketResult.status === 'fulfilled') {
    return {
      installations: installationsResult.value,
      marketPage: marketResult.value,
    };
  }
  // Never discard local inventory when only the market request fails (including 401/403/timeout).
  if (marketResult.reason instanceof CatalogIdentityMismatch)
    throw preferredCatalogFailure([marketResult.reason]);
  return {
    installations: installationsResult.value,
    marketError: marketResult.reason,
  };
}

type Listing = {
  packages: SkillPackage[];
  cursor?: string;
  summaries: Map<string, SkillVersion>;
};
type VersionPage = { items: SkillVersion[]; nextCursor?: string };
export const defaultMarketPageSize = 48;
export type MarketListQuery = {
  page: number;
  pageSize: number;
  kind?: Kind;
  search: string;
  category?: string;
  tag?: string;
  tagLocale?: keyof ResourceTags;
  sort: MarketSort;
};
export type MarketPage = {
  packages: SkillPackage[];
  summaries: Map<string, SkillVersion>;
  total: number;
  query: MarketListQuery;
  requestedPage: number;
  categoryOptions?: CategoryOption[];
  tagOptions?: ResourceTagOptions;
};

// Inventory arrays are immutable after a read. Index once per snapshot, not
// once per visible card on every render.
function indexNative(rows: LocalResource[]) {
  const byName = {
    plugin: new Map<string, LocalResource>(),
    skill: new Map<string, LocalResource>(),
  };
  for (const row of rows) byName[row.kind].set(row.name, row);
  return { byName };
}
const nativeIndexes = new WeakMap<
  LocalResource[],
  ReturnType<typeof indexNative>
>();
export function nativeIndex(
  inventory?: Pick<InstallationSnapshot, 'localResources'>,
) {
  const rows = inventory?.localResources;
  if (!rows) return;
  let index = nativeIndexes.get(rows);
  if (!index) nativeIndexes.set(rows, (index = indexNative(rows)));
  return index;
}
// Without the npm identity we need a manifest read, even for identical names.
export function needsNativeIdentity(
  pack: SkillPackage,
  inventory?: NativeInventory,
) {
  if (pack.kind !== 'plugin' || pack.packageName || pack.market?.packageName)
    return false;
  // Even an identical display name is not a native npm identity.
  return !!(
    nativeIndex(inventory)?.byName.plugin.size ||
    inventory?.unknownPlugins?.length
  );
}

export function marketPath(query: MarketListQuery) {
  const params = new URLSearchParams({
    limit: String(query.pageSize),
    page: String(query.page),
  });
  for (const key of [
    'kind',
    'search',
    'category',
    'tag',
    'tagLocale',
    'sort',
  ] as const) {
    const value = key === 'search' ? query.search.trim() : query[key];
    if (value) params.set(key, value);
  }
  return 'packages?' + params;
}

export function readMarketPage(
  query: MarketListQuery,
  value: {
    items?: unknown;
    total?: unknown;
    tagOptions?: unknown;
    categoryOptions?: unknown;
  },
) {
  if (
    !Array.isArray(value.items) ||
    value.items.length > query.pageSize ||
    value.items.some(
      (pack: SkillPackage) =>
        !pack ||
        !['plugin', 'skill'].includes(pack.kind) ||
        (query.kind && pack.kind !== query.kind),
    ) ||
    typeof value.total !== 'number' ||
    !Number.isSafeInteger(value.total) ||
    value.total < 0
  )
    throw new Error('invalid');
  const packages = value.items as SkillPackage[];
  if (new Set(packages.map((pack) => pack.id)).size !== packages.length)
    throw new Error('invalid');
  return {
    packages,
    total: value.total,
    tagOptions: readResourceTagOptions(value.tagOptions),
    categoryOptions: readCategoryOptions(value.categoryOptions),
  };
}

// Every filter encoded in the request also participates in the cache key.
export const marketQueryKey = marketPath;

export function marketVersionId(pack: SkillPackage) {
  if (!canReadPackage(pack)) return;
  if (pack.desktopPlan) return installVersionId(pack);
  if (!pack.enabled && pack.latestVersion) return pack.latestVersion.versionId;
  return pack.defaultVersionId ?? pack.latestVersion?.versionId;
}

const marketCacheMaxAge = 60_000;
const versionCacheMaxAge = 300_000;
const marketCacheLimit = 24;
const versionCacheLimit = 64;

function kindListing(page: MarketPage, kind: Kind): Listing {
  const packages = page.packages.filter((pack) => pack.kind === kind);
  const summaries = new Map<string, SkillVersion>();
  for (const { id } of packages) {
    const summary = page.summaries.get(id);
    if (summary) summaries.set(id, summary);
  }
  return { packages, summaries };
}

function kindPage(page: MarketPage, query: MarketListQuery): MarketPage {
  const listing = kindListing(page, query.kind!);
  return {
    ...listing,
    total: listing.packages.length,
    query,
    requestedPage: query.page,
  };
}

function sameCatalogValue(a: unknown, b: unknown) {
  const encode = (value: unknown) =>
    JSON.stringify(value, (_key, item) =>
      item instanceof Map
        ? [...item].sort(([a], [b]) => a.localeCompare(b))
        : item,
    );
  return encode(a) === encode(b);
}

type Snapshot = {
  market: Record<Kind, Listing>;
  marketPage?: MarketPage;
  installations: InstallationSnapshot;
};

type RefreshOptions = {
  installationsOnly?: boolean;
  nativeChecked?: boolean;
  view?: AbortSignal;
};

export class DesktopCatalog {
  readonly listeners = new Set<() => void>();
  readonly versions = new Map<string, VersionPage>();
  versionFailure?: { packageId: string; error: unknown };
  #versionCachedAt = new Map<string, number>();
  #forgetVersion(id: string) {
    this.versions.delete(id);
    this.#versionCachedAt.delete(id);
  }
  #rememberVersion(id: string, page: VersionPage) {
    this.#forgetVersion(id);
    this.versions.set(id, page);
    this.#versionCachedAt.set(id, Date.now());
    if (this.versions.size > versionCacheLimit) {
      const oldest = this.versions.keys().next().value;
      if (oldest !== undefined) this.#forgetVersion(oldest);
    }
  }
  #clearVersions() {
    this.versions.clear();
    this.#versionCachedAt.clear();
    this.versionFailure = undefined;
  }
  snapshot?: Snapshot;
  #busyNative = false;
  #observedNative?: NativeInventory;
  get nativeInventory() {
    return this.#observedNative ?? this.snapshot?.installations;
  }
  error?: unknown;
  // Keep a successful same-session snapshot visible, but do not use it to
  // authorize actions. Only a successful refresh clears this state.
  stale = false;
  loading = false;
  mutating = false;
  pluginOperation?: PluginOperation;
  syncState: 'idle' | 'waiting' | 'syncing' | 'paused' = 'idle';
  syncReason?: 'host_busy';
  #syncTimer?: ReturnType<typeof setTimeout>;
  private syncAttempt = 0;
  #syncWork?: (signal: AbortSignal) => Promise<void>;

  #stopSync() {
    clearTimeout(this.#syncTimer);
    this.#syncTimer = undefined;
    this.#syncWork = undefined;
    this.syncAttempt = 0;
    this.syncState = 'idle';
    this.syncReason = undefined;
  }

  private scheduleSync() {
    if (
      !this.#syncWork ||
      this.#suspended ||
      this.#syncTimer ||
      this.#lifetime.signal.aborted ||
      this.readOperation ||
      this.mutating
    )
      return;
    const delays = [1000, 2000, 4000, 8000, 16000, 30000];
    if (this.syncAttempt >= delays.length) {
      this.syncState = 'paused';
      return;
    }
    this.syncState = 'waiting';
    this.#syncTimer = setTimeout(() => {
      this.#syncTimer = undefined;
      const work = this.#syncWork;
      if (!work || this.#lifetime.signal.aborted) return;
      if (this.readOperation || this.mutating) return;
      this.syncAttempt++;
      void this.run(work, true);
    }, delays[this.syncAttempt]);
  }

  #busy(work?: (signal: AbortSignal) => Promise<void>) {
    this.stale = true; // Still a write fence; the visible snapshot is not replaced.
    this.error = undefined;
    this.syncReason = 'host_busy';
    this.#syncWork =
      work ??
      this.#syncWork ??
      (async (signal) => {
        const before = this.snapshot;
        const installations = await this.#readInstallations(signal);
        if (
          signal.aborted ||
          this.mutating ||
          this.snapshot !== before ||
          !before
        )
          return;
        this.#readPluginSelection(installations);
        this.snapshot = { ...before, installations };
        this.stale = false;
      });
    this.scheduleSync();
  }

  #started = false;
  #lastQuery?: MarketListQuery;
  #marketPages = new Map<string, { page: MarketPage; at: number }>();

  #cachedPage(query: MarketListQuery, allowExpired = false) {
    const now = Date.now();
    const entry = this.#marketPages.get(marketQueryKey(query));
    if (entry && (allowExpired || now - entry.at < marketCacheMaxAge))
      return entry.page;
    // When the unfiltered catalog already fits on a single page (e.g. a few
    // skills/plugins), derive kind-filtered views locally with zero network round-trips.
    if (query.kind && query.page === 1) {
      const allKey = marketQueryKey({ ...query, kind: undefined });
      const allEntry = this.#marketPages.get(allKey);
      if (
        allEntry &&
        !allEntry.page.tagOptions &&
        !allEntry.page.categoryOptions &&
        (allowExpired || now - allEntry.at < marketCacheMaxAge) &&
        allEntry.page.total <= allEntry.page.packages.length
      ) {
        const derived = kindPage(allEntry.page, query);
        this.#rememberPage(derived, allEntry.at);
        return derived;
      }
    }
  }

  // A scoped list response is safe to display, but never an installation or
  // authorization snapshot. Discard it on suspension, denial or scope change.
  #preview?: MarketPage;
  #previewNavigation?: {
    base: MarketPage;
    key: string;
    controller: AbortController;
    page?: MarketPage;
  };

  #navigatePreview(query: MarketListQuery) {
    const base = this.#preview;
    if (!base || this.snapshot || !this.readOperation) return;
    const key = marketQueryKey(query);
    if (
      this.#previewNavigation?.base === base &&
      this.#previewNavigation.key === key
    )
      return;
    this.#previewNavigation?.controller.abort();
    this.#previewNavigation = undefined;
    if (key === marketQueryKey(base.query)) return;
    const controller = new AbortController();
    const nav = (this.#previewNavigation = {
      base,
      key,
      controller,
      page: undefined as MarketPage | undefined,
    });
    if (
      query.kind &&
      query.page === 1 &&
      marketQueryKey({ ...query, kind: undefined }) ===
        marketQueryKey(base.query) &&
      !base.tagOptions &&
      !base.categoryOptions &&
      base.total === base.packages.length
    ) {
      nav.page = kindPage(base, query);
      return;
    }
    const signal = AbortSignal.any([
      controller.signal,
      this.readOperation.signal,
      this.#session.signal,
      this.#lifetime.signal,
    ]);
    void this.#packagesPage(query, signal)
      .then((page) => {
        if (signal.aborted || this.#preview !== base) return;
        nav.page = page;
        this.#emit();
      })
      .catch((error: unknown) => {
        if (
          !signal.aborted &&
          this.#preview === base &&
          isCatalogAccessError(error)
        )
          this.rejectAccess(error);
      });
  }

  #withdrawDeniedPreview(signal: AbortSignal, error: unknown) {
    if (!signal.aborted && this.#preview && isCatalogAccessError(error)) {
      this.#clearPreview();
      this.#queuedWork = undefined;
      this.#emit();
    }
  }

  #clearPreview() {
    this.#previewNavigation?.controller.abort();
    this.#previewNavigation = undefined;
    this.#preview = undefined;
  }

  pageFor(query: MarketListQuery) {
    const page = this.snapshot?.marketPage ?? this.#preview;
    const key = marketQueryKey(query);
    if (
      page &&
      (key === marketQueryKey(page.query) ||
        key === marketQueryKey({ ...page.query, page: page.requestedPage }))
    )
      return page;
    if (
      this.#preview &&
      this.#previewNavigation?.base === this.#preview &&
      this.#previewNavigation.key === key
    )
      return this.#previewNavigation.page;
    if (this.stale) return this.#marketPages.get(key)?.page;
    return this.#cachedPage(query, true);
  }

  #rememberPage(page: MarketPage, at = Date.now()) {
    // A search or filter can return a more recent decision than another cached page.
    const decision = (pack: SkillPackage) => [
      pack.installAccess,
      pack.desktopPlan,
    ];
    const latest = new Map(
      page.packages.map((pack) => [pack.id, decision(pack)]),
    );
    for (const [key, entry] of this.#marketPages) {
      if (
        entry.page.packages.some(
          (pack) =>
            latest.has(pack.id) &&
            !sameCatalogValue(decision(pack), latest.get(pack.id)),
        )
      )
        this.#marketPages.delete(key);
    }
    for (const pack of page.packages)
      if (!canReadPackage(pack)) this.#forgetVersion(pack.id);
    const key = marketQueryKey(page.query);
    this.#marketPages.delete(key);
    this.#marketPages.set(key, { page, at });
    if (this.#marketPages.size > marketCacheLimit) {
      const oldest = this.#marketPages.keys().next().value;
      if (oldest !== undefined) this.#marketPages.delete(oldest);
    }
  }
  #lifetime = new AbortController();
  #suspended = false;
  #session = new AbortController();
  #sessionSignal(extra?: AbortSignal) {
    const signals = [this.#lifetime.signal, this.#session.signal];
    if (extra) signals.push(extra);
    return AbortSignal.any(signals);
  }
  #progressTimer?: ReturnType<typeof setTimeout>;
  #installationPoll?: AbortController;
  #pollUntil = 0;
  #reconciliationRemaining?: number;

  #observePlugin(milliseconds = 300000) {
    this.#pollUntil = Date.now() + milliseconds;
    this.#reconciliationRemaining = undefined;
  }
  /** Track in-flight plugin installations per packageId so installing B never
   * drops A's progress tracking or button lock. */
  #pendingPlugins = new Map<string, Action>();
  get #pendingPlugin(): Action | undefined {
    return this.#pendingPlugins.values().next().value;
  }
  #mutationVersion = 0;
  /** Retained after write-fence release so a manual retry can reuse the original key. */
  #releasedPluginRequest?: Action;
  constructor(
    private fetch: HostFetch,
    private scope: CatalogScope,
  ) {}

  prefetch(mine = false) {
    if (!this.#started)
      return mine
        ? this.refreshMine()
        : this.refresh(
            undefined,
            {
              page: 1,
              pageSize: defaultMarketPageSize,
              search: '',
              sort: '',
            },
            false,
          );
  }

  dispose() {
    this.#clear();
    this.#emit();
    this.listeners.clear();
  }

  suspend() {
    this.#busyNative = false;
    clearTimeout(this.#nativeCheckTimer);
    this.#clearPreview();
    this.#suspended = true;
    this.#session.abort();
    this.#queuedWork = undefined;
    this.#refreshes.clear();
    this.#stopSync();
    this.readOperation?.abort();
    this.#stopSkillPoll();
    const pending = [...this.#pendingPlugins.entries()];
    this.#stopPluginPoll();
    for (const [id, action] of pending) this.#pendingPlugins.set(id, action);
    this.stale = !!this.snapshot;
    this.#emit();
  }

  resume() {
    if (this.#lifetime.signal.aborted) return Promise.resolve();
    if (this.#suspended) {
      this.#suspended = false;
      this.#session = new AbortController();
      if (this.#waitingForSkill) this.#startSkillPoll();
    }
    return this.refreshMine();
  }

  rejectAccess(error: unknown) {
    this.#stopSync();
    this.readOperation?.abort();
    this.#recordFailure(error);
    this.#emit();
  }

  #stopSkillPoll() {
    clearTimeout(this.#skillPollTimer);
    this.#skillPollTimer = undefined;
    this.#skillPollUntil = 0;
    this.#slowSkillPolls = 0;
  }

  #stopPluginPoll() {
    clearTimeout(this.#progressTimer);
    this.#progressTimer = undefined;
    this.#pollUntil = 0;
    this.#reconciliationRemaining = undefined;
    this.pluginOperation = undefined;
    this.#pendingPlugins.clear();
    this.#releasedPluginRequest = undefined;
  }

  #recordFailure(error: unknown) {
    this.#installationPoll?.abort();
    if (isHostBusy(error)) {
      this.#busy();
      return;
    }
    if (isHardCatalogFailure(error)) {
      this.#clearPreview();
    }
    this.#stopSync();
    this.error = error;
    // Failed reads (including sign-out/denial) are not resource deletions.
    // Retain the last successful presentation, with all mutations fenced until
    // a successful refresh. A contradictory owner is the isolation boundary.
    if (error instanceof CatalogIdentityMismatch) {
      this.#dropSnapshot();
      return;
    }
    this.stale = !!this.snapshot;
    if (isCatalogAccessError(error)) {
      this.#stopSkillPoll();
      const pending = [...this.#pendingPlugins.entries()];
      this.#stopPluginPoll();
      // A lost write response remains unresolved, even across an auth failure.
      for (const [id, action] of pending) this.#pendingPlugins.set(id, action);
    }
  }

  #dropSnapshot() {
    this.#nativeFloor = ++this.#nativeRead;
    this.#busyNative = false;
    this.#observedNative = undefined;
    this.#inventoryRevision = undefined;
    this.#inventoryScan = 0;
    this.#inventoryEpoch = undefined;
    this.#nativeChangesPending = false;
    clearTimeout(this.#nativeCheckTimer);
    this.#stopSkillPoll();
    this.#stopPluginPoll();
    this.snapshot = undefined;
    this.#clearPreview();
    this.stale = false;
    this.#marketPages.clear();
    this.#clearVersions();
  }

  #clear() {
    this.#stopSync();
    this.#lifetime.abort();
    this.#dropSnapshot();
    this.#queuedWork = undefined;
    this.error = undefined;
  }

  #emit() {
    for (const listener of this.listeners) listener();
  }

  get #waitingForPlugin() {
    return this.snapshot?.installations.items.some((row) => {
      if (row.resource.identity.kind !== 'plugin' || row.state !== 'applying')
        return false;
      const pending = this.#pendingPlugins.get(row.resource.identity.packageId);
      return !!pending && pending.versionId === row.resource.identity.versionId;
    });
  }

  isTrackingPlugin(packageId: string) {
    return (
      this.#pendingPlugins.has(packageId) ||
      this.pluginOperation?.packageId === packageId ||
      this.pluginOperation?.queued?.includes(packageId) === true
    );
  }

  /**
   * Tracking/queue fingerprint for SkillPanel remounts (Install↔Installing).
   * Phase/attempt stay out so progress text can update in place.
   */
  get pluginTrackingKey() {
    const op = this.pluginOperation;
    return [
      [...this.#pendingPlugins.keys()].sort().join(','),
      op?.packageId ?? '',
      [...(op?.queued ?? [])].sort().join(','),
    ].join('|');
  }

  get pendingPluginResult() {
    return this.#pendingPlugin;
  }

  get #trackingPlugin() {
    return (
      this.#pendingPlugins.size > 0 ||
      this.#waitingForPlugin ||
      this.pluginOperation
    );
  }

  #readPluginSelection(installations: InstallationSnapshot) {
    const matches = (selection?: Action) =>
      selection &&
      installations.items.find(
        (row) =>
          row.resource.identity.packageId === selection.packageId &&
          row.resource.identity.versionId === selection.versionId &&
          row.installationRevision > selection.revision &&
          (row.pluginObservation !== undefined || row.state !== 'applying'),
      );
    // Clear only the request that the authoritative row settles. A success for
    // a later plugin must not drop an earlier uncertain install's idempotency key.
    for (const [id, selection] of [...this.#pendingPlugins.entries()]) {
      const settled = matches(selection);
      if (!settled) continue;
      this.#pendingPlugins.delete(id);
      if (
        settled.state === 'applied' &&
        settled.resource.identity.kind === 'plugin'
      )
        void this.#resolveInstalledPlugin(selection);
    }
    if (matches(this.#releasedPluginRequest))
      this.#releasedPluginRequest = undefined;
  }

  // An empty device needs no manifest reads when listing the market. Its first
  // install can make the npm identity necessary without another list refresh.
  async #resolveInstalledPlugin(selection: Action) {
    const listing = this.snapshot?.market.plugin;
    const pack = listing?.packages.find(
      (item) => item.id === selection.packageId,
    );
    if (
      !pack?.market ||
      pack.packageName ||
      pack.market.packageName ||
      marketVersionId(pack) !== selection.versionId ||
      listing?.summaries.has(pack.id)
    )
      return;
    const signal = this.#sessionSignal();
    try {
      const resolved = await this.#summaries([pack], signal, true);
      const current = this.snapshot;
      const plugin = current?.market.plugin;
      if (
        signal.aborted ||
        this.stale ||
        !current ||
        !plugin ||
        !resolved.size ||
        !plugin.packages.includes(pack) ||
        plugin.summaries.has(pack.id)
      )
        return;
      const page = current.marketPage;
      // A lost action response can leave cached pages from before the install.
      this.#marketPages.clear();
      this.snapshot = {
        ...current,
        market: {
          ...current.market,
          plugin: {
            ...plugin,
            summaries: new Map([...plugin.summaries, ...resolved]),
          },
        },
        marketPage: page?.packages.includes(pack)
          ? { ...page, summaries: new Map([...page.summaries, ...resolved]) }
          : page,
      };
      this.#emit();
    } catch (error) {
      // A missing manifest cannot undo the authoritative receipt or retry a write.
      if (!signal.aborted && isCatalogAccessError(error))
        this.rejectAccess(error);
    }
  }

  #skillPollUntil = 0;
  #slowSkillPolls = 0;
  #skillPollTimer?: ReturnType<typeof setTimeout>;

  get #waitingForSkill() {
    return this.snapshot?.installations.items.some(
      (row) =>
        row.resource.identity.kind === 'skill' &&
        ['applying', 'pending_restart'].includes(row.state) &&
        !row.activationRestart,
    );
  }

  #startSkillPoll() {
    this.#stopSkillPoll();
    this.#skillPollUntil = Date.now() + skillPollBudgetMs;
  }

  #scheduleSkillPoll() {
    if (!this.#skillPollUntil) return;
    const signal = this.#sessionSignal();
    const remaining = this.#skillPollUntil - Date.now();
    if (signal.aborted || !this.#waitingForSkill || remaining <= 0) {
      this.#stopSkillPoll();
      return;
    }
    if (this.#skillPollTimer) return;
    const fastRemaining = remaining - (skillPollBudgetMs - skillFastPollMs);
    const interval =
      fastRemaining > 0
        ? Math.min(1000, fastRemaining)
        : Math.min(15000, 5000 * (this.#slowSkillPolls + 1));
    const timer = setTimeout(
      async () => {
        if (Date.now() >= this.#skillPollUntil) {
          this.#stopSkillPoll();
          if (
            !this.error &&
            !this.syncReason &&
            this.snapshot?.installations.items.some(
              (row) =>
                row.resource.identity.kind === 'skill' &&
                row.state === 'applying' &&
                !row.activationRestart,
            )
          ) {
            this.error = new ResourceDiagnosticError('local_apply_timeout');
            this.#emit();
          }
          return;
        }
        if (interval >= 5000) this.#slowSkillPolls++;
        await this.#reconcileInstallations(signal);
        if (!signal.aborted && this.#skillPollTimer === timer) {
          this.#skillPollTimer = undefined;
          this.#scheduleSkillPoll();
        }
      },
      Math.min(interval, remaining),
    );
    this.#skillPollTimer = timer;
  }

  #schedulePluginPoll() {
    const signal = this.#sessionSignal();
    if (
      this.#progressTimer ||
      signal.aborted ||
      !this.#pollUntil ||
      !this.#trackingPlugin
    )
      return;
    this.#progressTimer = setTimeout(
      async () => {
        await this.#pollPlugins(signal);
        if (!signal.aborted) {
          this.#progressTimer = undefined;
          this.#schedulePluginPoll();
        }
      },
      this.#reconciliationRemaining === undefined ? 1000 : 10000,
    );
  }

  // Native uninstall finishes before the background inventory report. A
  // single read can start that report and still return the old installation.
  followPluginRemoval(previous: SkillInstallation, view?: AbortSignal) {
    const signal = this.#sessionSignal(view);
    const delays = [1000, 3000, 7000];
    const pending = () =>
      !signal.aborted &&
      !this.stale &&
      !this.error &&
      this.snapshot?.installations.items.some(
        (row) =>
          row.resource.identity.kind === 'plugin' &&
          row.resource.identity.packageId ===
            previous.resource.identity.packageId &&
          row.resource.identity.versionId ===
            previous.resource.identity.versionId &&
          row.clientId === previous.clientId &&
          row.selectionRevision === previous.selectionRevision &&
          row.generation === previous.generation &&
          !['removed', 'superseded', 'revoked', 'expired'].includes(row.state),
      );
    let timer: ReturnType<typeof setTimeout>;
    const stop = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
    };
    const schedule = () => {
      const delay = delays.shift();
      if (!delay || !pending()) return stop();
      timer = setTimeout(async () => {
        if (!pending()) return stop();
        await this.#reconcileInstallations(signal, true);
        schedule();
      }, delay);
    };
    signal.addEventListener('abort', stop, { once: true });
    schedule();
  }

  async #reconcileInstallations(parent: AbortSignal, afterRemoval = false) {
    if (
      this.mutating ||
      this.readOperation ||
      this.#installationPoll ||
      this.syncReason
    )
      return;
    const before = this.snapshot;
    this.#installationPoll = new AbortController();
    const signal = AbortSignal.any([parent, this.#installationPoll.signal]);
    try {
      const installations = await this.#readInstallations(signal);
      if (
        !signal.aborted &&
        before &&
        this.snapshot === before &&
        !this.loading &&
        !this.readOperation &&
        !this.mutating
      ) {
        const wasChecking = !!this.#pendingPlugin;
        this.#readPluginSelection(installations);
        if (
          wasChecking !== !!this.#pendingPlugin ||
          JSON.stringify(before.installations) !== JSON.stringify(installations)
        ) {
          this.snapshot = { ...before, installations };
          if (!this.#waitingForSkill) this.#stopSkillPoll();
          this.#emit();
        }
      }
    } catch (error) {
      if (
        !signal.aborted &&
        (afterRemoval || this.#pollUntil || this.#skillPollUntil)
      ) {
        if (
          isCatalogAccessError(error) ||
          error instanceof CatalogIdentityMismatch
        )
          this.rejectAccess(error);
        else if (isHostBusy(error) && !this.syncReason) {
          this.#busy();
          this.#emit();
        }
      }
    } finally {
      this.#installationPoll = undefined;
    }
  }

  async #pollPlugins(signal: AbortSignal) {
    if (signal.aborted || !this.#trackingPlugin) return;
    if (Date.now() >= this.#pollUntil) {
      // The guardian has the same deadline and publishes its result later.
      // Bypass even stuck/unreachable progress and read the authoritative snapshot
      // immediately, then at most six more times, ten seconds apart. Each GET
      // also has its own 15s timeout. Neither unchanged data nor network failure
      // can renew this budget, and no write is retried.
      this.#reconciliationRemaining ??= 7;
      this.#reconciliationRemaining--;
      if (this.pluginOperation) {
        this.pluginOperation = undefined;
        this.#emit();
      }
      await this.#reconcileInstallations(signal);
      if (!this.#reconciliationRemaining || !this.#trackingPlugin) {
        this.#pollUntil = 0;
        // Budget exhausted without an authoritative newer revision: release the
        // write fence so other plugin actions can proceed. A lost POST may still
        // commit later; the next successful installations read / higher revision
        // remains the only proof of completion, and we never retry the write.
        if (this.#trackingPlugin) {
          if (!this.error && !this.syncReason) {
            this.error = new ResourceDiagnosticError('platform_unreachable');
          }
          this.pluginOperation = undefined;
          // Keep the original request identity for a same-selection retry key,
          // but drop the write fence so other plugin actions can proceed.
          // Do not replace an earlier retained identity with a different
          // selection that later also exhausted its observation budget.
          if (this.#pendingPlugin) {
            const released = this.#releasedPluginRequest;
            if (!released || samePluginSelection(released, this.#pendingPlugin))
              this.#releasedPluginRequest = this.#pendingPlugin;
          }
          this.#pendingPlugins.clear();
          this.#emit();
        }
      }
      return;
    }
    try {
      const { operation } = await this.get('plugin-progress', signal);
      if (signal.aborted) return;
      if (
        JSON.stringify(this.pluginOperation ?? null) !==
        JSON.stringify(operation)
      ) {
        // Only real progress extends the observation window. An unchanged
        // stuck operation must not keep polling and refreshing indefinitely.
        if (operation) this.#observePlugin();
        this.pluginOperation = operation ?? undefined;
        this.#emit();
      }
      if (
        !operation &&
        !this.mutating &&
        (this.#pendingPlugin || this.#waitingForPlugin) &&
        !this.#installationPoll
      ) {
        await this.#reconcileInstallations(signal);
      }
    } catch (error) {
      if (!signal.aborted && this.#pollUntil) {
        if (
          isCatalogAccessError(error) ||
          error instanceof CatalogIdentityMismatch
        )
          this.rejectAccess(error);
        else if (isHostBusy(error) && !this.syncReason) {
          this.#busy();
          this.#emit();
        }
      }
    }
  }

  async submissionTargets(
    snapshotId: string,
    signal?: AbortSignal,
  ): Promise<{ items: Array<{ id: string; name: string }> }> {
    const merged = this.#sessionSignal(signal);
    return (await catalogRequest(
      this.fetch,
      'submission-targets',
      merged,
      { snapshotId },
      this.scope,
    )) as { items: Array<{ id: string; name: string }> };
  }

  async submitSnapshot(
    input: {
      snapshotId: string;
      version: string;
      license: string;
      author: string;
      reason: string;
      permissions: Record<string, unknown>;
      key: string;
      packageId?: string;
    },
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const merged = this.#sessionSignal(signal);
    const result = (await catalogRequest(
      this.fetch,
      'submissions',
      merged,
      input,
      this.scope,
    )) as Record<string, unknown>;
    this.#marketPages.clear();
    void this.refresh(undefined, this.#lastQuery, true).catch(() => {});
    return result;
  }

  async fetchDoctor(signal?: AbortSignal): Promise<Record<string, unknown>> {
    const merged = this.#sessionSignal(signal);
    return (await this.get('doctor', merged)) as Record<string, unknown>;
  }

  async runRepair(
    action:
      | 'reclaim_stale_lock'
      | 'clean_orphans'
      | 'refresh_trust_and_sync'
      | 'clear_stale_failures',
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const merged = this.#sessionSignal(signal);
    const result = (await catalogRequest(
      this.fetch,
      'repair',
      merged,
      { action },
      this.scope,
    )) as Record<string, unknown>;
    this.error = undefined;
    this.syncReason = undefined;
    this.#marketPages.clear();
    void this.refresh(undefined, this.#lastQuery, true).catch(() => {});
    return result;
  }

  private get(path: string, signal: AbortSignal = this.#lifetime.signal) {
    return catalogRequest(this.fetch, path, signal, undefined, this.scope);
  }

  #tenantId?: string;

  #inventoryRevision?: number;
  #inventoryEpoch?: string;
  #inventoryScan = 0;
  #nativeAcceptedAt = 0;
  #nativeFloor = 0;
  #nativeChangesPending = false;
  #nativeCheckedAt = -Infinity;
  #nativeCheckTimer?: ReturnType<typeof setTimeout>;
  #nativeRead = 0;

  async checkNativeChanges(
    selected?: SkillPackage,
    mine = false,
    view?: AbortSignal,
  ) {
    if (
      !this.snapshot ||
      this.#suspended ||
      this.#lifetime.signal.aborted ||
      view?.aborted
    )
      return;
    clearTimeout(this.#nativeCheckTimer);
    const delay = this.#nativeCheckedAt + 1500 - Date.now();
    if (delay > 0) {
      this.#nativeCheckTimer = setTimeout(
        () => void this.checkNativeChanges(selected, mine, view),
        delay,
      );
      return;
    }
    this.#nativeCheckedAt = Date.now();
    const signal = this.#session.signal;
    await this.#readNativeInventory(true);
    if (
      signal.aborted ||
      this.#lifetime.signal.aborted ||
      view?.aborted ||
      !this.#nativeChangesPending
    )
      return;
    this.#nativeChangesPending = false;
    this.#marketPages.clear();
    await this.refresh(selected, undefined, true, {
      installationsOnly: mine || !this.#lastQuery,
      nativeChecked: true,
      view,
    });
  }

  async #readNativeInventory(force = false) {
    // Native discovery outlives an individual cloud read, but never its session.
    const signal = this.#sessionSignal();
    const read = ++this.#nativeRead;
    const epoch = this.#inventoryEpoch;
    try {
      const value = await catalogRequest(
        this.fetch,
        'local-inventory',
        signal,
        undefined,
        this.scope,
        false,
        force,
      );
      if (!signal.aborted)
        this.#mergeNative(
          validateInstallations({ ...value, items: [] }),
          read,
          epoch,
        );
    } catch {
      // Local discovery failure is not an uninstall and cannot invalidate cloud identity.
    }
  }

  #mergeNative(value: InstallationSnapshot, read: number, epoch?: string) {
    const {
      localInventory,
      localResources,
      unknownPlugins,
      inventoryEpoch,
      inventoryRevision,
    } = value;
    if (!localInventory || !localResources) return;
    const scan = value.inventoryScan ?? value.inventoryRevision ?? 0;
    const sameEpoch = inventoryEpoch === this.#inventoryEpoch;
    // Both routes can return an older scan after an independent native read.
    if (
      read < this.#nativeFloor ||
      (sameEpoch
        ? scan < this.#inventoryScan ||
          (scan === this.#inventoryScan && read < this.#nativeAcceptedAt)
        : epoch !== this.#inventoryEpoch)
    )
      return this.#observedNative;
    const rows = new Map(localResources.map((row) => [row.id, row]));
    for (const row of this.nativeInventory?.localResources ?? []) {
      if (
        localInventory[row.kind === 'plugin' ? 'plugins' : 'skills'] ===
          'unknown' &&
        !rows.has(row.id)
      )
        rows.set(row.id, { ...row, lastKnown: true });
    }
    const native = {
      localInventory,
      localResources: [...rows.values()],
      unknownPlugins,
    };
    const changed = !sameCatalogValue(this.#observedNative, native);
    if (
      this.snapshot &&
      (changed || inventoryRevision !== this.#inventoryRevision || !sameEpoch)
    )
      this.#nativeChangesPending = true;
    this.#inventoryRevision = inventoryRevision;
    this.#inventoryEpoch = inventoryEpoch;
    this.#inventoryScan = scan;
    this.#nativeAcceptedAt = read;
    this.#busyNative = value.hostBusy === true;
    if (changed) {
      this.#observedNative = native;
      this.#emit();
    }
    return this.#observedNative;
  }

  async #readInstallations(signal: AbortSignal) {
    const read = ++this.#nativeRead;
    const epoch = this.#inventoryEpoch;
    const installations = validateInstallations(
      await this.get('installations', signal),
    );
    if (signal.aborted) throw new Error('unavailable');
    if (installations.identity) {
      if (
        installations.identity.ownerId !== this.scope.ownerId ||
        (this.#tenantId && installations.identity.tenantId !== this.#tenantId)
      )
        throw new CatalogIdentityMismatch();
      this.#tenantId ??= installations.identity.tenantId;
    } else if (!installations.cloudUnavailable) {
      throw new CatalogIdentityMismatch();
    }
    // A reconciliation-in-progress response is not a complete new snapshot.
    // Preserve the last complete result for display only; run() fences writes.
    const previous = this.snapshot?.installations;
    if (installations.cloudUnavailable && previous)
      installations.items = previous.items;
    Object.assign(installations, this.#mergeNative(installations, read, epoch));
    if (installations.hostBusy) throw new ResourceDiagnosticError('host_busy');
    return installations;
  }

  #queuedWork?: {
    work: (signal: AbortSignal) => Promise<void>;
    silent: boolean;
    view?: AbortSignal;
  };

  private readOperation?: AbortController;

  private async run(
    work: (signal: AbortSignal) => Promise<void>,
    background = false,
    silent = false,
    view?: AbortSignal,
  ) {
    if (this.#lifetime.signal.aborted || this.#suspended || view?.aborted)
      return;
    if (this.readOperation || this.loading || this.mutating) {
      this.#queuedWork = { work, silent, view };
      return;
    }
    if (!background) {
      this.#stopSync();
      this.loading = !silent;
    } else this.syncState = 'syncing';
    const lifetime = this.#lifetime.signal;
    const operation = new AbortController();
    // A newer read can deny access without replacing the displayed snapshot.
    // Cancel the older poll before it can merge either inventory or receipts.
    this.#installationPoll?.abort();
    this.readOperation = operation;
    const signal = AbortSignal.any([
      lifetime,
      this.#session.signal,
      operation.signal,
    ]);
    const wasWaitingForSkill = this.#waitingForSkill;
    this.#emit();
    try {
      await work(signal);
      if (!signal.aborted && !this.stale) {
        this.#busyNative = false;
        this.error = undefined;
        this.#stopSync();
      }
    } catch (error) {
      if (!signal.aborted) {
        if (isHostBusy(error)) {
          this.#busy(work);
        } else this.#recordFailure(error);
      }
    } finally {
      operation.abort();
      this.readOperation = undefined;
      this.#listRead = undefined;
      this.loading = false;
      this.scheduleSync();
      this.#schedulePluginPoll();
      // A fresh page after DSH restarts has no in-memory install request.
      // An in-flight snapshot still needs the same bounded follow-up.
      if (!wasWaitingForSkill && this.#waitingForSkill && !this.#skillPollUntil)
        this.#startSkillPoll();
      this.#scheduleSkillPoll();
      const next = this.#queuedWork;
      this.#queuedWork = undefined;
      if (!next || next.view?.aborted || this.error) this.#emit();
      if (next) void this.run(next.work, false, next.silent, next.view);
    }
  }

  #hasAccessDecisions = false;
  #directory(items: SkillPackage[]) {
    return items.map((pack) => {
      const item = { ...pack };
      delete item.desktopPlan;
      if (this.scope.portal) delete item.installAccess;
      else if (item.installAccess !== undefined)
        this.#hasAccessDecisions = true;
      return item;
    });
  }

  async #plan(packages: SkillPackage[], signal: AbortSignal) {
    const packageIds = packages.filter(needsDesktopPlan).map((pack) => pack.id);
    if (this.scope.portal || !packageIds.length) return packages;
    let items: unknown;
    try {
      const result = await catalogRequest(
        this.fetch,
        'desktop-plan',
        signal,
        { packageIds },
        this.scope,
      );
      items = result?.items;
    } catch (error) {
      if (signal.aborted || isCatalogAccessError(error)) throw error;
      // Old hosts lack this route. An outage is not permission to install the latest.
      if ([404, 405, 501].includes(catalogStatus(error) ?? 0)) return packages;
    }
    return applyDesktopPlan(packages, items);
  }

  async #packages(kind: Kind, signal: AbortSignal, cursor?: string) {
    const { items, nextCursor } = await this.get(
      'packages?' +
        new URLSearchParams({
          limit: '50',
          kind,
          ...(cursor ? { cursor } : {}),
        }),
      signal,
    );
    if (
      !Array.isArray(items) ||
      items.length > 200 ||
      items.some((pack) => !pack || pack.kind !== kind) ||
      (nextCursor !== undefined && typeof nextCursor !== 'string') ||
      (kind === 'skill' && nextCursor && nextCursor === cursor)
    )
      throw new Error('invalid');
    return {
      packages: await this.#plan(this.#directory(items), signal),
      cursor: nextCursor || undefined,
    };
  }

  async #packagesPage(
    query: MarketListQuery,
    signal: AbortSignal,
  ): Promise<MarketPage> {
    const value = await catalogRequest(
      this.fetch,
      marketPath(query),
      signal,
      undefined,
      this.scope,
      true,
    );
    const page = readMarketPage(query, value);
    const { total } = page;
    const totalPages = Math.max(1, Math.ceil(total / query.pageSize));
    if (query.page > totalPages) {
      const result = await this.#packagesPage(
        { ...query, page: totalPages },
        signal,
      );
      return { ...result, requestedPage: query.page };
    }
    return {
      ...page,
      packages: this.#directory(page.packages),
      summaries: new Map<string, SkillVersion>(),
      query,
      requestedPage: query.page,
    } satisfies MarketPage;
  }

  async #summaries(
    packages: SkillPackage[],
    signal: AbortSignal,
    resolveIdentity = false,
  ) {
    const pending = packages.flatMap((pack) => {
      const versionId = marketVersionId(pack);
      return versionId && (!pack.market || resolveIdentity)
        ? [{ pack, versionId }]
        : [];
    });
    const result = new Map<string, SkillVersion>();
    for (let index = 0; index < pending.length; index += 6) {
      await readTogether(
        pending.slice(index, index + 6).map(async ({ pack, versionId }) => {
          try {
            const version = await catalogRequest(
              this.fetch,
              'packages/' + pack.id + '/versions/' + versionId,
              signal,
              undefined,
              this.scope,
              true,
            );
            if (
              version?.kind !== pack.kind ||
              version.packageId !== pack.id ||
              version.id !== versionId
            )
              throw new Error('invalid');
            result.set(pack.id, version);
          } catch (error) {
            this.#withdrawDeniedPreview(signal, error);
            // The default can be withdrawn between the catalog and version reads.
            if (catalogStatus(error) !== 404) throw error;
          }
        }),
      );
    }
    return result;
  }

  #refreshes = new Map<string, Promise<void>>();
  // Only a list-only navigation can be superseded, never an authorization,
  // installation, mutation-recovery or explicit refresh read.
  #navigationKey?: string;
  #listRead?: AbortSignal;

  refreshMine(selected?: SkillPackage) {
    return this.refresh(selected, undefined, true, { installationsOnly: true });
  }

  refresh(
    selected?: SkillPackage,
    query?: MarketListQuery,
    force = true,
    options: RefreshOptions = {},
  ) {
    const key = JSON.stringify([
      selected?.id,
      query && marketQueryKey(query),
      force,
      options.installationsOnly,
      options.nativeChecked,
    ]);
    if (!force && query && !selected) this.#navigatePreview(query);
    if (!force && query && !selected && this.#navigationKey !== key) {
      // Invalidate even a queued navigation: A → B → A in one turn must not
      // share A's obsolete promise and accidentally leave B in the queue.
      if (this.#navigationKey) this.#refreshes.delete(this.#navigationKey);
      this.#navigationKey = key;
      if (this.#listRead && !this.#listRead.aborted)
        this.readOperation?.abort();
    }
    const existing = this.#refreshes.get(key);
    if (existing) return existing;
    const task = this.#performRefresh(selected, query, force, options).finally(
      () => {
        if (this.#refreshes.get(key) === task) this.#refreshes.delete(key);
      },
    );
    this.#refreshes.set(key, task);
    return task;
  }

  async #performRefresh(
    selected: SkillPackage | undefined,
    query: MarketListQuery | undefined,
    force: boolean,
    options: RefreshOptions,
  ) {
    if (this.#lifetime.signal.aborted || this.#suspended) return;
    this.#started = true;
    let silent = options.nativeChecked ?? false;
    // A list navigation does not change installed resources. Initial and
    // explicit refreshes still load both snapshots atomically.
    if (
      !force &&
      query &&
      !selected &&
      !this.loading &&
      !this.mutating &&
      !this.error &&
      !this.stale
    ) {
      const cached = this.#cachedPage(query, true);
      if (cached && this.snapshot) {
        this.#lastQuery = query;
        if (cached !== this.snapshot.marketPage) {
          this.snapshot = {
            ...this.snapshot,
            marketPage: cached,
            market: {
              plugin: kindListing(cached, 'plugin'),
              skill: kindListing(cached, 'skill'),
            },
          };
          this.#emit();
        }
        if (this.#cachedPage(query)) return;
        silent = true;
      }
    }
    // Reconciliation retries reuse the completed market half of this read;
    // an explicit refresh starts a new read and revalidates both halves.
    let completedPage: MarketPage | undefined;
    const navigationPreview =
      !force && query && this.#previewNavigation?.key === marketQueryKey(query)
        ? this.#previewNavigation
        : undefined;
    const work = async (signal: AbortSignal) => {
      // Independent host route: neither market nor cloud ledger can block native facts.
      if (!options.nativeChecked && (force || this.stale || !this.snapshot))
        void this.#readNativeInventory();
      const startMutationVersion = this.#mutationVersion;
      if (query) this.#lastQuery = query;
      const marketQuery =
        !options.installationsOnly &&
        (query ??
          (this.stale ? this.snapshot?.marketPage?.query : undefined) ??
          this.#lastQuery);
      if (marketQuery) {
        this.#nativeChangesPending = false;
        const recheckInstallations = force || this.stale || !this.snapshot;
        if (!recheckInstallations && !selected && query)
          this.#listRead = signal;
        const cached =
          !recheckInstallations && !selected && this.#cachedPage(marketQuery);
        // Validate current identity when recovering, even if the list request
        // would independently fail. Do not mask an account mismatch with a 503.
        const list = Promise.resolve(
          cached ||
            completedPage ||
            (!recheckInstallations && navigationPreview?.page) ||
            this.#packagesPage(marketQuery, signal),
        );
        const market = list.then(async (page) => {
          if (cached || completedPage || signal.aborted) return page;
          if (
            !this.snapshot &&
            startMutationVersion === this.#mutationVersion
          ) {
            this.#preview = page;
            this.#emit();
          }
          const packages = await this.#plan(page.packages, signal);
          completedPage = {
            ...page,
            packages,
            summaries: await this.#summaries(packages, signal),
          };
          return completedPage;
        });
        // Let the list response reach the UI before cold native inventory can
        // occupy the host. Still attempt inventory if the list was denied/down.
        const inventory = () =>
          this.#readInstallations(signal).catch((error: unknown) => {
            this.#withdrawDeniedPreview(signal, error);
            throw error;
          });
        const pair = await readInstallationsWithMarket(
          !recheckInstallations ? this.snapshot!.installations : inventory(),
          market,
        );
        if (signal.aborted || this.#mutationVersion !== startMutationVersion)
          return;
        this.#clearPreview();
        if ('marketError' in pair) {
          this.#commitInstallationsDespiteMarket(
            pair.installations,
            marketQuery,
            pair.marketError,
          );
          return;
        }
        const { installations } = pair;
        let marketPage = pair.marketPage;
        const ambiguous = marketPage.packages.filter(
          (pack) =>
            pack.market &&
            pack.defaultVersionId &&
            !marketPage.summaries.has(pack.id) &&
            needsNativeIdentity(pack, installations),
        );
        if (ambiguous.length) {
          try {
            const resolved = await this.#summaries(ambiguous, signal, true);
            marketPage = {
              ...marketPage,
              summaries: new Map([...marketPage.summaries, ...resolved]),
            };
          } catch (error) {
            if (isHardCatalogFailure(error)) throw error;
            // Unresolved candidate remains unconfirmed, never installable by guess.
          }
          if (signal.aborted || this.#mutationVersion !== startMutationVersion)
            return;
        }
        const current =
          selected &&
          marketPage.packages.find(
            (pack) => pack.id === selected.id && canReadPackage(pack),
          );
        // Inventory + market already succeeded; a selected-version 503 must not
        // discard them. Soft-fail versions only; 401/403/identity still throw.
        let details: VersionPage | undefined;
        let versionError: unknown;
        if (current) {
          try {
            details = await this.#readVersions(current, signal);
          } catch (error) {
            if (isHardCatalogFailure(error)) throw error;
            versionError = error;
          }
        }
        if (signal.aborted || this.#mutationVersion !== startMutationVersion)
          return;
        if (
          current &&
          details &&
          !sameCatalogValue(this.versions.get(current.id), details)
        )
          this.versions.set(current.id, details);
        const shouldClearVersions = force || this.stale;
        if (force || this.stale) this.#marketPages.clear();
        if (!cached) this.#rememberPage(marketPage);
        this.stale = false;
        const next = {
          market: {
            plugin: kindListing(marketPage, 'plugin'),
            skill: kindListing(marketPage, 'skill'),
          },
          marketPage,
          installations,
        };
        if (!sameCatalogValue(this.snapshot, next)) {
          if (shouldClearVersions) this.#clearVersions();
          if (current && details) this.#rememberVersion(current.id, details);
          this.snapshot = next;
        }
        this.#readPluginSelection(installations);
        if (this.#waitingForPlugin) this.#observePlugin();
        if (current)
          this.versionFailure =
            versionError === undefined
              ? undefined
              : { packageId: current.id, error: versionError };
        return;
      }
      if (options.installationsOnly) {
        const installations = await this.#readInstallations(signal);
        if (signal.aborted || this.#mutationVersion !== startMutationVersion)
          return;
        const next = {
          ...(this.snapshot ?? {
            market: {
              plugin: { packages: [], summaries: new Map() },
              skill: { packages: [], summaries: new Map() },
            },
          }),
          installations,
        };
        this.stale = false;
        if (!sameCatalogValue(this.snapshot, next)) this.snapshot = next;
        this.#readPluginSelection(installations);
        if (this.#waitingForPlugin) this.#observePlugin();
        return;
      }
      const marketReads = await Promise.allSettled([
        allPluginPackages((cursor) => this.#packages('plugin', signal, cursor)),
        this.#packages('skill', signal),
        this.#readInstallations(signal),
      ]);
      const [pluginResult, skillResult, installationsResult] = marketReads;
      if (installationsResult.status === 'rejected') {
        throw preferredCatalogFailure(
          marketReads.flatMap((result) =>
            result.status === 'rejected' ? [result.reason] : [],
          ),
        );
      }
      const marketFailures = [pluginResult, skillResult].flatMap((result) =>
        result.status === 'rejected' ? [result.reason as unknown] : [],
      );
      if (marketFailures.length) {
        if (marketFailures.some(isHardCatalogFailure))
          throw preferredCatalogFailure(marketFailures);
        if (signal.aborted) return;
        this.#commitInstallationsDespiteMarket(
          installationsResult.value,
          undefined,
          preferredCatalogFailure(marketFailures),
        );
        return;
      }
      const plugin = (
        pluginResult as PromiseFulfilledResult<{
          packages: SkillPackage[];
          cursor?: string;
        }>
      ).value;
      const skill = (
        skillResult as PromiseFulfilledResult<{
          packages: SkillPackage[];
          cursor?: string;
        }>
      ).value;
      const installations = installationsResult.value;
      const packages = [...plugin.packages, ...skill.packages];
      if (new Set(packages.map((pack) => pack.id)).size !== packages.length)
        throw new Error('invalid');
      const current =
        selected &&
        packages.find(
          (pack) => pack.id === selected.id && canReadPackage(pack),
        );
      let summaries: Map<string, SkillVersion>;
      let details: VersionPage | undefined;
      try {
        [summaries, details] = await readTogether([
          this.#summaries(packages, signal),
          current && this.#readVersions(current, signal),
        ] as const);
      } catch (error) {
        // Packages + identity-checked installations already succeeded. Transient
        // summary/version failures must not discard inventory; hard auth still fails.
        if (isHardCatalogFailure(error)) throw error;
        if (signal.aborted) return;
        this.#commitInstallationsDespiteMarket(installations, undefined, error);
        return;
      }
      if (signal.aborted || this.#mutationVersion !== startMutationVersion)
        return;
      this.stale = false;
      const next = {
        market: {
          plugin: { ...plugin, summaries },
          skill: { ...skill, summaries },
        },
        marketPage: this.snapshot?.marketPage,
        installations,
      };
      if (!sameCatalogValue(this.snapshot, next)) {
        this.versions.clear();
        this.snapshot = next;
      }
      if (
        current &&
        details &&
        !sameCatalogValue(this.versions.get(current.id), details)
      )
        this.versions.set(current.id, details);
      this.#readPluginSelection(installations);
      if (this.#waitingForPlugin) this.#observePlugin();
    };
    await this.run(work, false, silent, options.view);
  }

  /** Keep identity-checked local inventory when only the market side is down. */
  #commitInstallationsDespiteMarket(
    installations: InstallationSnapshot,
    marketQuery?: MarketListQuery,
    marketError?: unknown,
  ) {
    const nextInstallations: InstallationSnapshot = {
      ...installations,
      cloudUnavailable: true,
    };
    const before = this.snapshot;
    if (before) {
      // Keep the previous market page identity so query-scoped stale display and
      // alerts still work; pageFor() will not reuse it for a different query.
      this.#readPluginSelection(nextInstallations);
      this.snapshot = { ...before, installations: nextInstallations };
    } else {
      const empty = (): Listing => ({ packages: [], summaries: new Map() });
      this.snapshot = {
        market: { plugin: empty(), skill: empty() },
        marketPage: marketQuery && {
          packages: [],
          summaries: new Map(),
          total: 0,
          query: marketQuery,
          requestedPage: marketQuery.page,
        },
        installations: nextInstallations,
      };
      this.#readPluginSelection(nextInstallations);
    }
    if (this.#waitingForPlugin) this.#observePlugin();
    // Soft-fail the market read: retain presentation, fence writes, show alert.
    if (marketError !== undefined) this.#recordFailure(marketError);
  }

  async more(kind: Kind) {
    const before = this.snapshot;
    const listing = before?.market[kind];
    if (!before || !listing?.cursor) return;
    await this.run(async (signal) => {
      const next = await this.#packages(kind, signal, listing.cursor);
      const packages = [...listing.packages, ...next.packages];
      if (new Set(packages.map((pack) => pack.id)).size !== packages.length)
        throw new Error('invalid');
      const summaries = await this.#summaries(next.packages, signal);
      if (signal.aborted || !this.snapshot) return;
      this.snapshot = {
        ...this.snapshot,
        market: {
          ...this.snapshot.market,
          [kind]: {
            packages,
            cursor: next.cursor,
            summaries: new Map([...listing.summaries, ...summaries]),
          },
        },
      };
    });
  }

  async #readVersions(
    pack: SkillPackage,
    signal: AbortSignal,
    cursor?: string,
  ) {
    const path =
      'packages/' + encodeURIComponent(pack.id) + '/versions?limit=200';
    const page = await this.get(
      cursor ? path + '&cursor=' + encodeURIComponent(cursor) : path,
      signal,
    );
    if (
      !Array.isArray(page.items) ||
      page.items.some(
        (version: SkillVersion) =>
          version.kind !== pack.kind || version.packageId !== pack.id,
      )
    )
      throw new Error('invalid');
    return page as VersionPage;
  }

  #currentPackage(id: string) {
    const market = this.snapshot?.market;
    return (
      market?.plugin.packages.find((pack) => pack.id === id) ??
      market?.skill.packages.find((pack) => pack.id === id)
    );
  }

  canReadInstalled(id: string) {
    const pack = this.#currentPackage(id);
    // A Mine-only legacy session has no market snapshot. Preserve its scoped
    // installed-version lookup until a directory with access decisions is known.
    return pack ? canReadPackage(pack) : !this.#hasAccessDecisions;
  }

  async versionsFor(pack: SkillPackage, signal: AbortSignal, cursor?: string) {
    if (this.#lifetime.signal.aborted || !this.snapshot)
      throw new Error('unavailable');
    if (
      !canReadPackage(pack) ||
      !canReadPackage(this.#currentPackage(pack.id) ?? pack)
    )
      throw new Error('unavailable');
    const existing = this.versions.get(pack.id);
    const cachedAt = this.#versionCachedAt.get(pack.id);
    const fresh =
      cachedAt === undefined || Date.now() - cachedAt < versionCacheMaxAge;
    const failed = this.versionFailure?.packageId === pack.id;
    if (
      !cursor &&
      existing &&
      ((fresh && !failed) || this.stale || this.#suspended)
    )
      return existing;
    if (this.stale || this.#suspended) throw new Error('unavailable');
    const current = this.snapshot?.market;
    const active = this.#sessionSignal(signal);
    const result = await this.#readVersions(pack, active, cursor).finally(
      () => {
        active.throwIfAborted();
      },
    );
    if (cursor) {
      if (current !== this.snapshot?.market)
        throw new DOMException(
          'Catalog changed during pagination',
          'AbortError',
        );
    } else if (current === this.snapshot?.market) {
      this.#rememberVersion(pack.id, result);
      if (this.versionFailure?.packageId === pack.id)
        this.versionFailure = undefined;
    }
    return result;
  }

  async star(pack: SkillPackage, selected?: SkillPackage) {
    const market = pack.market;
    if (
      !market ||
      !canReadPackage(pack) ||
      !canReadPackage(this.#currentPackage(pack.id) ?? pack)
    )
      return;
    const changed = await this.mutate(async (signal) => {
      const result = validateStar(
        await catalogRequest(
          this.fetch,
          'packages/' + encodeURIComponent(pack.id) + '/star',
          signal,
          { starred: !market.starred },
          this.scope,
        ),
      );
      if (signal.aborted || !this.snapshot) return;
      const patch = (item: SkillPackage) =>
        item.id === pack.id && item.market
          ? { ...item, market: { ...item.market, ...result } }
          : item;
      this.#patchPackages(this.snapshot, 'plugin', patch);
      return true;
    });
    if (changed && this.#lastQuery) await this.refresh(selected);
  }

  #patchPackages(
    snapshot: Snapshot,
    kind: Kind,
    patch: (pack: SkillPackage) => SkillPackage,
  ) {
    const update = <T extends Listing>(listing: T) => ({
      ...listing,
      packages: listing.packages.map(patch),
    });
    this.#marketPages.clear();
    this.#refreshes.clear();
    this.snapshot = {
      ...snapshot,
      market: { ...snapshot.market, [kind]: update(snapshot.market[kind]) },
      marketPage: snapshot.marketPage && update(snapshot.marketPage),
    };
  }

  async requestInstall(pack: SkillPackage, reason: string, key: string) {
    const { id: packageId, desktopPlan, kind } = pack;
    reason = reason.trim();
    if (
      this.scope.portal ||
      this.stale ||
      !sameCatalogValue(pack, this.#currentPackage(packageId)) ||
      desktopPlan === 'unavailable' ||
      kind === 'tool' ||
      !canRequest(pack) ||
      !reason
    )
      throw new Error('unavailable');
    const versionId = desktopPlan?.approvalVersionId;
    return this.mutate(async (signal) => {
      const result = await catalogRequest(
        this.fetch,
        'install-requests',
        signal,
        { packageId, reason, key, versionId },
        this.scope,
      );
      signal.throwIfAborted();
      const snapshot = this.snapshot;
      if (
        !snapshot ||
        result?.packageId !== packageId ||
        (versionId && result.versionId !== versionId) ||
        result.kind !== kind ||
        result.accountId !== this.scope.ownerId ||
        !['pending', 'approved', 'rejected', 'revoked', 'expired'].includes(
          result.status,
        )
      )
        throw new Error('invalid');
      const access = approvalAccess(result.status, result.decisionReason);
      // Only a fresh directory read can grant access, even on an immediate approval.
      const patch = (item: SkillPackage) =>
        item.id === packageId ? { ...item, installAccess: access } : item;
      this.#patchPackages(snapshot, kind, patch);
      return result.status as
        'pending' | 'approved' | 'rejected' | 'revoked' | 'expired';
    });
  }

  async act<T extends Action>(body: T, kind: Kind) {
    const pack = this.#currentPackage(body.packageId);
    if (
      pack &&
      body.action === 'install' &&
      (!canInstallVersion(pack, body.versionId) ||
        (pack.desktopPlan &&
          (pack.desktopPlan === 'unavailable' ||
            pack.desktopPlan.installationRevision !== body.revision)))
    )
      throw new Error('unavailable');
    if (kind === 'plugin' && this.#pendingPlugins.has(body.packageId))
      throw new Error('unavailable');
    let refreshAfterConflict = false;
    try {
      return await this.mutate(async (signal) => {
        const request =
          kind === 'plugin'
            ? (() => {
                const released = this.#releasedPluginRequest;
                const sameSelection =
                  !!released?.key && samePluginSelection(released, body);
                const next = sameSelection
                  ? { ...body, key: released.key }
                  : body;
                // Consuming the same selection clears the retained identity.
                // A different plugin action must not drop it: a later retry of
                // the uncertain install still needs the original idempotency key.
                if (sameSelection) this.#releasedPluginRequest = undefined;
                this.#pendingPlugins.set(body.packageId, next);
                this.#observePlugin();
                this.#schedulePluginPoll();
                this.#emit();
                return next;
              })()
            : body;
        try {
          const result = await catalogRequest(
            this.fetch,
            'actions',
            signal,
            request,
            this.scope,
          );
          if (!signal.aborted) {
            this.#marketPages.clear();
            if (result.installation) {
              validateInstallations({ items: [result.installation] });
              if (
                result.installation.resource.identity.packageId !==
                  body.packageId ||
                result.installation.resource.identity.versionId !==
                  body.versionId ||
                result.installation.resource.identity.kind !== kind
              )
                throw new Error('invalid');
              this.updateInstallation(result.installation);
              this.#readPluginSelection({ items: [result.installation] });
              // Card labels prefer native inventory over the action receipt.
              void this.#readNativeInventory(true);
              if (
                kind === 'skill' &&
                (result.installation.state === 'pending_restart' ||
                  (result.installation.state === 'applying' &&
                    ['install', 'enable'].includes(body.action ?? ''))) &&
                !result.installation.activationRestart
              )
                this.#startSkillPoll();
            }
            if (kind === 'plugin' && result.confirmationRequired) {
              this.#pendingPlugins.delete(body.packageId);
              if (
                this.#releasedPluginRequest &&
                samePluginSelection(this.#releasedPluginRequest, request)
              )
                this.#releasedPluginRequest = undefined;
            }
          }
          return result;
        } catch (error) {
          const status = catalogStatus(error);
          const hostBusy =
            error instanceof ResourceDiagnosticError &&
            error.reason === 'host_busy';
          if (kind === 'plugin' && !signal.aborted) {
            if (
              !hostBusy &&
              (status === undefined || status === 408 || status >= 500)
            ) {
              // A lost response can still commit the selection. Keep polling by exact version.
              this.#observePlugin(this.pluginOperation ? 300000 : 30000);
              return { awaitingResult: true };
            }
            this.#pendingPlugins.delete(body.packageId);
            if (
              this.#releasedPluginRequest &&
              samePluginSelection(this.#releasedPluginRequest, request)
            )
              this.#releasedPluginRequest = undefined;
          }
          if (
            !signal.aborted &&
            !hostBusy &&
            ((error instanceof ResourceDiagnosticError &&
              error.reason === 'state_conflict') ||
              status === 409 ||
              status === 412)
          ) {
            this.#marketPages.clear();
            refreshAfterConflict = true;
          }
          throw error;
        }
      });
    } finally {
      if (
        refreshAfterConflict &&
        !this.#lifetime.signal.aborted &&
        !this.#suspended
      ) {
        void this.refresh(undefined, this.#lastQuery, true).catch(() => {});
      }
    }
  }

  private async mutate<T>(work: (signal: AbortSignal) => Promise<T>) {
    const signal = this.#sessionSignal();
    if (this.#suspended || this.mutating || signal.aborted)
      throw new Error('unavailable');
    if (this.syncReason === 'host_busy' || (this.stale && this.#busyNative))
      throw new ResourceDiagnosticError('host_busy');
    this.#mutationVersion++;
    this.#installationPoll?.abort();
    this.readOperation?.abort();
    this.mutating = true;
    this.error = undefined;
    this.#emit();
    try {
      return await work(signal);
    } catch (error) {
      if (!signal.aborted) {
        if (isCatalogAccessError(error)) this.rejectAccess(error);
        else if (isHostBusy(error)) this.#busy();
      }
      throw error;
    } finally {
      this.mutating = false;
      this.scheduleSync();
      this.#scheduleSkillPoll();
      if (!this.#pendingPlugin && !this.#waitingForPlugin)
        this.pluginOperation = undefined;
      this.#schedulePluginPoll();
      const next = this.#queuedWork;
      this.#queuedWork = undefined;
      this.#emit();
      if (next) void this.run(next.work, false, next.silent, next.view);
    }
  }

  updateInstallation(row: SkillInstallation) {
    if (!this.snapshot || this.#lifetime.signal.aborted) return;
    const { installations } = this.snapshot;
    this.snapshot = {
      ...this.snapshot,
      installations: {
        ...installations,
        items: [
          ...installations.items.filter(
            (item) =>
              item.resource.identity.packageId !==
              row.resource.identity.packageId,
          ),
          row,
        ],
      },
    };
    this.#emit();
  }
}
