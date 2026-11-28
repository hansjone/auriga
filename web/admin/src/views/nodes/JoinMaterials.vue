<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import {
  ElButton,
  ElInput,
  ElInputNumber,
  ElTable,
  ElTableColumn,
} from 'element-plus';
import { isApiError } from '@auriga/shared';
import { adminApi } from '../../admin/api';
import {
  nodesApi,
  type JoinToken,
  type JoinMaterial,
} from '../../admin/nodesApi';
import ActionConfirm from '../../admin/ActionConfirm.vue';
import AdminFormDialog from '../../admin/ui/AdminFormDialog.vue';
import AdminDetailDrawer from '../../admin/ui/AdminDetailDrawer.vue';
import AdminCopyableId from '../../admin/ui/AdminCopyableId.vue';
import AdminDateTime from '../../admin/ui/AdminDateTime.vue';
import AdminEmptyState from '../../admin/ui/AdminEmptyState.vue';
import AdminTableToolbar from '../../admin/ui/AdminTableToolbar.vue';
import AdminRefreshIcon from '../../admin/ui/AdminRefreshIcon.vue';
import { useNodesI18n } from './messages';
import { nodeProgress } from './state';
import '../../admin/org-module.css';

const props = defineProps<{
  canWrite: boolean;
  refreshKey: number;
  locked?: boolean;
  /** Create enrollment material dialog. */
  createOpen: boolean;
  /** Manage unused tokens drawer. */
  tokensOpen: boolean;
}>();
const emit = defineEmits<{
  'update:createOpen': [value: boolean];
  'update:tokensOpen': [value: boolean];
}>();

const { t, failure } = useNodesI18n();
const tokens = shallowRef<JoinToken[]>([]);
const material = shallowRef<JoinMaterial>();
const pending = shallowRef<JoinToken>();
const name = ref('');
const ttl = ref(60);
const busy = ref(false);
const loading = ref(false);
const error = ref('');
const notice = ref('');
const denied = ref(false);
const enabled = computed(() => props.canWrite && !denied.value);
const formLocked = computed(
  () => !!props.locked || busy.value || !!pending.value,
);
let alive = true;
let epoch = 0;
let listVersion = 0;

