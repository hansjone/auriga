<script setup lang="ts">
import { computed, inject, onMounted, ref, watch } from 'vue';
import { agentAccessKey } from '../admin/navigation';
import { useRoute } from 'vue-router';
import {
  ElButton,
  ElInput,
  ElSelect,
  ElOption,
  ElTable,
  ElTableColumn,
} from 'element-plus';
import { ApiError } from '@auriga/shared';
import {
  deviceGroup,
  devicesApi,
  isField,
  type AdminDevice,
} from '../admin/devicesApi';
import { platformDisplay } from '../admin/desktopPlatform';
import { useManagement } from '../admin/useManagement';
import { useAdminI18n } from '../admin/messages';
import ActionConfirm from '../admin/ActionConfirm.vue';
import RuntimeModuleShell from '../admin/ui/RuntimeModuleShell.vue';
import AdminTableToolbar from '../admin/ui/AdminTableToolbar.vue';
import AdminRefreshIcon from '../admin/ui/AdminRefreshIcon.vue';
import AdminPagination from '../admin/ui/AdminPagination.vue';
import AdminDetailDrawer from '../admin/ui/AdminDetailDrawer.vue';
import AdminStatus from '../admin/ui/AdminStatus.vue';
import AdminAsyncState from '../admin/ui/AdminAsyncState.vue';
import AdminCopyableId from '../admin/ui/AdminCopyableId.vue';
import AdminEntityCell from '../admin/ui/AdminEntityCell.vue';
import AdminDateTime from '../admin/ui/AdminDateTime.vue';
import NetworkRealmDialog from './NetworkRealmDialog.vue';
import '../admin/org-module.css';
import '../admin/management.css';

const { t } = useAdminI18n();
type Endpoint = AdminDevice;
const route = useRoute();
const agentAccess = inject(agentAccessKey, undefined);
const mainDevice = computed(() => route?.query?.mainDevice);
watch(mainDevice, () => {
  page.value = 1;
  // A route change may interrupt a detail read before the drawer opens.
  // A reset invalidates both that response and any automatic reselection.
  if (loading.value || detailLoading.value) void load(true);
  else close();
});
const typeFilter = ref('');
const versionFilter = ref('');
const matchesMain = (row: Endpoint) =>
  row.id === mainDevice.value &&
  row.endpointType === 'client' &&
  row.cloudWorkspace !== 'member';
const UNREPORTED_VERSION = '__unreported__';
const types = [
  'field',
  'system',
  'cloudMain',
  'cloudMember',
  'client',
] as const;
const typeKeys = {
  field: 'devicesField',
  system: 'devicesSystem',
  cloudMain: 'devicesCloudMain',
  cloudMember: 'devicesCloudMember',
  client: 'devicesClient',
} as const;
const typeLabel = (kind: (typeof types)[number]) => t(typeKeys[kind]);
const name = (row: Endpoint) => row.name || typeLabel(deviceGroup(row));
const subtitle = (row: Endpoint) =>
  platformDisplay(
    row.platform,
    isField(row) ? t('devicesPlatformUnknown') : typeLabel(deviceGroup(row)),
  );
const versionText = (row: Endpoint) => {
  const version = row.clientVersion?.trim();
  if (version) return version;
  return isField(row) ? t('devicesVersionUnreported') : '—';
};
const member = ref('');
const showRealm = ref(false);
const online = ref('');
const page = ref(1);
const pageSize = ref(20);

const {
  items,
  selected,
  loading,
  detailLoading,
  busy,
  locked,
  error,
  detailError,
  notice,
  pending,
  canWrite,
  load,
  select,
  close,
  ask,
  confirm,
} = useManagement<Endpoint>({
  read: 'iam.network.manage',
  write: 'iam.network.manage',
  list: async () => {
    const result = await devicesApi.list(member.value, online.value, true);
    const rank = (d: AdminDevice) =>
      d.online === 'online'
        ? 0
        : d.status === 'revoked' && !d.systemAddress
          ? 2
          : 1;
    return { items: [...result.items].sort((a, b) => rank(a) - rank(b)) };
  },
  detail: async (device): Promise<Endpoint> => {
    const row = await devicesApi.get(device.id, true);
    if (
      row.id !== device.id ||
      (row.endpointType ?? 'field') !== (device.endpointType ?? 'field')
    ) {
      throw new ApiError({
        status: 409,
        code: 'common.conflict',
        title: 'Endpoint changed',
      });
    }
    return row;
  },
  t,
});

