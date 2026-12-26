import { isApiError, type Member } from '@auriga/shared';
import { orgApi } from '../../api';
import { adminApi } from '../api';
import { auditApi, type AuditEvent } from '../auditApi';
import { devicesApi, type AdminDevice } from '../devicesApi';
import { installApi, installPermission } from '../resourceInstallApi';
import { orgAdminApi } from '../orgApi';
import { readAllPages } from '../pagination';
import { relayApi, type RelayPool, type RelayProvider } from '../relayApi';
import { resourceCatalogApi } from '../resourceCatalogApi';
import { readUsageWindow, usageDays } from '../usageWindow';
import { aiUsageApi } from '../aiUsageApi';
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
};

export type RuntimeRow = {
  key: string;
  path: string;
  total?: number;
  buckets?: StatusBucket[];
  error?: LoadError;
  loading?: boolean;
};

export type TodoItem = {
  key: string;
  count?: number;
  path: string;
  error?: LoadError;
};

export type ResourceRow = {
  key: string;
  path: string;
  total: MetricSnapshot<number>;
  published: MetricSnapshot<number>;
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
  invitations: MetricSnapshot<number>;
  models: MetricSnapshot<ModelsMetric>;
  devices: MetricSnapshot<CountMetric>;
  todos: MetricSnapshot<TodoItem[]>;
  usage: MetricSnapshot<UsageSnapshot>;
  resources: MetricSnapshot<ResourceRow[]>;
  audit: MetricSnapshot<AuditEvent[]>;
  partialFailures: number;
};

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

async function loadModels(
  signal: AbortSignal,
): Promise<MetricSnapshot<ModelsMetric>> {
  try {
    const [providers, pools] = await Promise.all([
      relayApi.providers(signal),
      relayApi.pools(signal),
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
    });
  } catch (error) {
    return failed(error);
  }
}

async function loadDevices(signal: AbortSignal): Promise<CountMetric> {
  signal.throwIfAborted();
  // Match the unfiltered network table, including retained records.
  const { items } = await devicesApi.list('', '', true);
  signal.throwIfAborted();
  return {
    total: items.length,
    buckets: countBy(items, (d: AdminDevice) => d.endpointType ?? 'field'),
  };
}

async function snapshot<T>(read: () => Promise<T>): Promise<MetricSnapshot<T>> {
  try {
    return ready(await read());
  } catch (error) {
    return failed(error);
  }
}

type Permissions = MetricSnapshot<string[]>;

async function authorized<T>(
  permissions: Promise<Permissions>,
  key: string,
  read: () => Promise<T>,
): Promise<MetricSnapshot<T>> {
  const access = await permissions;
  if (!access.data) return { state: 'error', error: access.error };
  if (!access.data.includes(key)) return { state: 'idle' };
  return snapshot(read);
}

async function loadCatalog(
  kind: 'plugin' | 'skill',
  permissions: Promise<Permissions>,
  signal: AbortSignal,
) {
  const [packages, reviews, releases] = await Promise.all([
    authorized(permissions, 'resource.packages.read', async () => {
      const items = await readAllPages(
        (cursor) => resourceCatalogApi.packages(cursor, kind, 200),
        signal,
      );
      return items.length;
    }),
    authorized(permissions, 'resource.versions.review', async () => {
      const rows = await readAllPages(
        (cursor) => resourceCatalogApi.reviews(cursor, kind, 200),
        signal,
      );
      return rows.filter(
        (r) => r.version.kind === kind && r.version.state === 'pending_review',
      ).length;
    }),
    authorized(permissions, 'resource.versions.publish', async () => {
      const rows = await readAllPages(
        (cursor) => resourceCatalogApi.published(cursor, kind, 200),
        signal,
      );
      const versions = rows.filter((v) => v.kind === kind);
      return {
        approved: versions.filter((v) => v.state === 'approved').length,
        published: versions.filter((v) => v.state === 'published').length,
      };
    }),
  ]);
  const path = '/resources/' + kind + 's';
  const label = kind === 'plugin' ? 'Plugin' : 'Skill';
  const row: ResourceRow = {
    key: kind + 's',
    path,
    total: packages,
    published: {
      state: releases.state,
      error: releases.error,
      data: releases.data?.published,
    },
  };
  const todos: TodoItem[] = [];
  if (reviews.data || reviews.error)
    todos.push({
      key: 'pending' + label + 'Reviews',
      path: path + '/review?state=pending_review',
      count: reviews.data,
      error: reviews.error,
    });
  if (releases.data?.approved || releases.error)
    todos.push({
      key: 'approved' + label,
      path: path + '/published?state=approved',
      count: releases.data?.approved,
      error: releases.error,
    });
  return { row, todos, sources: [reviews, releases] };
}

