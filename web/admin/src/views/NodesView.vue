<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, watch } from 'vue';
import { ApiError, isApiError } from '@auriga/shared';
import {
  ElButton,
  ElTable,
  ElTableColumn,
  ElInput,
  ElSwitch,
  ElForm,
  ElFormItem,
} from 'element-plus';
import { adminApi, type Node } from '../admin/api';
import { useManagement } from '../admin/useManagement';
import { useAdminI18n } from '../admin/messages';
import ActionConfirm from '../admin/ActionConfirm.vue';
import JoinMaterials from './nodes/JoinMaterials.vue';
import NodeDiagnostics from './nodes/NodeDiagnostics.vue';
import { nodesApi } from '../admin/nodesApi';
import { retirementBlock, nodeProgress } from './nodes/state';
import { useNodesI18n } from './nodes/messages';
import RuntimeModuleShell from '../admin/ui/RuntimeModuleShell.vue';
import AdminTableToolbar from '../admin/ui/AdminTableToolbar.vue';
import AdminRefreshIcon from '../admin/ui/AdminRefreshIcon.vue';
import AdminPagination from '../admin/ui/AdminPagination.vue';
import AdminDetailDrawer from '../admin/ui/AdminDetailDrawer.vue';
import AdminStatus from '../admin/ui/AdminStatus.vue';
import AdminAsyncState from '../admin/ui/AdminAsyncState.vue';
import AdminEntityCell from '../admin/ui/AdminEntityCell.vue';
import AdminCopyableId from '../admin/ui/AdminCopyableId.vue';
import AdminDateTime from '../admin/ui/AdminDateTime.vue';
import '../admin/org-module.css';
import '../admin/management.css';

const { t } = useAdminI18n();
const { t: nt, failure } = useNodesI18n();
const retirementError = ref('');
const accessDenied = ref(false);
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
  canWrite: managementCanWrite,
  load,
  select,
  close,
  ask,
  confirm: confirmAction,
} = useManagement<Node>({
  read: 'workspace.nodes.read',
  write: 'workspace.nodes.admin',
  list: adminApi.nodes,
  detail: (node) => adminApi.node(node.id),
  t: (key, params) =>
    key === 'failed' && retirementError.value
      ? retirementError.value
      : t(key, params ?? {}),
});
const canWrite = computed(
  () => managementCanWrite.value && !accessDenied.value,
);
const name = ref('');
const schedulable = ref(false);
const labels = ref<{ key: string; value: string }[]>([]);
const editing = computed(() => {
  const node = selected.value;
  if (!node) return false;
  const currentLabels = Object.fromEntries(
    labels.value
      .map((label) => [label.key.trim(), label.value] as const)
      .filter(([key]) => key),
  );
  const original = node.labels || {};
  const sameLabels =
    Object.keys(currentLabels).length === Object.keys(original).length &&
    Object.entries(currentLabels).every(
      ([key, value]) => original[key] === value,
    );
  return (
    name.value.trim() !== (node.name || '') ||
    schedulable.value !== (node.schedulable ?? false) ||
    !sameLabels
  );
});
watch(
  () => selected.value?.id,
  () => {
    const node = selected.value;
    name.value = node?.name || '';
    schedulable.value = node?.schedulable ?? false;
    labels.value = Object.entries(node?.labels || {}).map(([key, value]) => ({
      key,
      value,
    }));
  },
);
const refreshKey = ref(0);
const joinOpen = ref(false);
const tokensOpen = ref(false);
const pollError = ref('');
const page = ref(1);
const pageSize = ref(20);
let alive = true;
let pollGeneration = 0;
let timer: ReturnType<typeof setTimeout> | undefined;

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

function statusTone(row: Node): 'ok' | 'warn' | 'bad' | 'neutral' {
  const progress = nodeProgress(row);
  if (progress === 'online') return 'ok';
  if (progress === 'draining') return 'warn';
  if (progress === 'offline' || progress === 'revoked') return 'bad';
  return 'neutral';
}