const versionOptions = computed(() => {
  const set = new Set<string>();
  for (const row of items.value) {
    const version = row.clientVersion?.trim();
    if (version) set.add(version);
  }
  return [...set].sort((a, b) =>
    b.localeCompare(a, undefined, { numeric: true }),
  );
});
const mainDeviceHint = computed(() => {
  const match = items.value.find(matchesMain);
  if (!match) return t('devicesMainMissing');
  return t(
    match.cloudWorkspace === 'main' ? 'devicesMain' : 'devicesMainUnconfirmed',
  );
});
const filtered = computed(() =>
  items.value.filter((row) => {
    if (mainDevice.value !== undefined && !matchesMain(row)) return false;
    if (typeFilter.value && deviceGroup(row) !== typeFilter.value) return false;
    if (versionFilter.value) {
      const version = row.clientVersion?.trim() || '';
      if (versionFilter.value === UNREPORTED_VERSION) {
        if (!isField(row) || version) return false;
      } else if (version !== versionFilter.value) {
        return false;
      }
    }
    return true;
  }),
);
const asyncState = computed(() => {
  if (loading.value && !items.value.length) return 'loading';
  if (error.value && !items.value.length)
    return error.value === t('forbidden') ? 'forbidden' : 'error';
  return 'ready';
});

const paged = computed(() => {
  const start = (page.value - 1) * pageSize.value;
  return filtered.value.slice(start, start + pageSize.value);
});

const pageCount = computed(() =>
  Math.max(1, Math.ceil(filtered.value.length / pageSize.value) || 1),
);

function onPageSize(size: number) {
  pageSize.value = size;
  page.value = 1;
}

const workspaceHelp = computed(() => {
  const row = selected.value;
  if (
    !row ||
    (mainDevice.value !== undefined && !matchesMain(row)) ||
    locked.value ||
    detailError.value ||
    row.online !== 'offline' ||
    row.status !== 'active'
  )
    return '';
  switch (deviceGroup(row)) {
    case 'cloudMain':
      return t('devicesReconnectMain');
    case 'cloudMember':
      return t('devicesReconnectMember');
    default:
      return '';
  }
});

const status = (d: AdminDevice) =>
  t(
    d.status !== 'revoked'
      ? 'devicesActive'
      : d.systemAddress && isField(d)
        ? 'devicesRetained'
        : 'devicesRevoked',
  );
const mode = (d: AdminDevice) =>
  t(
    d.accessMode === 'native_tx'
      ? 'devicesNative'
      : d.accessMode === 'manual'
        ? 'devicesManual'
        : 'unknown',
  );
const connection = (d: AdminDevice) =>
  t(
    d.online === 'online'
      ? 'devicesOnlineValue'
      : d.online === 'offline'
        ? 'devicesOfflineValue'
        : 'devicesStateUnknown',
  );
const onlineTone = (
  value: AdminDevice['online'],
): 'ok' | 'warn' | 'bad' | 'neutral' =>
  value === 'online' ? 'ok' : value === 'offline' ? 'bad' : 'neutral';
const statusTone = (d: AdminDevice): 'ok' | 'warn' | 'bad' | 'neutral' =>
  d.status !== 'revoked' ? 'ok' : d.systemAddress ? 'neutral' : 'bad';

const disconnectPending = computed(
  () =>
    selected.value?.status === 'revoked' &&
    (selected.value.disconnectStatus === 'pending' ||
      selected.value.online !== 'offline'),
);
const canRevoke = computed(() => {
  const d = selected.value;
  return (
    canWrite.value &&
    d &&
    isField(d) &&
    (d.status !== 'revoked' || !!d.systemAddress || disconnectPending.value)
  );
});
const revokeNotice = computed(() =>
  selected.value?.status === 'revoked' && isField(selected.value)
    ? selected.value.systemAddress
      ? t('devicesRetainedHint')
      : t(disconnectPending.value ? 'devicesDisconnectPending' : 'devicesSaved')
    : notice.value,
);

