import type { components } from '../../../shared/src/generated/ai';
import { apiClient } from '../api';

export type TenantUsage = components['schemas']['Usage'];
type UsagePage = components['schemas']['UsagePage'];

const root = '/api/ai/v1/admin/usage';

/**
 * OpenAPI listTenantAiUsage. Edge currently only proxies relay admin under
 * `/api/ai/v1/admin/relay`; callers must soft-fail when this path 404s.
 */
export const aiUsageApi = {
  page(cursor?: string, signal?: AbortSignal) {
    const query = new URLSearchParams({ limit: '50' });
    if (cursor) query.set('cursor', cursor);
    return apiClient.get<UsagePage>(`${root}?${query}`, {
      cache: 'no-store',
      signal,
    });
  },
};