function forbidden() {
  return new ApiError({
    status: 403,
    code: 'common.forbidden',
    title: t('forbidden'),
  });
}
function revokeAccess() {
  accessDenied.value = true;
  joinOpen.value = false;
  tokensOpen.value = false;
  pending.value = undefined;
  selected.value = undefined;
  items.value = [];
  ++pollGeneration;
  globalThis.clearTimeout(timer);
}
async function writeNode(run: () => Promise<Node>) {
  if (!alive || !canWrite.value) throw forbidden();
  const result = await run();
  if (!alive || !canWrite.value) throw forbidden();
  return result;
}
function confirm() {
  if (canWrite.value) return confirmAction();
}
function schedule() {
  if (alive) timer = setTimeout(() => void poll(), 10_000);
}
async function poll() {
  if (locked.value || document.visibilityState === 'hidden') {
    schedule();
    return;
  }
  const generation = pollGeneration;
  const current = selected.value;
  const scrollY = globalThis.scrollY;
  const keepEdits = editing.value;
  try {
    const membership = await adminApi.membership();
    if (!alive || generation !== pollGeneration) return;
    if (
      !membership.permissions.includes('workspace.nodes.read') ||
      (canWrite.value &&
        !membership.permissions.includes('workspace.nodes.admin'))
    ) {
      throw forbidden();
    }
    const result = await adminApi.nodes();
    const detail =
      current && !keepEdits ? await adminApi.node(current.id) : undefined;
    if (!alive || generation !== pollGeneration) return;
    if (!locked.value && selected.value === current) {
      items.value = result.items;
      // Do not overwrite an in-progress edit form with polled detail.
      if (detail && !keepEdits) selected.value = detail;
      ++refreshKey.value;
    }
    schedule();
    try {
      globalThis.scrollTo?.(0, scrollY);
    } catch {
      /* jsdom may not implement scrollTo */
    }
  } catch (e) {
    if (alive && generation === pollGeneration) {
      if (isApiError(e) && (e.status === 401 || e.status === 403))
        revokeAccess();
      pollError.value = `${nt('pollFailed')} ${failure(e)}`;
    }
  }
}
async function refresh() {
  const generation = ++pollGeneration;
  globalThis.clearTimeout(timer);
  pollError.value = '';
  if ((await load()) && alive && generation === pollGeneration) {
    accessDenied.value = false;
    ++refreshKey.value;
    schedule();
  }
}
onMounted(() => void refresh());
onBeforeUnmount(() => {
  alive = false;
  ++pollGeneration;
  globalThis.clearTimeout(timer);
});
function retire() {
  const node = selected.value;
  if (!canWrite.value || !node || retirementBlock(node)) return;
  retirementError.value = '';
  ask({
    message: nt('retireConfirm', { name: node.name }),
    run: () =>
      writeNode(async () => {
        const fresh = await adminApi.node(node.id);
        if (!alive || selected.value?.id !== node.id || !canWrite.value)
          throw new Error('cancelled');
        const reason = retirementBlock(fresh);
        if (reason) {
          retirementError.value = nt(reason);
          throw new Error('node-state-changed');
        }
        await nodesApi.retire(node.id);
        return { ...fresh, status: 'revoked', schedulable: false } as Node;
      }),
    success: nt('retired'),
  });
}
function save() {
  retirementError.value = '';
  const node = selected.value;
  if (!canWrite.value || !node) return;
  const keys = labels.value.map((label) => label.key.trim());
  if (keys.some((key) => !key) || new Set(keys).size !== keys.length) {
    detailError.value = t('invalidLabels');
    return;
  }
  if (!name.value.trim() || name.value.length > 64) return;
  const body = {
    name: name.value.trim(),
    schedulable: node.status === 'draining' ? false : schedulable.value,
    labels: Object.fromEntries(
      labels.value.map((label, index) => [keys[index], label.value]),
    ),
  };
  ask({
    message: t('nodeConfirm', { name: node.name }),
    run: () => writeNode(() => adminApi.updateNode(node.id, body)),
    success: t('saved'),
  });
}
function drain() {
  retirementError.value = '';
  const node = selected.value;
  if (canWrite.value && node)
    ask({
      message: t('drainConfirm', { name: node.name }),
      run: () => writeNode(() => adminApi.drainNode(node.id)),
      success: t('accepted'),
    });
}
function onPageSize(size: number) {
  pageSize.value = size;
  page.value = 1;
}
</script>
<template>
  <RuntimeModuleShell>
    <AdminTableToolbar>
      <template #filters>
        <p class="muted org-filter-hint" style="margin: 0">
          {{ nt('polling') }}
        </p>
      </template>
      <template #actions>
        <ElButton :disabled="locked" @click="refresh()">
          <AdminRefreshIcon />
          {{ t('refresh') }}
        </ElButton>
        <ElButton
          v-if="canWrite"
          :disabled="locked"
          :aria-expanded="tokensOpen"
          @click="tokensOpen = !tokensOpen"
          >{{ t('manageJoinTokens') }}</ElButton
        >
        <ElButton
          v-if="canWrite"
          type="primary"
          :disabled="locked"
          :aria-expanded="joinOpen"
          @click="joinOpen = !joinOpen"
          >{{ nt('materials') }}</ElButton
        >
      </template>
    </AdminTableToolbar>
    <p v-if="pollError" class="org-error" role="alert">{{ pollError }}</p>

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
      @retry="refresh()"
    />
    <div v-else class="org-table-panel">
      <ElTable
        :data="paged"
        :empty-text="t('empty')"
        class="org-data-table"
        @row-click="(row: Node) => select(row)"
      >
        <ElTableColumn :label="t('name')" min-width="220">
          <template #default="{ row }">
            <AdminEntityCell
              kind="server"
              :name="row.name"
              :secondary="row.hostname || undefined"
            />
          </template>
        </ElTableColumn>
        <ElTableColumn
          :label="t('status')"
          width="120"
          class-name="org-col-nowrap"
        >
          <template #default="{ row }">
            <AdminStatus
              :label="nt(nodeProgress(row as Node))"
              :tone="statusTone(row as Node)"
            />
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('schedulable')" width="110">
          <template #default="{ row }">{{
            t(row.schedulable ? 'yes' : 'no')
          }}</template>
        </ElTableColumn>
        <ElTableColumn :label="t('agentVersion')" min-width="120">
          <template #default="{ row }">{{ row.agentVersion || '—' }}</template>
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
              @click.stop="select(row as Node)"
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

    <p v-if="detailLoading" role="status">{{ t('loading') }}</p>
    <p v-if="detailError" class="org-error" role="alert">{{ detailError }}</p>
    <p v-if="notice" class="org-notice" role="status">{{ notice }}</p>

    <AdminDetailDrawer
      :open="!!selected"
      :title="selected?.name ?? ''"
      size="720px"
      :locked="locked"
      @close="close"
    >
      <template v-if="selected" #header>
        <div class="node-drawer-head">
          <AdminEntityCell
            kind="server"
            :name="selected.name"
            :secondary="selected.hostname || undefined"
          />
          <AdminStatus
            :label="nt(nodeProgress(selected))"
            :tone="statusTone(selected)"
          />
        </div>
      </template>
      <section v-if="selected" class="details" :aria-label="t('details')">
        <p
          v-if="selected.status === 'offline' || selected.status === 'revoked'"
          class="org-notice"
          role="status"
        >
          {{ t('capacityStale') }}
        </p>
        <section class="admin-detail-section" :aria-label="t('sectionBasic')">
          <h3 class="admin-detail-section__title">{{ t('sectionBasic') }}</h3>
          <dl class="org-detail-dl org-detail-dl--dense">
            <dt>{{ t('platform') }}</dt>
            <dd>{{ selected.os || '—' }} / {{ selected.arch || '—' }}</dd>
            <dt>{{ t('drivers') }}</dt>
            <dd>{{ selected.drivers.join(', ') || '—' }}</dd>
            <dt>{{ t('agentVersion') }}</dt>
            <dd>{{ selected.agentVersion || '—' }}</dd>
            <dt>{{ t('schedulable') }}</dt>
            <dd>{{ t(selected.schedulable ? 'yes' : 'no') }}</dd>
            <dt>{{ t('lastSeen') }}</dt>
            <dd>
              <AdminDateTime
                v-if="selected.lastSeenAt"
                :value="selected.lastSeenAt"
              />
              <template v-else>—</template>
            </dd>
            <dt>{{ nt('certificate') }}</dt>
            <dd>
              <AdminDateTime
                v-if="selected.certificateExpiresAt"
                :value="selected.certificateExpiresAt"
              />
              <template v-else>—</template>
            </dd>
          </dl>
        </section>
        <section
          class="admin-detail-section"
          :aria-label="t('sectionCapacity')"
        >
          <h3 class="admin-detail-section__title">
            {{ t('sectionCapacity') }}
          </h3>
          <NodeDiagnostics
            :node="selected"
            :can-write="false"
            :locked="locked || !!pollError"
            compact
          />
        </section>
        <section class="admin-detail-section" :aria-label="t('sectionConfig')">
          <h3 class="admin-detail-section__title">{{ t('sectionConfig') }}</h3>
          <p v-if="!canWrite" class="muted">{{ t('readonly') }}</p>
          <ElForm
            label-position="top"
            class="edit-form"
            :disabled="!canWrite || locked || selected.status === 'revoked'"
            @submit.prevent="save"
          >
            <ElFormItem :label="t('name')"
              ><ElInput v-model="name" maxlength="64" :aria-label="t('name')"
            /></ElFormItem>
            <ElFormItem :label="t('schedulable')"
              ><ElSwitch
                v-model="schedulable"
                :disabled="selected.status === 'draining'"
                :aria-label="t('schedulable')"
            /></ElFormItem>
            <ElFormItem :label="t('labels')"
              ><div>
                <div
                  v-for="(label, index) in labels"
                  :key="index"
                  class="label-row"
                >
                  <ElInput
                    v-model="label.key"
                    :aria-label="t('labelKey')"
                    :placeholder="t('labelKey')"
                  />
                  <ElInput
                    v-model="label.value"
                    :aria-label="t('labelValue')"
                    :placeholder="t('labelValue')"
                  />
                  <ElButton @click="labels.splice(index, 1)">{{
                    t('remove')
                  }}</ElButton>
                </div>
                <ElButton @click="labels.push({ key: '', value: '' })">{{
                  t('addLabel')
                }}</ElButton>
              </div></ElFormItem
            >
            <ElButton
              v-if="canWrite"
              native-type="submit"
              type="primary"
              :disabled="!name.trim()"
              >{{ t('save') }}</ElButton
            >
          </ElForm>
        </section>
        <section
          v-if="canWrite"
          class="admin-detail-section"
          :aria-label="t('sectionMaintain')"
        >
          <h3 class="admin-detail-section__title">
            {{ t('sectionMaintain') }}
          </h3>
          <NodeDiagnostics
            :node="selected"
            :can-write="canWrite"
            :locked="locked || !!pollError"
            compact
            actions-only
            @retire="retire"
          />
          <div class="admin-detail-section__actions">
            <ElButton
              plain
              type="warning"
              :disabled="
                locked ||
                selected.status === 'draining' ||
                selected.status === 'revoked'
              "
              @click="drain"
              >{{ t('drain') }}</ElButton
            >
          </div>
        </section>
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
    </AdminDetailDrawer>

    <JoinMaterials
      v-if="canWrite"
      :can-write="canWrite"
      :refresh-key="refreshKey"
      :locked="locked"
      :create-open="joinOpen"
      :tokens-open="tokensOpen"
      @update:create-open="joinOpen = $event"
      @update:tokens-open="tokensOpen = $event"
    />
    <ActionConfirm
      :message="pending?.message"
      :busy="busy"
      @confirm="confirm"
      @cancel="!busy && (pending = undefined)"
    />
  </RuntimeModuleShell>
</template>