function revoke() {
  const device = selected.value;
  if (device && canRevoke.value)
    ask({
      message: t(
        device.systemAddress
          ? 'devicesReleaseConfirm'
          : device.status === 'revoked'
            ? 'devicesRetryConfirm'
            : 'devicesRevokeConfirm',
        {
          name: device.name,
          member: device.memberName || device.accountId,
          address: device.systemAddress || '',
        },
      ),
      run: () => devicesApi.revoke(device.id, device),
      success: '',
    });
}

function refresh() {
  page.value = 1;
  void load(true);
}

onMounted(() => void load());
</script>

<template>
  <RuntimeModuleShell>
    <p v-if="mainDevice !== undefined && asyncState === 'ready'" role="status">
      {{ mainDeviceHint }}
      <RouterLink to="/runtime/devices">{{ t('devicesShowAll') }}</RouterLink>
    </p>
    <AdminTableToolbar>
      <template #filters>
        <ElInput
          v-model="member"
          :disabled="locked"
          :placeholder="t('devicesMemberFilter')"
          :aria-label="t('devicesMemberFilter')"
          clearable
          class="devices-filter-input"
          @keyup.enter="refresh"
        />
        <ElSelect
          v-model="typeFilter"
          :disabled="locked"
          :aria-label="t('devicesType')"
          :placeholder="t('devicesType')"
          class="devices-filter-select"
          @change="page = 1"
        >
          <ElOption :label="t('devicesAll')" value="" />
          <ElOption
            v-for="kind in types"
            :key="kind"
            :label="typeLabel(kind)"
            :value="kind"
          />
        </ElSelect>
        <ElSelect
          v-model="online"
          :disabled="locked"
          :aria-label="t('devicesOnline')"
          :placeholder="t('devicesOnline')"
          class="devices-filter-select"
          @change="refresh"
        >
          <ElOption :label="t('devicesAll')" value="" />
          <ElOption :label="t('devicesOnlineValue')" value="online" />
          <ElOption :label="t('devicesOfflineValue')" value="offline" />
          <ElOption :label="t('devicesStateUnknown')" value="unknown" />
        </ElSelect>
        <ElSelect
          v-model="versionFilter"
          :disabled="locked"
          :aria-label="t('devicesVersionFilter')"
          :placeholder="t('devicesVersionFilter')"
          clearable
          class="devices-filter-select"
          @change="page = 1"
        >
          <ElOption :label="t('devicesAll')" value="" />
          <ElOption
            :label="t('devicesVersionUnreported')"
            :value="UNREPORTED_VERSION"
          />
          <ElOption
            v-for="ver in versionOptions"
            :key="ver"
            :label="ver"
            :value="ver"
          />
        </ElSelect>
      </template>
      <template #actions>
        <ElButton
          v-if="canWrite && asyncState === 'ready'"
          :disabled="locked || showRealm"
          @click="showRealm = true"
        >
          {{ t('networkRealm') }}
        </ElButton>
        <ElButton :disabled="locked" @click="refresh">
          <AdminRefreshIcon />
          {{ t('refresh') }}
        </ElButton>
      </template>
    </AdminTableToolbar>
    <NetworkRealmDialog
      v-if="showRealm && canWrite && asyncState === 'ready'"
      @close="showRealm = false"
    />
    <p class="muted org-filter-hint">{{ t('devicesTelemetry') }}</p>

    <AdminAsyncState
      v-if="asyncState !== 'ready'"
      :state="asyncState"
      :message="
        asyncState === 'forbidden'
          ? t('forbidden')
          : asyncState === 'error'
            ? error
            : ''
      "
      :retry-label="asyncState === 'error' ? t('retry') : ''"
      @retry="refresh"
    />
    <div v-else class="org-table-panel">
      <ElTable
        :data="paged"
        row-key="id"
        :empty-text="t('empty')"
        class="org-data-table"
        @row-click="(row: AdminDevice) => select(row)"
      >
        <ElTableColumn :label="t('devicesName')" min-width="194">
          <template #default="{ row }">
            <AdminEntityCell
              :kind="isField(row as Endpoint) ? 'invite' : 'server'"
              :name="name(row as Endpoint)"
              :secondary="subtitle(row as Endpoint)"
            />
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('devicesMember')" min-width="145">
          <template #default="{ row }">
            <template v-if="row.memberName">{{ row.memberName }}</template>
            <AdminCopyableId v-else :value="row.accountId" compact />
          </template>
        </ElTableColumn>
        <ElTableColumn
          :label="t('devicesVersion')"
          min-width="116"
          class-name="org-col-nowrap"
        >
          <template #default="{ row }">
            <span
              data-test="device-version"
              :class="
                row.clientVersion?.trim() ? 'device-version-code' : 'muted'
              "
              >{{ versionText(row as Endpoint) }}</span
            >
          </template>
        </ElTableColumn>
        <ElTableColumn
          :label="t('devicesOnline')"
          width="120"
          class-name="org-col-nowrap"
        >
          <template #default="{ row }">
            <AdminStatus
              :label="connection(row as AdminDevice)"
              :tone="onlineTone(row.online)"
            />
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('devicesAddress')" min-width="215">
          <template #default="{ row }">
            <span v-if="row.systemAddress" @click.stop>
              <AdminCopyableId
                :key="row.systemAddress"
                :value="row.systemAddress"
                :copy-label="t('devicesCopy')"
                :copied-label="t('devicesCopied')"
              />
            </span>
            <template v-else>—</template>
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('devicesType')" min-width="148">
          <template #default="{ row }">{{
            typeLabel(deviceGroup(row as AdminDevice))
          }}</template>
        </ElTableColumn>
        <ElTableColumn :label="t('devicesActivity')" min-width="144">
          <template #default="{ row }">
            <AdminDateTime v-if="row.lastSeenAt" :value="row.lastSeenAt" />
            <template v-else>{{ t('unknown') }}</template>
          </template>
        </ElTableColumn>
        <ElTableColumn
          :label="t('status')"
          width="136"
          class-name="org-col-nowrap"
        >
          <template #default="{ row }">
            <AdminStatus
              :label="status(row as AdminDevice)"
              :tone="statusTone(row as AdminDevice)"
            />
          </template>
        </ElTableColumn>
        <ElTableColumn
          :label="t('details')"
          width="96"
          fixed="right"
          class-name="org-col-actions"
        >
          <template #default="{ row }">
            <ElButton
              link
              type="primary"
              :disabled="locked"
              @click.stop="select(row as AdminDevice)"
              >{{ t('details') }}</ElButton
            >
          </template>
        </ElTableColumn>
      </ElTable>
      <AdminPagination
        :loading="loading"
        :can-previous="page > 1"
        :can-next="page < pageCount"
        :total="filtered.length"
        :item-count="paged.length"
        :page="page"
        :page-size="pageSize"
        :summary="t('pageItems', { count: String(paged.length) })"
        :page-size-label="t('pageSize')"
        :previous-label="t('previous')"
        :next-label="t('next')"
        @previous="page--"
        @next="page++"
        @update:page-size="onPageSize"
      />
    </div>

    <p v-if="detailError && !selected" class="org-error" role="alert">
      {{ detailError }}
    </p>

    <AdminDetailDrawer
      :open="!!selected"
      :title="selected ? name(selected) : ''"
      :locked="locked"
      @close="close"
    >
      <section v-if="selected" class="details" :aria-label="t('details')">
        <p v-if="detailError" class="org-error" role="alert">
          {{ detailError }}
        </p>
        <p v-else-if="revokeNotice" class="org-notice" role="status">
          {{ revokeNotice }}
        </p>
        <p
          v-if="workspaceHelp"
          data-workspace-help
          class="org-notice"
          role="status"
        >
          {{ workspaceHelp }}
          <RouterLink
            v-if="agentAccess && deviceGroup(selected) === 'cloudMain'"
            data-workspace-agent
            :to="{
              path: '/runtime/agents',
              query: { mainDevice: selected.id },
            }"
            >{{ t('devicesFindAgent') }}</RouterLink
          >
        </p>
        <dl class="org-detail-dl">
          <dt>{{ t('id') }}</dt>
          <dd><AdminCopyableId :value="selected.id" compact /></dd>
          <dt>{{ t('devicesMember') }}</dt>
          <dd>
            {{ selected.memberName || '—' }}
            <AdminCopyableId :value="selected.accountId" compact />
          </dd>
          <dt>{{ t('devicesType') }}</dt>
          <dd>{{ typeLabel(deviceGroup(selected)) }}</dd>
          <template v-if="isField(selected)">
            <dt>{{ t('devicesPlatform') }}</dt>
            <dd>
              {{
                platformDisplay(selected.platform, t('devicesPlatformUnknown'))
              }}
            </dd>
            <dt>{{ t('devicesVersion') }}</dt>
            <dd>
              {{
                selected.clientVersion?.trim() || t('devicesVersionUnreported')
              }}
            </dd>
            <dt>{{ t('devicesMode') }}</dt>
            <dd>{{ mode(selected) }}</dd>
          </template>
          <dt>{{ t('devicesOnline') }}</dt>
          <dd>
            <AdminStatus
              :label="connection(selected)"
              :tone="onlineTone(selected.online)"
            />
          </dd>
          <dt>{{ t('devicesHeartbeat') }}</dt>
          <dd>
            <AdminDateTime
              v-if="selected.lastHeartbeatAt"
              :value="selected.lastHeartbeatAt"
            />
            <template v-else>{{ t('unknown') }}</template>
          </dd>
          <dt>{{ t('devicesActivity') }}</dt>
          <dd>
            <AdminDateTime
              v-if="selected.lastSeenAt"
              :value="selected.lastSeenAt"
            />
            <template v-else>{{ t('unknown') }}</template>
          </dd>
          <dt>{{ t('devicesAddress') }}</dt>
          <dd class="device-address">
            <AdminCopyableId
              v-if="selected.systemAddress"
              :key="selected.systemAddress"
              :value="selected.systemAddress"
              :copy-label="t('devicesCopy')"
              :copied-label="t('devicesCopied')"
            />
            <template v-else>—</template>
          </dd>
          <dt>{{ t('devicesNode') }}</dt>
          <dd>{{ selected.networkNode || '—' }}</dd>
          <dt>{{ t('status') }}</dt>
          <dd>
            <AdminStatus
              :label="status(selected)"
              :tone="statusTone(selected)"
            />
          </dd>
          <dt>{{ t('created') }}</dt>
          <dd>
            <AdminDateTime
              v-if="selected.createdAt"
              :value="selected.createdAt"
            />
            <template v-else>—</template>
          </dd>
        </dl>
      </section>
      <template v-if="selected" #footer>
        <ElButton :disabled="locked" @click="load()"
          ><AdminRefreshIcon />{{ t('refresh') }}</ElButton
        >
        <ElButton
          v-if="canRevoke"
          type="danger"
          :disabled="locked"
          @click="revoke"
          >{{
            t(
              selected.systemAddress
                ? 'devicesRelease'
                : selected.status === 'revoked'
                  ? 'devicesRetryDisconnect'
                  : 'devicesRevoke',
            )
          }}</ElButton
        >
      </template>
    </AdminDetailDrawer>

    <ActionConfirm
      :message="pending?.message"
      :busy="busy"
      @confirm="confirm"
      @cancel="!busy && (pending = undefined)"
    />
  </RuntimeModuleShell>
</template>

<style scoped>
.device-version-code {
  font-family: var(--auriga-font-mono, ui-monospace, SFMono-Regular, monospace);
  font-size: 13px;
}
.device-address :deep(code) {
  white-space: normal;
  overflow-wrap: anywhere;
}
.devices-filter-input {
  width: min(240px, 100%);
}
.devices-filter-select {
  width: 160px;
}
</style>
