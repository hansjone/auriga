<script setup lang="ts">
import { computed, inject, onMounted, ref } from 'vue';
import {
  ElButton,
  ElInput,
  ElSelect,
  ElOption,
  ElTable,
  ElTableColumn,
} from 'element-plus';
import { adminApi, type Instance } from '../admin/api';
import { ApiError } from '@auriga/shared';
import { headquartersAccessKey } from '../admin/navigation';
import { devicesApi, isField, type AdminDevice } from '../admin/devicesApi';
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
import '../admin/org-module.css';
import '../admin/management.css';

const { t, state } = useAdminI18n();
type Endpoint = AdminDevice & { instance?: Instance };
const headquartersAccess = inject(headquartersAccessKey, undefined);
const typeFilter = ref('');
const versionFilter = ref('');
const UNREPORTED_VERSION = '__unreported__';
const types = ['field', 'managed', 'system', 'client'] as const;
const typeLabel = (kind?: string) =>
  t(
    kind === 'managed'
      ? 'devicesManaged'
      : kind === 'system'
        ? 'devicesSystem'
        : kind === 'client'
          ? 'devicesClient'
          : 'devicesField',
  );
const name = (row: Endpoint) =>
  row.endpointType === 'system'
    ? t('devicesHQ')
    : row.endpointType === 'managed'
      ? (allowWorkspace() && row.instance?.name) || t('devicesManaged')
      : row.name;
const subtitle = (row: Endpoint) =>
  row.instanceId
    ? row.instanceId.slice(0, 8) + '…' + row.instanceId.slice(-6)
    : row.platform ||
      (isField(row) ? t('devicesUnknown') : typeLabel(row.endpointType));
const versionText = (row: Endpoint) => {
  const version = row.clientVersion?.trim();
  if (version) return version;
  return isField(row) ? t('devicesVersionUnreported') : '—';
};
const member = ref('');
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
  permissions,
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
      (row.endpointType ?? 'field') !== (device.endpointType ?? 'field') ||
      row.instanceId !== device.instanceId
    ) {
      throw new ApiError({
        status: 409,
        code: 'common.conflict',
        title: 'Endpoint changed',
      });
    }
    if (row.endpointType === 'managed' && row.instanceId && allowWorkspace()) {
      try {
        const instance = await adminApi.instance(row.instanceId);
        if (
          instance.id === row.instanceId &&
          instance.ownerId === row.accountId
        )
          return { ...row, instance };
      } catch {
        // Preserve network visibility when workspace details are unavailable.
      }
    }
    return row;
  },
  t,
});

function allowWorkspace(): boolean {
  return (
    permissions.value.includes('workspace.instances.read') &&
    permissions.value.includes('workspace.instances.admin')
  );
}
function operate(action: 'start' | 'stop' | 'restart') {
  const endpoint = selected.value;
  const instance = endpoint?.instance;
  if (
    !instance ||
    endpoint?.endpointType !== 'managed' ||
    !allowWorkspace() ||
    instance.phase === 'deleting'
  )
    return;
  ask({
    message: t(action === 'start' ? 'instanceConfirm' : 'devicesCloudConfirm', {
      name: instance.name + ' · ' + instance.id,
      action: t(action),
    }),
    run: async () => {
      // useManagement has just refreshed membership.
      if (!allowWorkspace())
        throw new ApiError({
          status: 403,
          code: 'common.forbidden',
          title: 'Forbidden',
        });
      await adminApi.operateInstance(instance.id, action);
      return endpoint;
    },
    success: t('accepted'),
  });
}
async function confirmAction() {
  const managed = selected.value?.endpointType === 'managed';
  await confirm();
  if (managed && notice.value) {
    const accepted = notice.value;
    page.value = 1;
    await load(true);
    if (!error.value) notice.value = accepted;
  }
}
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
const filtered = computed(() =>
  items.value.filter((row) => {
    if (typeFilter.value && (row.endpointType ?? 'field') !== typeFilter.value)
      return false;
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
const revokeNotice = computed(() =>
  selected.value?.status === 'revoked' && isField(selected.value)
    ? selected.value.systemAddress
      ? t('devicesRetainedHint')
      : t(disconnectPending.value ? 'devicesDisconnectPending' : 'devicesSaved')
    : notice.value,
);

function revoke() {
  const device = selected.value;
  if (device && isField(device))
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
        <ElButton :disabled="locked" @click="refresh">
          <AdminRefreshIcon />
          {{ t('refresh') }}
        </ElButton>
      </template>
    </AdminTableToolbar>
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
        <ElTableColumn :label="t('devicesType')" width="138">
          <template #default="{ row }">{{
            typeLabel(row.endpointType)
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

    <p v-if="detailError" class="org-error" role="alert">{{ detailError }}</p>
    <p v-if="revokeNotice" class="org-notice" role="status">
      {{ revokeNotice }}
    </p>

    <AdminDetailDrawer
      :open="!!selected"
      :title="selected ? name(selected) : ''"
      :locked="locked"
      @close="close"
    >
      <section v-if="selected" class="details" :aria-label="t('details')">
        <p v-if="detailLoading" role="status">{{ t('loading') }}</p>
        <dl class="org-detail-dl">
          <dt>{{ t('id') }}</dt>
          <dd><AdminCopyableId :value="selected.id" compact /></dd>
          <dt>{{ t('devicesMember') }}</dt>
          <dd>
            {{ selected.memberName || '—' }}
            <AdminCopyableId :value="selected.accountId" compact />
          </dd>
          <dt>{{ t('devicesType') }}</dt>
          <dd>{{ typeLabel(selected.endpointType) }}</dd>
          <template v-if="selected.instanceId">
            <dt>{{ t('devicesInstanceId') }}</dt>
            <dd>
              <AdminCopyableId
                :value="selected.instanceId"
                :copy-label="t('devicesCopy')"
                :copied-label="t('devicesCopied')"
              />
            </dd>
          </template>
          <template
            v-if="selected.endpointType === 'managed' && allowWorkspace()"
          >
            <dt>{{ t('phase') }}</dt>
            <dd>
              {{
                selected.instance
                  ? state(selected.instance.phase)
                  : t('devicesUnavailable')
              }}
            </dd>
          </template>
          <template v-if="isField(selected)">
            <dt>{{ t('devicesPlatform') }}</dt>
            <dd>{{ selected.platform || t('devicesUnknown') }}</dd>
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
      <template v-if="selected && canWrite" #footer>
        <template
          v-if="
            selected.endpointType === 'managed' &&
            selected.instance &&
            allowWorkspace()
          "
        >
          <ElButton
            :disabled="
              locked ||
              selected.instance.desired === 'running' ||
              selected.instance.phase === 'deleting'
            "
            @click="operate('start')"
            >{{ t('start') }}</ElButton
          >
          <ElButton
            :disabled="
              locked ||
              selected.instance.desired === 'stopped' ||
              selected.instance.phase === 'deleting'
            "
            @click="operate('stop')"
            >{{ t('stop') }}</ElButton
          >
          <ElButton
            :disabled="locked || selected.instance.phase === 'deleting'"
            @click="operate('restart')"
            >{{ t('restart') }}</ElButton
          >
        </template>
        <RouterLink
          v-else-if="selected.endpointType === 'system' && headquartersAccess"
          to="/runtime/headquarters"
          >{{ t('navHeadquarters') }}</RouterLink
        >
        <ElButton
          v-else-if="isField(selected)"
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
      @confirm="confirmAction"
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
