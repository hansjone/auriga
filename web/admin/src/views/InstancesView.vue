<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import {
  ElButton,
  ElInput,
  ElTable,
  ElTableColumn,
  ElTooltip,
} from 'element-plus';
import { adminApi, INSTANCE_PAGE_SIZE, type Instance } from '../admin/api';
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
import '../admin/org-module.css';
import '../admin/management.css';

const { t, state } = useAdminI18n();
const query = ref('');
const ownerNames = reactive<Record<string, string>>({});
const {
  items,
  total,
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
  history,
  nextCursor,
  load,
  select,
  close,
  ask,
  confirm,
  next,
  previous,
} = useManagement<Instance>({
  read: 'workspace.instances.read',
  write: 'workspace.instances.admin',
  list: adminApi.instances,
  detail: (instance, writable) =>
    writable ? adminApi.instance(instance.id) : Promise.resolve(instance),
  t,
});

const asyncState = computed(() => {
  if (loading.value && !items.value.length) return 'loading';
  if (error.value && !items.value.length)
    return error.value === t('forbidden') ? 'forbidden' : 'error';
  return 'ready';
});

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase();
  if (!q) return items.value;
  return items.value.filter((row) => {
    const owner = ownerNames[row.ownerId] || row.ownerId || '';
    return (
      row.name.toLowerCase().includes(q) ||
      row.ownerId.toLowerCase().includes(q) ||
      owner.toLowerCase().includes(q) ||
      (row.node?.name || '').toLowerCase().includes(q) ||
      row.phase.toLowerCase().includes(q)
    );
  });
});

const tableEmptyText = computed(() => {
  if (query.value.trim() && items.value.length && !filtered.value.length)
    return t('filterNoResults');
  return t('empty');
});

function phaseTone(phase: string): 'ok' | 'warn' | 'bad' | 'neutral' {
  if (phase === 'running' || phase === 'ready') return 'ok';
  if (phase === 'deleting' || phase === 'failed') return 'bad';
  if (phase === 'starting' || phase === 'stopping' || phase === 'pending')
    return 'warn';
  return 'neutral';
}

function ownerLabel(ownerId: string) {
  return ownerNames[ownerId] || '';
}

async function resolveOwners(rows: Instance[]) {
  const missing = [
    ...new Set(
      rows.map((row) => row.ownerId).filter((id) => id && !ownerNames[id]),
    ),
  ].slice(0, 40);
  await Promise.all(
    missing.map(async (id) => {
      try {
        const member = await adminApi.member(id);
        ownerNames[id] = member.displayName || member.email || member.id || id;
      } catch {
        ownerNames[id] = '';
      }
    }),
  );
}

watch(
  items,
  (rows) => {
    void resolveOwners(rows);
  },
  { immediate: true },
);

onMounted(() => void load());

function operate(action: 'start' | 'stop' | 'restart') {
  const instance = selected.value;
  if (instance)
    ask({
      message: t('instanceConfirm', { name: instance.name, action: t(action) }),
      run: () => adminApi.operateInstance(instance.id, action),
      success: t('accepted'),
    });
}
function toggleAlwaysOn() {
  const instance = selected.value;
  if (instance)
    ask({
      message: t('alwaysOnConfirm', {
        name: instance.name,
        value: t(instance.alwaysOn ? 'no' : 'yes'),
      }),
      run: () =>
        adminApi.updateInstance(instance, { alwaysOn: !instance.alwaysOn }),
      success: t('saved'),
    });
}
</script>

