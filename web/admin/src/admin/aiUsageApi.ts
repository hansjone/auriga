import type { components } from '../../../shared/src/generated/ai';
import { apiClient } from '../api';

export type TenantUsage = components['schemas']['Usage'];
type UsagePage = components['schemas']['UsagePage'];

const root = '/api/ai/v1/admin/usage';

/** Existing OpenAPI listTenantAiUsage — no date-range aggregate on the backend. */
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
