import { hasCloudAgents, isApiError, type Member } from '@auriga/shared';
import { orgApi } from '../../api';
import { adminApi, type Instance, type Node } from '../api';
import { auditApi, type AuditEvent } from '../auditApi';
import { devicesApi, type AdminDevice } from '../devicesApi';
import { orgAdminApi, type Invitation } from '../orgApi';
import { readAllPages } from '../pagination';
import { relayApi, type RelayPool, type RelayProvider } from '../relayApi';
import { resourceCatalogApi } from '../resourceCatalogApi';
import { aiUsageApi, type TenantUsage } from '../aiUsageApi';
import { summarizeUsage } from '../../views/models/modelUsageState';

export type LoadState = 'idle' | 'loading' | 'ready' | 'empty' | 'error';
export type LoadError = 'forbidden' | 'unauthenticated' | 'failed';

export type MetricSnapshot<T = unknown> = {
  state: LoadState;
  error?: LoadError;
  data?: T;
};

export type StatusBucket = {
  key: string;
  count: number;
  tone?: 'ok' | 'warn' | 'bad' | 'muted';
};

export type CountMetric = {
  total: number;
  buckets: StatusBucket[];
};

export type ModelsMetric = {
  providers: number;
  providersEnabled: number;
  pools: number;
  poolsEnabled: number;
  models: number;
  keys: number;
};

export type RuntimeRow = {
  key: string;
  path: string;
  total?: number;
  buckets?: StatusBucket[];
  unavailable?: boolean;
  error?: LoadError;
  loading?: boolean;
};

export type TodoItem = {
  key: string;
  count: number;
  path: string;
  tone: 'neutral' | 'warn' | 'bad';
};

export type ResourceRow = {
  key: string;
  path: string;
  total?: number;
  published?: number;
  pending?: number;
  unavailable?: boolean;
};

export type UsageSnapshot = {
  requests: number;
  inputTokens: number | null;
  outputTokens: number | null;
  failed: number;
  days: { day: string; requests: number }[];
  windowComplete: boolean;
  since: string;
};

export type OverviewData = {
  updatedAt?: string;
  members: MetricSnapshot<CountMetric>;
  nodes: MetricSnapshot<CountMetric>;
  instances: MetricSnapshot<CountMetric>;
  models: MetricSnapshot<ModelsMetric>;
  devices: MetricSnapshot<CountMetric>;
  todos: MetricSnapshot<TodoItem[]>;
  usage: MetricSnapshot<UsageSnapshot>;
  resources: MetricSnapshot<ResourceRow[]>;
  audit: MetricSnapshot<AuditEvent[]>;
  partialFailures: number;
};

const USAGE_MAX_PAGES = 8;
const USAGE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

function mapError(error: unknown): LoadError {
  if (isApiError(error) && error.status === 403) return 'forbidden';
  if (isApiError(error) && error.status === 401) return 'unauthenticated';
  return 'failed';
}

function failed<T>(error: unknown): MetricSnapshot<T> {
  return { state: 'error', error: mapError(error) };
}

function ready<T>(data: T): MetricSnapshot<T> {
  return { state: 'ready', data };
}