<template>
  <RuntimeModuleShell>
    <AdminTableToolbar>
      <template #filters>
        <ElInput
          v-model="query"
          clearable
          :disabled="locked || asyncState !== 'ready'"
          :placeholder="t('search')"
          :aria-label="t('search')"
        />
        <ElTooltip :content="t('filterThisPage')" placement="bottom">
          <span class="org-filter-hint" tabindex="0">{{
            t('filterThisPage')
          }}</span>
        </ElTooltip>
      </template>
      <template #actions>
        <ElButton :disabled="locked" @click="load()">
          <AdminRefreshIcon />
          {{ t('refresh') }}
        </ElButton>
      </template>
    </AdminTableToolbar>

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
      @retry="load()"
    />
    <div v-else class="org-table-panel">
      <ElTable
        :data="filtered"
        :empty-text="tableEmptyText"
        class="org-data-table"
        @row-click="(row: Instance) => select(row)"
      >
        <ElTableColumn :label="t('name')" min-width="220">
          <template #default="{ row }">
            <AdminEntityCell
              kind="server"
              :name="row.name"
              :secondary="row.runtime || undefined"
            />
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('owner')" min-width="180">
          <template #default="{ row }">
            <template v-if="ownerLabel(row.ownerId)">
              {{ ownerLabel(row.ownerId) }}
            </template>
            <AdminCopyableId
              v-else
              :value="row.ownerId"
              compact
              :copy-label="t('copyId')"
              :copied-label="t('copiedId')"
            />
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('node')" min-width="140">
          <template #default="{ row }">{{ row.node?.name || '—' }}</template>
        </ElTableColumn>
        <ElTableColumn
          :label="t('phase')"
          width="130"
          class-name="org-col-nowrap"
        >
          <template #default="{ row }">
            <AdminStatus
              :label="state(row.phase)"
              :tone="phaseTone(row.phase)"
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
              @click.stop="select(row as Instance)"
              >{{ t('details') }}</ElButton
            >
          </template>
        </ElTableColumn>
      </ElTable>
      <AdminPagination
        :loading="loading"
        :can-previous="!!history.length"
        :can-next="!!nextCursor"
        :item-count="items.length"
        :page="history.length + 1"
        :total="total"
        :page-size="INSTANCE_PAGE_SIZE"
        :show-page-size="false"
        :summary="t('pageItems', { count: String(items.length) })"
        :previous-label="t('previous')"
        :next-label="t('next')"
        @previous="previous"
        @next="next"
      />
    </div>

    <p v-if="notice" class="org-notice" role="status">{{ notice }}</p>
    <p v-if="detailError" class="org-error" role="alert">{{ detailError }}</p>

    <AdminDetailDrawer
      :open="!!selected"
      :title="selected?.name ?? ''"
      :locked="locked"
      @close="close"
    >
      <section v-if="selected" class="details" :aria-label="t('details')">
        <p v-if="detailLoading" role="status">{{ t('loading') }}</p>
        <p v-if="!canWrite" class="muted">
          {{ t('readonly') }} · {{ t('projection') }}
        </p>
        <dl class="org-detail-dl">
          <dt>{{ t('owner') }}</dt>
          <dd>
            <template v-if="ownerLabel(selected.ownerId)">{{
              ownerLabel(selected.ownerId)
            }}</template>
            <AdminCopyableId
              v-else
              :value="selected.ownerId"
              compact
              :copy-label="t('copyId')"
              :copied-label="t('copiedId')"
            />
          </dd>
          <dt>{{ t('node') }}</dt>
          <dd>{{ selected.node?.name || '—' }}</dd>
          <dt>{{ t('runtime') }}</dt>
          <dd>{{ selected.runtime }}</dd>
          <dt>{{ t('version') }}</dt>
          <dd>{{ selected.dshVersion }}</dd>
          <dt>{{ t('desired') }}</dt>
          <dd>{{ state(selected.desired) }}</dd>
          <dt>{{ t('phase') }}</dt>
          <dd>
            <AdminStatus
              :label="state(selected.phase)"
              :tone="phaseTone(selected.phase)"
            />
          </dd>
          <dt>{{ t('ready') }}</dt>
          <dd>{{ t(selected.ready ? 'yes' : 'no') }}</dd>
          <dt>{{ t('generation') }}</dt>
          <dd>{{ selected.generation }} / {{ selected.observedGeneration }}</dd>
          <dt>{{ t('pendingRestart') }}</dt>
          <dd>{{ t(selected.pendingRestart ? 'yes' : 'no') }}</dd>
          <dt>{{ t('reasons') }}</dt>
          <dd>{{ selected.pendingRestartReasons?.join(', ') || '—' }}</dd>
          <dt>{{ t('alwaysOn') }}</dt>
          <dd>{{ t(selected.alwaysOn ? 'yes' : 'no') }}</dd>
          <dt>{{ t('resources') }}</dt>
          <dd>
            {{ selected.resources.cpuMillis ?? '—' }} mCPU /
            {{ selected.resources.memoryMb ?? '—' }} MiB /
            {{ selected.resources.diskGb ?? '—' }} GiB
          </dd>
          <dt>{{ t('error') }}</dt>
          <dd>
            <details v-if="selected.error">
              <summary>{{ t('technicalInfo') }}</summary>
              {{ selected.error.code }}
              {{ selected.error.message || '' }}
            </details>
            <template v-else>—</template>
          </dd>
          <dt>{{ t('lastUpdated') }}</dt>
          <dd>{{ selected.updatedAt }}</dd>
        </dl>
        <details class="org-tech-details">
          <summary>{{ t('technicalInfo') }}</summary>
          <AdminCopyableId
            :value="selected.id"
            compact
            :copy-label="t('copyId')"
            :copied-label="t('copiedId')"
          />
        </details>
      </section>
      <template v-if="selected && canWrite" #footer>
        <div class="actions">
          <ElButton
            :disabled="
              locked ||
              selected.desired === 'running' ||
              selected.phase === 'deleting'
            "
            @click="operate('start')"
            >{{ t('start') }}</ElButton
          >
          <ElButton
            :disabled="
              locked ||
              selected.desired === 'stopped' ||
              selected.phase === 'deleting'
            "
            @click="operate('stop')"
            >{{ t('stop') }}</ElButton
          >
          <ElButton
            :disabled="locked || selected.phase === 'deleting'"
            @click="operate('restart')"
            >{{ t('restart') }}</ElButton
          >
          <ElButton
            :disabled="locked || selected.phase === 'deleting'"
            @click="toggleAlwaysOn"
            >{{ t('alwaysOn') }}:
            {{ t(selected.alwaysOn ? 'no' : 'yes') }}</ElButton
          >
        </div>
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