function clear() {
  material.value = undefined;
  notice.value = '';
}
function closeCreate() {
  if (formLocked.value && material.value) return;
  clear();
  name.value = '';
  emit('update:createOpen', false);
}
function closeTokens() {
  if (formLocked.value && pending.value) return;
  emit('update:tokensOpen', false);
}
function reject(e: unknown) {
  error.value = failure(e);
  if (isApiError(e) && (e.status === 401 || e.status === 403)) {
    denied.value = true;
    clear();
    tokens.value = [];
    pending.value = undefined;
    emit('update:createOpen', false);
    emit('update:tokensOpen', false);
  }
}
async function load() {
  if (!enabled.value || busy.value || pending.value) return;
  const version = ++listVersion;
  const generation = epoch;
  loading.value = true;
  error.value = '';
  try {
    const result = await nodesApi.tokens();
    if (alive && generation === epoch && version === listVersion) {
      tokens.value = result.items.map(
        ({ id, name, expiresAt, createdBy, createdAt }) => ({
          id,
          name,
          expiresAt,
          createdBy,
          createdAt,
        }),
      );
    }
  } catch (e) {
    if (alive && generation === epoch && version === listVersion) {
      tokens.value = [];
      reject(e);
    }
  } finally {
    if (alive && generation === epoch && version === listVersion)
      loading.value = false;
  }
}
async function authorized() {
  const membership = await adminApi.membership();
  if (!alive || !enabled.value) return false;
  if (!membership.permissions.includes('workspace.nodes.admin')) {
    denied.value = true;
    clear();
    tokens.value = [];
    pending.value = undefined;
    error.value = t('forbidden');
    emit('update:createOpen', false);
    emit('update:tokensOpen', false);
    return false;
  }
  return true;
}
async function create() {
  if (
    formLocked.value ||
    !enabled.value ||
    material.value ||
    !Number.isInteger(ttl.value) ||
    ttl.value < 5 ||
    ttl.value > 1440 ||
    name.value.length > 64
  )
    return;
  const generation = epoch;
  busy.value = true;
  error.value = '';
  notice.value = '';
  let created = false;
  try {
    if (!(await authorized()) || generation !== epoch) return;
    const result = await nodesApi.create({
      name: name.value.trim() || undefined,
      ttlMinutes: ttl.value,
    });
    if (alive && generation === epoch && enabled.value) {
      material.value = result;
      created = true;
    }
  } catch (e) {
    if (alive && generation === epoch) reject(e);
  } finally {
    if (alive && generation === epoch) {
      busy.value = false;
      if (created) void load();
    }
  }
}
async function revoke() {
  const target = pending.value;
  if (!target || busy.value || !enabled.value) return;
  const generation = epoch;
  busy.value = true;
  error.value = '';
  try {
    if (!(await authorized()) || generation !== epoch) return;
    await nodesApi.revokeToken(target.id);
    if (alive && generation === epoch) {
      if (material.value?.id === target.id) clear();
      tokens.value = tokens.value.filter((token) => token.id !== target.id);
    }
  } catch (e) {
    if (alive && generation === epoch) reject(e);
  } finally {
    if (alive && generation === epoch) {
      busy.value = false;
      pending.value = undefined;
    }
  }
}
async function copy() {
  const current = material.value;
  if (!current) return;
  try {
    await globalThis.navigator.clipboard.writeText(current.command);
    if (alive && material.value === current) notice.value = t('copied');
  } catch {
    if (alive && material.value === current) notice.value = t('copyFailed');
  }
}
watch(
  () => props.canWrite,
  (value) => {
    ++epoch;
    ++listVersion;
    clear();
    tokens.value = [];
    pending.value = undefined;
    busy.value = false;
    loading.value = false;
    denied.value = false;
    if (!value) {
      emit('update:createOpen', false);
      emit('update:tokensOpen', false);
    }
  },
  { immediate: true },
);
watch(
  () => props.refreshKey,
  () => {
    if (props.createOpen || props.tokensOpen) void load();
  },
);
watch(
  () => [props.createOpen, props.tokensOpen] as const,
  ([createOpen, tokensOpen]) => {
    if ((createOpen || tokensOpen) && enabled.value) void load();
    if (!createOpen) clear();
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  alive = false;
  ++epoch;
  ++listVersion;
  clear();
});
</script>
<template>
  <AdminFormDialog
    :open="createOpen && canWrite"
    :title="t('materials')"
    width="min(560px, 94vw)"
    :locked="formLocked && !!material"
    @close="closeCreate"
  >
    <form class="join-form" @submit.prevent="create">
      <p class="join-form__intro">{{ t('materialsIntro') }}</p>
      <div class="join-form__field">
        <label class="join-form__label" for="join-name">{{ t('name') }}</label>
        <ElInput
          id="join-name"
          v-model="name"
          maxlength="64"
          :disabled="formLocked || !enabled || !!material"
          :aria-label="t('name')"
        />
        <p class="join-form__hint">{{ t('nameHint') }}</p>
      </div>
      <div class="join-form__field">
        <label class="join-form__label" for="join-ttl">{{ t('ttl') }}</label>
        <ElInputNumber
          id="join-ttl"
          v-model="ttl"
          :min="5"
          :max="1440"
          :precision="0"
          :disabled="formLocked || !enabled || !!material"
          :aria-label="t('ttl')"
        />
        <p class="join-form__hint">{{ t('ttlHint') }}</p>
      </div>
      <p v-if="error" role="alert">{{ error }}</p>
      <p v-if="notice" role="status">{{ notice }}</p>
      <section v-if="material" class="join-material" :aria-label="t('once')">
        <p>{{ t('once') }}</p>
        <dl class="join-material__dl">
          <div>
            <dt>{{ t('token') }}</dt>
            <dd>
              <code>{{ material.token }}</code>
            </dd>
          </div>
          <div>
            <dt>{{ t('command') }}</dt>
            <dd>
              <code>{{ material.command }}</code>
            </dd>
          </div>
          <div>
            <dt>{{ t('ca') }}</dt>
            <dd>
              <code>{{ material.caSha256 }}</code>
            </dd>
          </div>
        </dl>
      </section>
    </form>
    <template #footer>
      <ElButton :disabled="formLocked && !!material" @click="closeCreate">{{
        material ? t('close') : t('cancel')
      }}</ElButton>
      <ElButton v-if="material" @click="copy">{{ t('copy') }}</ElButton>
      <ElButton v-if="material" @click="clear">{{ t('clear') }}</ElButton>
      <ElButton
        v-if="!material"
        type="primary"
        :disabled="formLocked || !enabled"
        @click="create"
        >{{ t('create') }}</ElButton
      >
    </template>
  </AdminFormDialog>

  <AdminDetailDrawer
    :open="tokensOpen && canWrite"
    :title="t('token')"
    :locked="formLocked && !!pending"
    @close="closeTokens"
  >
    <p class="join-form__hint">{{ t('unused') }}</p>
    <p class="join-form__hint">{{ t('progress') }}</p>
    <AdminTableToolbar>
      <template #actions>
        <ElButton :disabled="formLocked || loading" @click="load">
          <AdminRefreshIcon />
          {{ t('refresh') }}
        </ElButton>
      </template>
    </AdminTableToolbar>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="loading" role="status">{{ t('waiting') }}…</p>
    <AdminEmptyState v-else-if="!tokens.length" :message="t('empty')" />
    <ElTable v-else :data="tokens" class="org-data-table">
      <ElTableColumn :label="t('name')" min-width="160">
        <template #default="{ row }">
          {{ row.name || '—' }}
          <AdminCopyableId :value="row.id" compact />
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('waiting')" width="120">
        <template #default>{{ t(nodeProgress()) }}</template>
      </ElTableColumn>
      <ElTableColumn :label="t('expires')" min-width="160">
        <template #default="{ row }">
          <AdminDateTime :value="row.expiresAt" />
        </template>
      </ElTableColumn>
      <ElTableColumn width="100" class-name="org-col-actions">
        <template #default="{ row }">
          <ElButton
            link
            type="danger"
            :disabled="formLocked || !enabled"
            @click="pending = row as JoinToken"
            >{{ t('revoke') }}</ElButton
          >
        </template>
      </ElTableColumn>
    </ElTable>
  </AdminDetailDrawer>

  <ActionConfirm
    :message="pending ? t('confirmRevoke') : undefined"
    :busy="busy"
    @confirm="revoke"
    @cancel="!busy && (pending = undefined)"
  />
</template>

<style scoped>
.join-form {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.join-form__intro {
  margin: 0;
  font-size: 13px;
  color: var(--auriga-text-secondary, var(--auriga-muted));
  line-height: 1.5;
}
.join-form__field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.join-form__label {
  margin: 0;
  font-size: 13px;
  color: var(--auriga-text-secondary, var(--auriga-muted));
}
.join-form__hint {
  margin: 0;
  font-size: 12px;
  color: var(--auriga-muted);
  line-height: 1.4;
}
.join-material__dl {
  display: grid;
  gap: 10px;
  margin: 8px 0 0;
}
.join-material__dl dt {
  font-size: 12px;
  color: var(--auriga-muted);
}
.join-material__dl dd {
  margin: 2px 0 0;
}
.join-material__dl code {
  overflow-wrap: anywhere;
  font-size: 12px;
}
</style>
