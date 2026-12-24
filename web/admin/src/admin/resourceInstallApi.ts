import type { components } from '../../../shared/src/generated/resource';
import { apiClient } from '../api';
import { adminApi } from './api';
import { catalogKey, catalogRevisionEtag } from './resourceCatalogApi';
import type { CatalogKind } from './resourceCatalogUpload';
import { requestStepUp, withStepUp } from './stepUp';

export const maxInstallTargets = 200;
export const installPermission = 'resource.distributions.manage';
export type InstallActor = Awaited<ReturnType<typeof adminApi.membership>>;
export type InstallPolicy = components['schemas']['CatalogInstallPolicy'];
export const statuses = [
  'pending',
  'approved',
  'rejected',
  'revoked',
  'expired',
] as const;
export interface InstallRequest {
  id: string;
  packageId: string;
  packageName: string;
  versionId?: string;
  version?: string;
  kind: CatalogKind;
  accountId: string;
  displayName: string;
  reason: string;
  status: (typeof statuses)[number];
  createdAt: string;
  revision: number;
  decidedBy?: string;
  decisionReason?: string;
  decidedAt?: string;
  expiresAt?: string;
}
export interface InstallDecision {
  decision: 'approve' | 'reject' | 'revoke';
  reason: string;
  expiresAt?: string;
}
const base = '/api/resource/v1/admin/catalog';
const policyPath = (id: string) =>
  base + '/packages/' + encodeURIComponent(id) + '/install-policy';
const requests = base + '/install-requests';
export class InstallAccessLost extends Error {}

// Check both identity and capability before sending a write, including after verification.
async function writer(
  actor: InstallActor,
  revision: number,
  signal: AbortSignal,
) {
  const etag = catalogRevisionEtag(revision);
  if (!etag) throw new Error('Invalid revision');
  async function check() {
    const current = await adminApi.membership();
    signal.throwIfAborted();
    if (
      !actor.member?.id ||
      !actor.tenant?.id ||
      current.member?.id !== actor.member.id ||
      current.tenant?.id !== actor.tenant.id ||
      !current.permissions.includes(installPermission)
    )
      throw new InstallAccessLost();
  }
  await check();
  const client = withStepUp(apiClient, async () => {
    await requestStepUp();
    await check();
  });
  return {
    client,
    init: {
      signal,
      headers: {
        'If-Match': etag,
        'Idempotency-Key': catalogKey(),
      },
    },
  };
}
export const installApi = {
  policy: (id: string) =>
    apiClient.get<InstallPolicy>(policyPath(id), { cache: 'no-store' }),
  async save(actor: InstallActor, policy: InstallPolicy, signal: AbortSignal) {
    const { scope, groupIds, memberIds, requestable, packageId, revision } =
      policy;
    const { client, init } = await writer(actor, revision, signal);
    return client.put<InstallPolicy>(
      policyPath(packageId),
      {
        scope,
        groupIds,
        memberIds,
        requestable,
      } satisfies components['schemas']['CatalogInstallPolicyInput'],
      init,
    );
  },
  list(
    status: InstallRequest['status'] | '',
    packageId: string,
    cursor?: string,
  ) {
    const query = new URLSearchParams({
      ...(status ? { status } : {}),
      ...(packageId ? { packageId } : {}),
      limit: '20',
      ...(cursor ? { cursor } : {}),
    });
    return apiClient.get<{
      items: InstallRequest[];
      nextCursor?: string;
      total: number;
    }>(requests + '?' + query, { cache: 'no-store' });
  },
  async decide(
    actor: InstallActor,
    row: InstallRequest,
    body: InstallDecision,
    signal: AbortSignal,
  ) {
    const { client, init } = await writer(actor, row.revision, signal);
    return client.post<InstallRequest>(
      requests + '/' + encodeURIComponent(row.id) + '/decisions',
      body,
      init,
    );
  },
};
