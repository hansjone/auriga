<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import {
  ElButton,
  ElInput,
  ElSelect,
  ElOption,
  ElTable,
  ElTableColumn,
} from 'element-plus';
import { devicesApi, type AdminDevice } from '../admin/devicesApi';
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

const { t } = useAdminI18n();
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
  load,
  select,
  close,
  ask,
  confirm,
} = useManagement<AdminDevice>({
  read: 'iam.network.manage',
  write: 'iam.network.manage',
  list: async () => {
    const result = await devicesApi.list(member.value, online.value);
    const rank = (d: AdminDevice) =>
      d.online === 'online'
        ? 0
        : d.status === 'revoked' && !d.systemAddress
          ? 2
          : 1;
    return { items: [...result.items].sort((a, b) => rank(a) - rank(b)) };
  },
  detail: (device) => devicesApi.get(device.id),
  t,
});

const asyncState = computed(() => {
  if (loading.value && !items.value.length) return 'loading';
  if (error.value && !items.value.length)
    return error.value === t('forbidden') ? 'forbidden' : 'error';
  return 'ready';
});

const paged = computed(() => {
  const start = (page.value - 1) * pageSize.value;
  return items.value.slice(start, start + pageSize.value);
});

const pageCount = computed(() =>
  Math.max(1, Math.ceil(items.value.length / pageSize.value) || 1),
);

function onPageSize(size: number) {
  pageSize.value = size;
  page.value = 1;
}

const status = (d: AdminDevice) =>
  t(
    d.status !== 'revoked'
      ? 'devicesActive'
      : d.systemAddress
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
  selected.value?.status === 'revoked'
    ? selected.value.systemAddress
      ? t('devicesRetainedHint')
      : t(disconnectPending.value ? 'devicesDisconnectPending' : 'devicesSaved')
    : notice.value,
);

function revoke() {
  const device = selected.value;
  if (device)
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
              kind="invite"
              :name="row.name"
              :secondary="
                [row.platform, row.clientVersion].filter(Boolean).join(' · ') ||
                t('devicesUnknown')
              "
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
        <ElTableColumn :label="t('devicesMode')" width="138">
          <template #default="{ row }">{{ mode(row as AdminDevice) }}</template>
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
        :total="items.length"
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
      :title="selected?.name ?? ''"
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
          <dt>{{ t('devicesPlatform') }}</dt>
          <dd>{{ selected.platform || t('devicesUnknown') }}</dd>
          <dt>{{ t('devicesVersion') }}</dt>
          <dd>{{ selected.clientVersion || t('devicesUnknown') }}</dd>
          <dt>{{ t('devicesMode') }}</dt>
          <dd>{{ mode(selected) }}</dd>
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
        <ElButton type="danger" :disabled="locked" @click="revoke">{{
          t(
            selected.systemAddress
              ? 'devicesRelease'
              : selected.status === 'revoked'
                ? 'devicesRetryDisconnect'
                : 'devicesRevoke',
          )
        }}</ElButton>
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
