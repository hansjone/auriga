import type { components } from '../../../shared/src/generated/resource';
import { ApiError } from '@auriga/shared';
import { apiClient, readResource } from '../api';
import type { CatalogKind } from './resourceCatalogUpload';
export { browserUuid as catalogKey } from './browserUuid';

export type CatalogVersion = components['schemas']['UnifiedVersion'];
export type CatalogReview = components['schemas']['UnifiedReview'];
export type CatalogDistribution = components['schemas']['UnifiedDistribution'];
export type CatalogPackage = components['schemas']['UnifiedPackage'];
export type CatalogAssignment = components['schemas']['UnifiedAssignment'];
export type CatalogPackagePatch = components['schemas']['UnifiedPackagePatch'];
export type CatalogLifecycleImpact =
  components['schemas']['UnifiedLifecycleImpact'];
// CatalogController/ResourceWorkflowController encode the persisted revision as
// a quoted decimal ETag. Admin review embeds the version snapshot but only sends
// the review ETag; use its exact version revision for the version CAS.
export function catalogRevisionEtag(revision: number) {
  return Number.isSafeInteger(revision) && revision > 0
    ? `"${revision}"`
    : null;
}
type S = components['schemas'];
type ReadResult<T> = Promise<{ data: T; etag: string | null }>;
const base = '/api/resource/v1/catalog/packages';
const admin = '/api/resource/v1/admin/catalog';
const id = encodeURIComponent;
const path = (p: string, v: string) => `${base}/${id(p)}/versions/${id(v)}`;
const headers = (etag: string, key: string) => ({
  'If-Match': etag,
  'Idempotency-Key': key,
});
const query = (
  cursor?: string,
  kind?: CatalogKind,
  limit = 50,
  includeArchived = false,
) =>
  new URLSearchParams({
    ...(kind ? { kind } : {}),
    limit: String(limit),
    ...(cursor ? { cursor } : {}),
    ...(includeArchived ? { includeArchived: 'true' } : {}),
  });