async function loadUsage(signal: AbortSignal): Promise<UsageSnapshot> {
  const { rows, since, complete } = await readUsageWindow(
    (cursor) => aiUsageApi.page(cursor, signal, 200),
    signal,
    7,
    8,
  );
  const summary = summarizeUsage(rows);
  return {
    requests: summary.requests,
    inputTokens:
      !summary.missingInputTokens && Number.isSafeInteger(summary.inputTokens)
        ? summary.inputTokens
        : null,
    outputTokens:
      !summary.missingOutputTokens && Number.isSafeInteger(summary.outputTokens)
        ? summary.outputTokens
        : null,
    failed: summary.failed,
    days: complete ? usageDays(rows, since, 7) : [],
    windowComplete: complete,
    since: new Date(since).toISOString(),
  };
}

async function loadAudit(
  signal: AbortSignal,
  access: Promise<Permissions>,
): Promise<MetricSnapshot<AuditEvent[]>> {
  try {
    signal.throwIfAborted();
    const permissions = await access;
    signal.throwIfAborted();
    if (permissions.error) return { state: 'error', error: permissions.error };
    if (!permissions.data?.includes('audit.events.read'))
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
    invitations: loading(),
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
  const permissions = snapshot(async () => {
    const member = await adminApi.membership();
    signal.throwIfAborted();
    return member.permissions;
  });
  const [
    members,
    models,
    devices,
    usage,
    plugins,
    skills,
    audit,
    invitations,
    installs,
  ] = await Promise.all([
    loadMembers(signal),
    loadModels(signal),
    authorized(permissions, 'iam.network.manage', () => loadDevices(signal)),
    authorized(permissions, 'ai.usage.admin', () => loadUsage(signal)),
    loadCatalog('plugin', permissions, signal),
    loadCatalog('skill', permissions, signal),
    loadAudit(signal, permissions),
    authorized(
      permissions,
      'org.invitations.read',
      async () =>
        (
          await readAllPages(
            (cursor) => orgAdminApi.invitations('active', cursor),
            signal,
          )
        ).length,
    ),
    authorized(permissions, installPermission, async () => {
      const page = await installApi.list('pending', '');
      signal.throwIfAborted();
      if (!Number.isSafeInteger(page.total) || page.total < page.items.length)
        throw new Error('Invalid request total');
      return page.total;
    }),
  ]);

  const actions = [...plugins.todos, ...skills.todos];
  if (installs.data || installs.error)
    actions.push({
      key: 'pendingInstalls',
      path: '/resources/install-requests?status=pending',
      count: installs.data,
      error: installs.error,
    });
  const sources = [...plugins.sources, ...skills.sources, installs];
  const todos: MetricSnapshot<TodoItem[]> = sources.every(
    (s) => s.state === 'idle',
  )
    ? { state: 'error', error: 'forbidden' }
    : ready(actions);
  const rows = [plugins.row, skills.row];
  const resources: MetricSnapshot<ResourceRow[]> = rows.every(
    (row) => row.total.state === 'idle' && row.published.state === 'idle',
  )
    ? { state: 'error', error: 'forbidden' }
    : ready(rows);
  const snapshots = [
    members,
    models,
    devices,
    usage,
    audit,
    invitations,
    ...sources,
    ...rows.map((row) => row.total),
  ];
  return {
    updatedAt: new Date().toISOString(),
    members,
    invitations,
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
      key: 'devices',
      path: '/runtime/devices',
      total: data.devices.data?.total,
      buckets: data.devices.data?.buckets,
      error: data.devices.state === 'idle' ? 'forbidden' : data.devices.error,
      loading: data.devices.state === 'loading',
    },
  ];
}
