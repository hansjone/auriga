import type { OrgComponents, OrgPaths } from '@auriga/shared';
import { apiClient } from '../api';

export type Group = OrgComponents['schemas']['Group'];
export type GroupDepartment = OrgComponents['schemas']['GroupDepartment'];
type DepartmentChange =
  OrgPaths['/admin/groups/{groupId}/departments']['post']['requestBody']['content']['application/json'];
export type GroupInput = OrgComponents['schemas']['GroupInput'];
export type Invitation = OrgComponents['schemas']['Invitation'];
export type InvitationInput = OrgComponents['schemas']['InvitationInput'];
export type InvitationStatus = Invitation['status'];
type GroupList =
  OrgPaths['/admin/groups']['get']['responses']['200']['content']['application/json'];
type GroupMemberList =
  OrgPaths['/admin/groups/{groupId}/members']['get']['responses']['200']['content']['application/json'];
type TenantMemberList =
  OrgPaths['/admin/members']['get']['responses']['200']['content']['application/json'];
type InvitationList =
  OrgPaths['/admin/invitations']['get']['responses']['200']['content']['application/json'];
type CreatedInvitation =
  OrgPaths['/admin/invitations']['post']['responses']['201']['content']['application/json'];
const base = '/api/org/v1/admin';
const id = encodeURIComponent;
/** OpenAPI Limit: minimum 1, maximum 200, default 50. */
export const ORG_PAGE_LIMIT_MAX = 200;
export const ORG_PAGE_SIZE_OPTIONS = [10, 20, 50, 100] as const;

function page(cursor?: string, limit = 20) {
  const safe = Math.min(ORG_PAGE_LIMIT_MAX, Math.max(1, limit));
  const query = new URLSearchParams({ limit: String(safe) });
  if (cursor) query.set('cursor', cursor);
  return query;
}
export const orgAdminApi = {
  invitations(status?: InvitationStatus, cursor?: string, limit = 20) {
    const query = page(cursor, limit);
    if (status) query.set('status', status);
    return apiClient.get<InvitationList>(`${base}/invitations?${query}`);
  },
  createInvitation: (body: InvitationInput) =>
    apiClient.post<CreatedInvitation>(`${base}/invitations`, body),
  revokeInvitation: (invitationId: string) =>
    apiClient.delete<void>(`${base}/invitations/${id(invitationId)}`),
  members(cursor?: string, limit = 50, q?: string) {
    const query = page(cursor, limit);
    if (q?.trim()) query.set('q', q.trim());
    return apiClient.get<TenantMemberList>(`${base}/members?${query}`);
  },
  groups: () => apiClient.get<GroupList>(`${base}/groups`),
  group: (groupId: string) =>
    apiClient.get<Group>(`${base}/groups/${id(groupId)}`),
  groupDepartments: (groupId: string) =>
    apiClient.get<{ items: GroupDepartment[] }>(
      `${base}/groups/${id(groupId)}/departments`,
    ),
  changeDepartments: (groupId: string, change: DepartmentChange) =>
    apiClient.post<void>(`${base}/groups/${id(groupId)}/departments`, change),
  createGroup: (body: GroupInput) =>
    apiClient.post<Group>(`${base}/groups`, body),
  updateGroup: (groupId: string, body: GroupInput) =>
    apiClient.patch<Group>(`${base}/groups/${id(groupId)}`, body, {
      headers: { 'Content-Type': 'application/merge-patch+json' },
    }),
  deleteGroup: (groupId: string) =>
    apiClient.delete<void>(`${base}/groups/${id(groupId)}`),
  groupMembers: (groupId: string, cursor?: string, limit = 20) =>
    apiClient.get<GroupMemberList>(
      `${base}/groups/${id(groupId)}/members?${page(cursor, limit)}`,
    ),
  addMember: (groupId: string, accountId: string) =>
    apiClient.put<void>(
      `${base}/groups/${id(groupId)}/members/${id(accountId)}`,
    ),
  removeMember: (groupId: string, accountId: string) =>
    apiClient.delete<void>(
      `${base}/groups/${id(groupId)}/members/${id(accountId)}`,
    ),
};
