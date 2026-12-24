import { isApiError } from '@auriga/shared';
import type { components } from '../../../../shared/src/generated/resource';
import { apiClient, orgApi } from '../../api';
import { requestStepUp, withStepUp } from '../../admin/stepUp';
import {
  catalogKey,
  type CatalogAssignment,
} from '../../admin/resourceCatalogApi';

export type Scope = CatalogAssignment['scope'];
export type Mode = CatalogAssignment['installationMode'];
export const scopes: Scope[] = ['tenant', 'member', 'group'];
export const modes: Mode[] = ['required', 'default', 'optional'];
export type Draft = Pick<
  CatalogAssignment,
  'scope' | 'targetId' | 'installationMode'
> & {
  packageId: string;
  versionPolicy: 'latest_compatible' | 'fixed';
  versionId?: string;
};
export type Rule = Draft &
  Pick<CatalogAssignment, 'id' | 'active' | 'revision'>;

type PreviewDevice = components['schemas']['UnifiedDesktopDevice'];
type Device = Omit<PreviewDevice, 'status'> & {
  status: PreviewDevice['status'] | 'approval_required';
  approvalVersionId?: string;
  lastRun?: {
    runId: string;
    status:
      | 'applied'
      | 'failed'
      | 'skipped'
      | 'incompatible'
      | 'conflict'
      | 'blocked'
      | 'opted_out'
      | 'unknown';
    version?: string;
    reportedAt: string;
  };
};
export type Result = Omit<
  components['schemas']['UnifiedDesktopMember'],
  'devices'
> & {
  devices: Device[];
};
export type Impact = Result & { name: string };
const root = '/api/resource/v1/admin/catalog';
const path = root + '/desktop-assignments';
const client = withStepUp(apiClient, requestStepUp);

export function listRules(
  limit: number,
  cursor?: string,
  scope?: Scope | '',
  mode?: Mode | '',
) {
  const query = new URLSearchParams({ limit: String(limit) });
  if (cursor) query.set('cursor', cursor);
  if (scope) query.set('scope', scope);
  if (mode) query.set('installationMode', mode);
  return apiClient.get<{ items: Rule[]; nextCursor?: string; total: number }>(
    path + '?' + query,
    { cache: 'no-store' },
  );
}

function initialHeaders(key: string) {
  return { 'If-Match': '"0"', 'Idempotency-Key': key };
}
export function saveRule(rule: Draft, key: string, signal: AbortSignal) {
  return client.post<Rule>(path, rule, {
    headers: initialHeaders(key),
    signal,
  });
}
export function deactivate(
  id: string,
  etag: string,
  key: string,
  signal: AbortSignal,
) {
  return client.delete<Rule>(path + '/' + encodeURIComponent(id), {
    headers: { 'If-Match': etag, 'Idempotency-Key': key },
    signal,
  });
}
export function retryable(e: unknown) {
  return (
    !isApiError(e) ||
    e.status >= 500 ||
    e.problem.code === 'iam.step_up_required'
  );
}
export function asDraft({
  packageId,
  scope,
  targetId,
  installationMode,
  versionPolicy,
  versionId,
}: Rule): Draft {
  return {
    packageId,
    scope,
    targetId,
    installationMode,
    versionPolicy,
    ...(versionPolicy === 'fixed' ? { versionId } : {}),
  };
}

// A repeated cursor or missing response must not make partial coverage look complete.
export class IncompletePreview extends Error {}
export async function collectPages<T>(
  load: (cursor?: string) => Promise<{ items: T[]; nextCursor?: string }>,
  signal: AbortSignal,
) {
  const cursors = new Set<string>();
  const items: T[] = [];
  let cursor: string | undefined;
  do {
    signal.throwIfAborted();
    const page = await load(cursor);
    signal.throwIfAborted();
    items.push(...page.items);
    cursor = page.nextCursor;
    if (cursor) {
      if (cursors.has(cursor)) throw new IncompletePreview();
      cursors.add(cursor);
    }
  } while (cursor);
  return items;
}

export async function audience(
  rule: Draft,
  label: string,
  signal: AbortSignal,
) {
  if (rule.scope === 'member') return new Map([[rule.targetId, label]]);
  const members = await collectPages(
    (cursor) =>
      orgApi.listMembers({
        status: 'active',
        limit: 50,
        cursor,
        groupId: rule.scope === 'group' ? rule.targetId : undefined,
      }),
    signal,
  );
  const names = new Map(
    members.map((m) => [m.id, m.displayName || m.email || m.id]),
  );
  if (names.size !== members.length) throw new IncompletePreview();
  return names;
}

export async function inspectRule(
  rule: Draft,
  names: Map<string, string>,
  signal: AbortSignal,
) {
  const ids = [...names.keys()];
  const rows: Impact[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    signal.throwIfAborted();
    const memberIds = ids.slice(i, i + 50);
    const { items } = await client.post<{ items: Result[] }>(
      root + '/desktop-preview',
      { rule, memberIds },
      { signal, headers: initialHeaders(catalogKey()) },
    );
    signal.throwIfAborted();
    const pending = new Set(memberIds);
    for (const item of items) {
      if (
        !pending.delete(item.memberId) ||
        !['allowed', 'blocked', 'conflict', 'outside'].includes(item.status) ||
        !Array.isArray(item.devices) ||
        item.devices.some(
          (d) =>
            ![
              'ready',
              'incompatible',
              'conflict',
              'blocked',
              'approval_required',
              'opted_out',
            ].includes(d.status),
        )
      )
        throw new IncompletePreview();
      rows.push({ ...item, name: names.get(item.memberId)! });
    }
    if (pending.size) throw new IncompletePreview();
  }
  return rows;
}
export function hasConflict(row: Impact) {
  return (
    row.status === 'conflict' ||
    row.devices.some((d) => d.status === 'conflict')
  );
}