function countBy<T>(
  items: T[],
  keyOf: (item: T) => string,
  tones: Record<string, StatusBucket['tone']> = {},
): StatusBucket[] {
  const map = new Map<string, number>();
  for (const item of items) {
    const key = keyOf(item);
    map.set(key, (map.get(key) ?? 0) + 1);
  }
  return [...map.entries()]
    .map(([key, count]) => ({ key, count, tone: tones[key] }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
}

function uniqueModels(pools: RelayPool[]) {
  const models = new Set<string>();
  for (const pool of pools)
    for (const route of pool.routes) {
      const model = route.model?.trim();
      if (model) models.add(`${route.providerId}:${model}`);
    }
  return models.size;
}

async function loadMembers(
  signal: AbortSignal,
): Promise<MetricSnapshot<CountMetric>> {
  try {
    const items = await readAllPages<Member>(
      (cursor) => orgApi.listMembers({ cursor, limit: 100 }),
      signal,
    );
    return ready({
      total: items.length,
      buckets: countBy(items, (m) => m.status, {
        active: 'ok',
        disabled: 'muted',
        offboarded: 'muted',
      }),
    });
  } catch (error) {
    return failed(error);
  }
}

async function loadNodes(
  signal: AbortSignal,
): Promise<MetricSnapshot<CountMetric>> {
  try {
    signal.throwIfAborted();
    const { items } = await adminApi.nodes();
    signal.throwIfAborted();
    return ready({
      total: items.length,
      buckets: countBy(items as Node[], (n) => n.status, {
        online: 'ok',
        offline: 'bad',
        draining: 'warn',
        revoked: 'muted',
      }),
    });
  } catch (error) {
    return failed(error);
  }
}

async function loadInstances(
  signal: AbortSignal,
): Promise<MetricSnapshot<CountMetric>> {
  try {
    const items = await readAllPages<Instance>(adminApi.instances, signal);
    return ready({
      total: items.length,
      buckets: countBy(items, (i) => i.phase, {
        running: 'ok',
        failed: 'bad',
        pending_restart: 'warn',
        starting: 'warn',
        stopping: 'muted',
        stopped: 'muted',
        scheduling: 'muted',
        preparing: 'muted',
        migrating: 'muted',
        deleting: 'muted',
        absent: 'muted',
      }),
    });
  } catch (error) {
    return failed(error);
  }
}

async function loadModels(
  signal: AbortSignal,
): Promise<MetricSnapshot<ModelsMetric>> {
  try {
    const [providers, pools, keys] = await Promise.all([
      relayApi.providers(signal),
      relayApi.pools(signal),
      relayApi.keys(signal),
    ]);
    const providerItems = providers.items as RelayProvider[];
    const poolItems = pools.items as RelayPool[];
    return ready({
      providers: providerItems.length,
      providersEnabled: providerItems.filter((p) => p.configuration.enabled)
        .length,
      pools: poolItems.length,
      poolsEnabled: poolItems.filter((p) => p.enabled).length,
      models: uniqueModels(poolItems),
      keys: keys.items.length,
    });
  } catch (error) {
    return failed(error);
  }
}

async function loadDevices(
  signal: AbortSignal,
): Promise<MetricSnapshot<CountMetric>> {
  try {
    signal.throwIfAborted();
    const { items } = await devicesApi.list();
    signal.throwIfAborted();
    const active = (items as AdminDevice[]).filter(
      (d) => d.status !== 'revoked',
    );
    return ready({
      total: active.length,
      buckets: countBy(active, (d) => d.online, {
        online: 'ok',
        offline: 'bad',
        unknown: 'muted',
      }),
    });
  } catch (error) {
    return failed(error);
  }
}

async function countPendingReviews(
  kind: 'plugin' | 'skill',
  signal: AbortSignal,
) {
  const items = await readAllPages(
    (cursor) => resourceCatalogApi.reviews(cursor, kind),
    signal,
  );
  return items.filter((item) => item.status === 'pending').length;
}

async function countPackages(kind: 'plugin' | 'skill', signal: AbortSignal) {
  return (
    await readAllPages(
      (cursor) => resourceCatalogApi.packages(cursor, kind),
      signal,
    )
  ).length;
}

async function countPublished(kind: 'plugin' | 'skill', signal: AbortSignal) {
  return (
    await readAllPages(
      (cursor) => resourceCatalogApi.published(cursor, kind),
      signal,
    )
  ).length;
}

async function loadResources(
  signal: AbortSignal,
): Promise<MetricSnapshot<ResourceRow[]>> {
  try {
    const [
      pluginTotal,
      skillTotal,
      pluginPublished,
      skillPublished,
      pluginPending,
      skillPending,
    ] = await Promise.all([
      countPackages('plugin', signal),
      countPackages('skill', signal),
      countPublished('plugin', signal),
      countPublished('skill', signal),
      countPendingReviews('plugin', signal),
      countPendingReviews('skill', signal),
    ]);
    return ready([
      {
        key: 'plugins',
        path: '/resources/plugins',
        total: pluginTotal,
        published: pluginPublished,
        pending: pluginPending,
      },
      {
        key: 'skills',
        path: '/resources/skills',
        total: skillTotal,
        published: skillPublished,
        pending: skillPending,
      },
      {
        key: 'tools',
        path: '/resources/tools',
        unavailable: true,
      },
    ]);
  } catch (error) {
    return failed(error);
  }
}

async function loadInvitations(signal: AbortSignal) {
  return readAllPages<Invitation>(
    (cursor) => orgAdminApi.invitations('active', cursor),
    signal,
  );
}

function buildTodos(
  resources: MetricSnapshot<ResourceRow[]>,
  invitations: MetricSnapshot<Invitation[]>,
  nodes: MetricSnapshot<CountMetric>,
  instances: MetricSnapshot<CountMetric>,
): MetricSnapshot<TodoItem[]> {
  const items: TodoItem[] = [];
  let primaryReady = false;
  let lastError: LoadError | undefined;

  // Primary sources decide whether "no open actions" is trustworthy.
  if (resources.state === 'ready' && resources.data) {
    primaryReady = true;
    for (const row of resources.data) {
      const pending = row.pending ?? 0;
      if (pending <= 0) continue;
      if (row.key === 'plugins')
        items.push({
          key: 'pendingPluginReviews',
          count: pending,
          path: '/resources/plugins/review',
          tone: 'warn',
        });
      else if (row.key === 'skills')
        items.push({
          key: 'pendingSkillReviews',
          count: pending,
          path: '/resources/skills/review',
          tone: 'warn',
        });
    }
  } else if (resources.state === 'error') lastError = resources.error;

  if (invitations.state === 'ready' && invitations.data) {
    primaryReady = true;
    if (invitations.data.length > 0)
      items.push({
        key: 'activeInvitations',
        count: invitations.data.length,
        path: '/invitations',
        tone: 'neutral',
      });
  } else if (invitations.state === 'error') lastError = invitations.error;

  if (nodes.state === 'ready' && nodes.data) {
    const offline =
      nodes.data.buckets.find((b) => b.key === 'offline')?.count ?? 0;
    if (offline > 0)
      items.push({
        key: 'offlineNodes',
        count: offline,
        path: '/nodes',
        tone: 'bad',
      });
  }

  if (instances.state === 'ready' && instances.data) {
    const failedPhases =
      instances.data.buckets.find((b) => b.key === 'failed')?.count ?? 0;
    if (failedPhases > 0)
      items.push({
        key: 'failedInstances',
        count: failedPhases,
        path: '/instances',
        tone: 'bad',
      });
  }

  if (!primaryReady) return { state: 'error', error: lastError ?? 'failed' };
  return ready(items);
}

async function loadUsage(
  signal: AbortSignal,
): Promise<MetricSnapshot<UsageSnapshot>> {
  try {
    const sinceMs = Date.now() - USAGE_WINDOW_MS;
    const since = new Date(sinceMs).toISOString();
    const rows: TenantUsage[] = [];
    let cursor: string | undefined;
    let windowComplete = true;
    for (let page = 0; page < USAGE_MAX_PAGES; page++) {
      signal.throwIfAborted();
      const result = await aiUsageApi.page(cursor, signal);
      signal.throwIfAborted();
      if (!result.items.length) {
        cursor = undefined;
        break;
      }
      let reachedOlder = false;
      for (const row of result.items) {
        const created = Date.parse(row.createdAt);
        if (Number.isFinite(created) && created < sinceMs) {
          reachedOlder = true;
          break;
        }
        rows.push(row);
      }
      if (reachedOlder) {
        cursor = undefined;
        break;
      }
      cursor = result.nextCursor ?? undefined;
      if (!cursor) break;
      if (page === USAGE_MAX_PAGES - 1) windowComplete = false;
    }
    if (cursor) windowComplete = false;

    const summary = summarizeUsage(rows);
    const dayMap = new Map<string, number>();
    for (let i = 6; i >= 0; i--) {
      const day = new Date(Date.now() - i * 24 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 10);
      dayMap.set(day, 0);
    }
    for (const row of rows) {
      const day = row.createdAt.slice(0, 10);
      if (dayMap.has(day)) dayMap.set(day, (dayMap.get(day) ?? 0) + 1);
    }

    return ready({
      requests: summary.requests,
      inputTokens:
        summary.requests === 0 || summary.missingInputTokens < summary.requests
          ? summary.inputTokens
          : null,
      outputTokens:
        summary.requests === 0 || summary.missingOutputTokens < summary.requests
          ? summary.outputTokens
          : null,
      failed: summary.failed,
      days: [...dayMap.entries()].map(([day, requests]) => ({
        day,
        requests,
      })),
      windowComplete,
      since,
    });
  } catch (error) {
    return failed(error);
  }
}

async function loadAudit(
  signal: AbortSignal,
): Promise<MetricSnapshot<AuditEvent[]>> {
  try {
    signal.throwIfAborted();
    const member = await adminApi.membership();
    signal.throwIfAborted();
    if (!member.permissions.includes('audit.events.read'))
      return { state: 'error', error: 'forbidden' };
    const page = await auditApi.list({
      from: '',
      to: '',
      actor: '',
      action: '',
      result: '',
      q: '',
    });
    signal.throwIfAborted();
    return ready(page.items.slice(0, 8));
  } catch (error) {
    return failed(error);
  }
}

export function emptyOverview(): OverviewData {
  const loading = <T>(): MetricSnapshot<T> => ({ state: 'loading' });
  return {
    members: loading(),
    nodes: loading(),
    instances: loading(),
    models: loading(),
    devices: loading(),
    todos: loading(),
    usage: loading(),
    resources: loading(),
    audit: loading(),
    partialFailures: 0,
  };
}

export async function loadOverview(signal: AbortSignal): Promise<OverviewData> {
  const cloud = hasCloudAgents();
  const inactive: MetricSnapshot<CountMetric> = { state: 'idle' };
  const invitationPromise = (async (): Promise<
    MetricSnapshot<Invitation[]>
  > => {
    try {
      return ready(await loadInvitations(signal));
    } catch (error) {
      return failed(error);
    }
  })();

  const [
    members,
    nodes,
    instances,
    models,
    devices,
    usage,
    resources,
    audit,
    invitations,
  ] = await Promise.all([
    loadMembers(signal),
    cloud ? inactive : loadNodes(signal),
    cloud ? inactive : loadInstances(signal),
    loadModels(signal),
    loadDevices(signal),
    loadUsage(signal),
    loadResources(signal),
    loadAudit(signal),
    invitationPromise,
  ]);

  const todos = buildTodos(resources, invitations, nodes, instances);
  const snapshots = [
    members,
    nodes,
    instances,
    models,
    devices,
    todos,
    usage,
    resources,
    audit,
  ];
  return {
    updatedAt: new Date().toISOString(),
    members,
    nodes,
    instances,
    models,
    devices,
    todos,
    usage,
    resources,
    audit,
    partialFailures: snapshots.filter((s) => s.state === 'error').length,
  };
}

export function runtimeRows(data: OverviewData): RuntimeRow[] {
  return [
    {
      key: 'nodes',
      path: '/nodes',
      total: data.nodes.data?.total,
      buckets: data.nodes.data?.buckets,
      error: data.nodes.error,
      loading: data.nodes.state === 'loading',
    },
    {
      key: 'instances',
      path: '/instances',
      total: data.instances.data?.total,
      buckets: data.instances.data?.buckets,
      error: data.instances.error,
      loading: data.instances.state === 'loading',
    },
    {
      key: 'devices',
      path: '/runtime/devices',
      total: data.devices.data?.total,
      buckets: data.devices.data?.buckets,
      error: data.devices.error,
      loading: data.devices.state === 'loading',
    },
    {
      key: 'headquarters',
      path: '/runtime/headquarters',
    },
  ];
}
