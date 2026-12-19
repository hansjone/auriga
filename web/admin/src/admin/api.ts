import type { OrgPaths, Member } from '@auriga/shared';
import { apiClient } from '../api';

type Membership =
  OrgPaths['/me']['get']['responses']['200']['content']['application/json'];
const org = '/api/org/v1';
const id = encodeURIComponent;

export const adminApi = {
  membership: () => apiClient.get<Membership>(`${org}/me`),
  member: (accountId: string) =>
    apiClient.get<Member>(`${org}/admin/members/${id(accountId)}`),
  setMemberStatus: (accountId: string, action: 'enable' | 'disable') =>
    apiClient.post<Member>(`${org}/admin/members/${id(accountId)}/${action}`),
};
