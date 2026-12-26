import type { components } from '../../../shared/src/generated/ai';
import { apiClient } from '../api';

export type TenantUsage = components['schemas']['Usage'];
type UsagePage = components['schemas']['UsagePage'];

const root = '/api/ai/v1/admin/usage';

/** Tenant ledger, newest first. No total is returned. */
export const aiUsageApi = {
  page(cursor?: string, signal?: AbortSignal, limit = 50) {
    const query = new URLSearchParams({ limit: String(limit) });
    if (cursor) query.set('cursor', cursor);
    return apiClient.get<UsagePage>(`${root}?${query}`, {
      cache: 'no-store',
      signal,
    });
  },
};
