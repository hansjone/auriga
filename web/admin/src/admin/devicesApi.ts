import {
  ApiError,
  isApiError,
  type IAMComponents,
  type IAMPaths,
} from '@auriga/shared';
import { apiClient } from '../api';
export type AdminDevice = IAMComponents['schemas']['AdminDevicesDevice'];
export const isField = (device: AdminDevice) =>
  device.endpointType === undefined || device.endpointType === 'field';
// Display grouping only. Device operations must continue to use isField().
export function deviceGroup(device: AdminDevice) {
  if (device.endpointType === 'client') {
    if (device.cloudWorkspace === 'main') return 'cloudMain';
    if (device.cloudWorkspace === 'member') return 'cloudMember';
  }
  return device.endpointType ?? 'field';
}
const base = '/api/iam/v1/admin/devices';
type NetworkRealm =
  IAMPaths['/admin/network/realm']['post']['responses']['200']['content']['application/json'];
export const devicesApi = {
  async prepareRealm(tenantId: string) {
    const result = await apiClient.post<NetworkRealm>(
      '/api/iam/v1/admin/network/realm',
    );
    // Installation tools consume the exact unsigned decimal string, including values above 2^53.
    if (
      result?.tenant !== tenantId ||
      typeof result.realm !== 'string' ||
      !/^[1-9][0-9]{0,19}$/.test(result.realm) ||
      (result.realm.length === 20 && result.realm > '18446744073709551615')
    )
      throw new Error('Network identifiers could not be verified');
    return result;
  },
  list(member?: string, online?: string, network = false) {
    const q = new URLSearchParams();
    if (network) q.set('network', 'true');
    if (member) q.set('member', member);
    if (online) q.set('online', online);
    return apiClient.get<{ items: AdminDevice[] }>(`${base}?${q}`, {
      cache: 'no-store',
    });
  },
  get(id: string, network = false) {
    return apiClient.get<AdminDevice>(
      `${base}/${encodeURIComponent(id)}${network ? '?network=true' : ''}`,
      {
        cache: 'no-store',
      },
    );
  },
  async revoke(id: string, previous?: AdminDevice): Promise<AdminDevice> {
    if (previous && !isField(previous)) throw new Error('Not a field terminal');
    type PartialResult =
      IAMPaths['/admin/devices/{deviceId}']['delete']['responses']['202']['content']['application/json'];
    let result: PartialResult | undefined;
    let acknowledged = false;
    try {
      result = await apiClient.delete<PartialResult | undefined>(
        `${base}/${encodeURIComponent(id)}`,
      );
      acknowledged = true;
    } catch (error) {
      if (!isApiError(error) || error.status < 500) throw error;
    }
    let device: AdminDevice;
    try {
      device = await this.get(id);
    } catch (error) {
      if (
        !acknowledged ||
        !previous ||
        previous.systemAddress ||
        (isApiError(error) && [401, 403].includes(error.status))
      )
        throw error;
      return {
        ...previous,
        status: 'revoked',
        online: 'unknown',
        disconnectStatus: 'pending',
      };
    }
    // A concurrent sign-in moves the node off the old login. Retirement
    // leaves the same node on that login as a tombstone.
    if (
      previous?.systemAddress &&
      (!previous.networkNode ||
        device.networkNode !== previous.networkNode ||
        device.systemAddress)
    ) {
      throw new ApiError({
        status: 409,
        code: 'common.conflict',
        title: 'Address retirement not confirmed',
      });
    }
    if (device.status !== 'revoked' || device.systemAddress)
      throw new Error('Revocation not confirmed');
    return {
      ...device,
      disconnectStatus:
        result?.disconnectStatus === 'pending' ||
        device.disconnectStatus === 'pending' ||
        device.online !== 'offline'
          ? 'pending'
          : 'confirmed',
    };
  },
};