export const resourceCatalogApi = {
  packages: (
    cursor?: string,
    kind?: CatalogKind,
    limit = 50,
    includeArchived = false,
  ) =>
    apiClient.get<S['UnifiedPackagePage']>(
      `${base}?${query(cursor, kind, limit, includeArchived)}`,
      {
        cache: 'no-store',
      },
    ),
  get: (p: string): ReadResult<CatalogPackage> =>
    readResource<CatalogPackage>(`${base}/${id(p)}`),
  updatePackage: (
    p: string,
    body: CatalogPackagePatch,
    etag: string,
    key: string,
  ) =>
    apiClient.patch<CatalogPackage>(`${base}/${id(p)}`, body, {
      headers: headers(etag, key),
    }),
  deletePackage: (p: string, etag: string, key: string) =>
    apiClient.delete<void>(`${base}/${id(p)}`, {
      headers: headers(etag, key),
    }),
  purgePreview: (
    p: string,
    signal: AbortSignal,
  ): ReadResult<S['ResourcePurgePreview']> =>
    readResource<S['ResourcePurgePreview']>(
      `${admin}/packages/${id(p)}/purge`,
      signal,
    ),
  purge: (
    p: string,
    body: S['ResourcePurgeRequest'],
    key: string,
    signal: AbortSignal,
  ) =>
    apiClient.post<S['ResourcePurgeResult']>(
      `${admin}/packages/${id(p)}/purge`,
      body,
      { headers: headers(`"${body.token}"`, key), signal },
    ),
  archivePackage: (
    p: string,
    body: S['UnifiedArchiveInput'],
    etag: string,
    key: string,
  ) =>
    apiClient.post<CatalogPackage>(`${admin}/packages/${id(p)}/archive`, body, {
      headers: headers(etag, key),
    }),
  impact: (p: string, versionId?: string) =>
    apiClient.get<CatalogLifecycleImpact>(
      `${admin}/packages/${id(p)}/impact${versionId ? `?versionId=${id(versionId)}` : ''}`,
      { cache: 'no-store' },
    ),
  create: (body: S['UnifiedPackageInput'], key: string) =>
    apiClient.post<CatalogPackage>(base, body, {
      headers: headers('"0"', key),
    }),
  versions: (p: string, cursor?: string, limit = 50) =>
    apiClient.get<S['UnifiedVersionPage']>(
      `${base}/${id(p)}/versions?${new URLSearchParams({ limit: String(limit), ...(cursor ? { cursor } : {}) })}`,
      { cache: 'no-store' },
    ),
  version: (p: string, v: string): ReadResult<CatalogVersion> =>
    readResource<CatalogVersion>(path(p, v)),
  reviews: (cursor?: string, kind?: CatalogKind, limit = 50) =>
    apiClient.get<S['UnifiedReviewPage']>(
      `${admin}/review?${query(cursor, kind, limit)}`,
      {
        cache: 'no-store',
      },
    ),
  review: (r: string): ReadResult<CatalogReview> =>
    readResource<CatalogReview>(`${admin}/reviews/${id(r)}`),
  published: (cursor?: string, kind?: CatalogKind, limit = 50) =>
    apiClient.get<S['UnifiedVersionPage']>(
      `${admin}/published?${query(cursor, kind, limit)}`,
      { cache: 'no-store' },
    ),
  decide: (
    r: string,
    body: S['UnifiedReviewDecision'],
    etag: string,
    key: string,
  ) =>
    apiClient.post<CatalogReview>(`${admin}/reviews/${id(r)}/decisions`, body, {
      headers: headers(etag, key),
    }),
  publish: (p: string, v: string, reason: string, etag: string, key: string) =>
    apiClient.post<CatalogVersion>(
      `${admin}/packages/${id(p)}/versions/${id(v)}/publications`,
      { reason },
      { headers: headers(etag, key) },
    ),
  withdraw: (
    p: string,
    v: string,
    mode: 'withdrawn' | 'malicious',
    reason: string,
    etag: string,
    key: string,
    fallbackVersionId?: string | null,
  ) =>
    apiClient.post<CatalogVersion>(
      `${admin}/packages/${id(p)}/versions/${id(v)}/withdrawals`,
      fallbackVersionId !== undefined
        ? { mode, reason, fallbackVersionId }
        : { mode, reason },
      { headers: headers(etag, key) },
    ),
  deprecate: (
    p: string,
    v: string,
    reason: string,
    etag: string,
    key: string,
  ) =>
    apiClient.post<CatalogVersion>(
      `${admin}/packages/${id(p)}/versions/${id(v)}/deprecations`,
      { reason },
      { headers: headers(etag, key) },
    ),
  cancelSubmission: (
    p: string,
    v: string,
    reason: string,
    etag: string,
    key: string,
  ) =>
    apiClient.post<CatalogVersion>(
      `${path(p, v)}/submissions/cancel`,
      { reason },
      { headers: headers(etag, key) },
    ),
  deleteVersion: (p: string, v: string, etag: string, key: string) =>
    apiClient.delete<void>(path(p, v), {
      headers: headers(etag, key),
    }),
  submit: (p: string, v: string, reason: string, etag: string, key: string) =>
    apiClient.post<CatalogReview>(
      `${path(p, v)}/submissions`,
      { reason },
      { headers: headers(etag, key) },
    ),
  upload: (
    p: string,
    metadata: S['UnifiedUploadMetadata'],
    manifest: File,
    artifacts: File[],
    etag: string,
    key: string,
  ) => {
    const body = new FormData();
    body.append(
      'metadata',
      new Blob([JSON.stringify(metadata)], { type: 'application/json' }),
    );
    body.append('manifest', manifest);
    for (const file of artifacts) body.append('artifacts', file);
    return apiClient.post<CatalogVersion>(`${base}/${id(p)}/versions`, body, {
      headers: headers(etag, key),
    });
  },
  distributions: (cursor?: string, kind?: CatalogKind, limit = 50) =>
    apiClient.get<S['UnifiedDistributionPage']>(
      `${admin}/distributions?${query(cursor, kind, limit)}`,
      { cache: 'no-store' },
    ),
  distribution: (d: string): ReadResult<CatalogDistribution> =>
    readResource<CatalogDistribution>(`${admin}/distributions/${id(d)}`),
  assignments: (
    cursor?: string,
    limit = 50,
    kind?: CatalogKind,
    scope?: CatalogAssignment['scope'],
    installationMode?: CatalogAssignment['installationMode'],
  ) => {
    const params = query(cursor, kind, limit);
    if (scope) params.set('scope', scope);
    if (installationMode) params.set('installationMode', installationMode);
    return apiClient.get<S['UnifiedAssignmentPage']>(
      `${admin}/assignments?${params}`,
      { cache: 'no-store' },
    );
  },
  assign: (body: S['UnifiedAssignmentInput'], key: string) =>
    apiClient.post<CatalogAssignment>(`${admin}/assignments`, body, {
      headers: headers('"0"', key),
    }),
  removeAssignment: (assignmentId: string, etag: string, key: string) =>
    apiClient.delete<CatalogAssignment>(
      `${admin}/assignments/${id(assignmentId)}`,
      { headers: headers(etag, key) },
    ),
  distribute: (
    body: S['UnifiedDistributionInput'],
    etag: string,
    key: string,
  ) =>
    apiClient.post<CatalogDistribution>(`${admin}/distributions`, body, {
      headers: headers(etag, key),
    }),
  // Preview only. Never navigate to server-provided locators or render HTML.
  artifact: async (p: string, v: string, a: string) => {
    const response = await fetch(`${path(p, v)}/artifacts/${id(a)}`, {
      credentials: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
    });
    if (!response.ok) {
      if (response.status === 401) apiClient.invalidatePendingRequests();
      const problem = await response.json().catch(() => undefined);
      if (problem && typeof problem.code === 'string')
        throw new ApiError({ ...problem, status: response.status });
      throw new ApiError({
        title: 'Preview',
        status: response.status,
        code: 'common.internal',
      });
    }
    return response;
  },
};

export function catalogArchiveFilename(
  version: Pick<CatalogVersion, 'kind' | 'packageId' | 'version' | 'manifest'>,
) {
  const rawName = version.manifest?.name?.trim() || version.packageId;
  const safeName = rawName
    .replace(/^@/, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const safeVersion = (version.version || 'package')
    .trim()
    .replace(/[^a-zA-Z0-9._+-]+/g, '-');
  const ext = version.kind === 'plugin' ? 'tgz' : 'tar.gz';
  return `${safeName || 'resource'}-${safeVersion || 'package'}.${ext}`;
}

export async function downloadCatalogArchive(version: CatalogVersion) {
  const payload =
    version.manifest.artifacts.find((a) => a.role === 'payload') ??
    version.manifest.artifacts[0];
  if (!payload) {
    throw new Error('no_downloadable_artifact');
  }
  const response = await resourceCatalogApi.artifact(
    version.packageId,
    version.id,
    payload.id,
  );
  const blob = await response.blob();
  const filename = catalogArchiveFilename(version);
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return filename;
}
