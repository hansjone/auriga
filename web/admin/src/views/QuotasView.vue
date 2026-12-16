<script setup lang="ts">
import {
  computed,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  shallowRef,
  watch,
} from 'vue';
import {
  ElButton,
  ElSelect,
  ElInput,
  ElForm,
  ElTable,
  ElTableColumn,
} from 'element-plus';
import { ApiError, isApiError } from '@auriga/shared';
import { orgApi } from '../api';
import { adminApi } from '../admin/api';
import { orgAdminApi } from '../admin/orgApi';
import { quotaApi, type Quota, type QuotaTarget } from '../admin/quotaApi';
import {
  quotaFields,
  fromQuota,
  toQuota,
  validateDraft,
  clearedFields,
  preserveUnknownQuota,
  unsafeQuotaFields,
  type QuotaField,
} from '../admin/quotaForm';
import { useCursorList } from '../admin/useCursorList';
import { useOrgActions, orgError } from '../admin/useOrgActions';
import { useAdminI18n } from '../admin/messages';
import ActionConfirm from '../admin/ActionConfirm.vue';
import OrgModuleShell from '../admin/ui/OrgModuleShell.vue';
import AdminTableToolbar from '../admin/ui/AdminTableToolbar.vue';
import AdminRefreshIcon from '../admin/ui/AdminRefreshIcon.vue';
import AdminPagination from '../admin/ui/AdminPagination.vue';
import AdminStatus from '../admin/ui/AdminStatus.vue';

const { t } = useAdminI18n();
const access = useOrgActions('org.quotas.read', 'org.quotas.write', t);
const { permissions, canRead, canWrite, busy, pending, locked, error, notice } =
  access;
const scope = ref<QuotaTarget['scope']>('default');
const selectedId = ref('');
const search = ref('');
const layer = shallowRef<Quota>();
const effective = shallowRef<Quota>();
const absent = ref(false);
const loading = ref(false);
const draft = reactive(fromQuota({}));
let version = 0;
const scopeOptions = computed(() =>
  ['default', 'group', 'member'].map((value) => ({
    value,
    label: t(
      value === 'default'
        ? 'defaultQuota'
        : value === 'group'
          ? 'groupQuota'
          : 'memberQuota',
    ),
  })),
);
const candidatePermission = computed(
  () =>
    scope.value === 'default' ||
    permissions.value.includes(
      scope.value === 'group' ? 'org.groups.read' : 'org.members.read',
    ),
);
function forbidden() {
  return new ApiError({
    status: 403,
    code: 'common.forbidden',
    title: t('forbidden'),
  });
}
function ensureTargetPermission(target: QuotaTarget) {
  if (
    target.scope !== 'default' &&
    !permissions.value.includes(
      target.scope === 'group' ? 'org.groups.read' : 'org.members.read',
    )
  )
    throw forbidden();
}
async function verifyTarget(target: QuotaTarget) {
  ensureTargetPermission(target);
  if (target.scope === 'group') await orgAdminApi.group(target.id);
  if (target.scope === 'member') await adminApi.member(target.id);
}
const candidates = useCursorList<{ id: string; label: string }>(
  async (cursor) => {
    if (!(await access.authorize())) return { items: [] };
    if (!candidatePermission.value) return { items: [] };
    if (scope.value === 'group')
      return {
        items: (await orgAdminApi.groups()).items.map((group) => ({
          id: group.id,
          label: group.name,
        })),
      };
    if (scope.value === 'member') {
      const result = await orgApi.listMembers({
        q: search.value.trim() || undefined,
        limit: 50,
        cursor,
      });
      return {
        ...result,
        items: result.items.map((member) => ({
          id: member.id,
          label: `${member.displayName} (${member.email || member.id})`,
        })),
      };
    }
    return { items: [] };
  },
  (e) => {
    if (isApiError(e) && (e.status === 401 || e.status === 403)) {
      error.value = orgError(e, t);
      permissions.value = [];
    }
    return orgError(e, t);
  },
);
const {
  items,
  loading: candidatesLoading,
  error: candidatesError,
  history,
  nextCursor,
} = candidates;
const target = computed<QuotaTarget | undefined>(() =>
  scope.value === 'default'
    ? { scope: 'default' }
    : items.value.some((item) => item.id === selectedId.value)
      ? { scope: scope.value, id: selectedId.value }
      : undefined,
);
const targetName = computed(() =>
  scope.value === 'default'
    ? t('defaultQuota')
    : items.value.find((item) => item.id === selectedId.value)?.label || '',
);
const targetOptions = computed(() =>
  items.value.map((item) => ({ value: item.id, label: item.label })),
);
const unsafeFields = computed(() => unsafeQuotaFields(layer.value));
const readonly = computed(
  () =>
    !canWrite.value ||
    loading.value ||
    locked.value ||
    !layer.value ||
    !!unsafeFields.value.length,
);
function clearData() {
  ++version;
  layer.value = undefined;
  effective.value = undefined;
  absent.value = false;
  loading.value = false;
  Object.assign(draft, fromQuota({}));
}
function clearAll() {
  clearData();
  candidates.clear(true);
  selectedId.value = '';
}
watch(canRead, (allowed) => {
  if (!allowed) clearAll();
});
watch(candidatePermission, (allowed) => {
  if (!allowed) clearAll();
});
onBeforeUnmount(clearAll);
watch(selectedId, () => {
  clearData();
  if (scope.value !== 'default' && selectedId.value && target.value) {
    error.value = '';
    notice.value = '';
    void readCurrent();
  }
});
watch(scope, () => {
  clearAll();
  search.value = '';
  error.value = '';
  notice.value = '';
  if (scope.value === 'default') void readCurrent();
  else void loadCandidates();
});
watch(search, () => {
  if (scope.value === 'member') {
    clearAll();
    error.value = '';
    notice.value = '';
  }
});
onMounted(() => void readCurrent());

async function readCurrent() {
  const selected = target.value;
  if (!selected) return false;
  clearData();
  const request = version;
  loading.value = true;
  error.value = '';
  const current = () => access.isAlive() && version === request;
  try {
    if (!(await access.authorize()) || !current()) return false;
    await verifyTarget(selected);
    if (!current()) return false;
    let result: Quota;
    let missing = false;
    try {
      result = await quotaApi.get(selected);
    } catch (e) {
      if (!current()) return false;
      // Only the existing org quota-row absence is normal, and only after target revalidation.
      if (
        selected.scope === 'default' ||
        !isApiError(e) ||
        e.status !== 404 ||
        e.problem.code !== 'org.not_found'
      )
        throw e;
      await verifyTarget(selected);
      if (!current()) return false;
      result = {};
      missing = true;
    }
    if (!current()) return false;
    const resolved =
      selected.scope === 'member'
        ? await quotaApi.effective(selected.id)
        : undefined;
    if (!current()) return false;
    layer.value = result;
    effective.value = resolved;
    absent.value = missing;
    Object.assign(draft, fromQuota(result));
    return true;
  } catch (e) {
    if (current()) {
      error.value = orgError(e, t);
      if (isApiError(e) && (e.status === 401 || e.status === 403)) {
        permissions.value = [];
        clearAll();
      }
    }
    return false;
  } finally {
    if (current()) loading.value = false;
  }
}
async function loadCandidates() {
  if (locked.value || loading.value || candidatesLoading.value) return;
  clearData();
  selectedId.value = '';
  candidates.clear();
  await candidates.load();
}
function modes(field: QuotaField) {
  return [
    { value: 'unset', label: t('layerUnset') },
    { value: 'value', label: t('quotaValue') },
    ...(field.nullable ? [{ value: 'unlimited', label: t('unlimited') }] : []),
  ];
}
const booleanModes = computed(() => [
  { value: 'unset', label: t('layerUnset') },
  { value: 'allow', label: t('allow') },
  { value: 'deny', label: t('deny') },
]);
function save() {
  const selected = target.value;
  if (!selected || readonly.value || !layer.value) return;
  const invalid = validateDraft(draft);
  if (invalid) {
    error.value = t('invalidQuota', { field: t(`fields.${invalid}`) });
    return;
  }
  const body = preserveUnknownQuota(layer.value, toQuota(draft));
  const removed =
    clearedFields(layer.value, body)
      .map((field) => t(`fields.${field}`))
      .join(', ') || t('noneCleared');
  access.ask(
    t('replaceQuota', { target: targetName.value, fields: removed }),
    async () => {
      await verifyTarget(selected);
      if (!access.isAlive()) return;
      await quotaApi.put(selected, body);
      if (!access.isAlive()) return;
      notice.value = t('quotaSaved');
      if (!(await readCurrent()) && access.isAlive()) {
        notice.value = '';
        error.value = `${t('quotaRefreshFailed')} ${error.value}`;
      }
    },
  );
}
function remove() {
  const selected = target.value;
  if (
    !selected ||
    selected.scope === 'default' ||
    readonly.value ||
    absent.value
  )
    return;
  access.ask(
    t('deleteQuotaConfirm', { target: targetName.value }),
    async () => {
      await verifyTarget(selected);
      if (!access.isAlive()) return;
      await quotaApi.delete(selected);
      if (!access.isAlive()) return;
      notice.value = t('quotaDeleted');
      if (!(await readCurrent()) && access.isAlive()) {
        notice.value = '';
        error.value = `${t('quotaRefreshFailed')} ${error.value}`;
      }
    },
  );
}
function effectiveValue(field: QuotaField) {
  const section = effective.value?.[field.section];
  const value = section?.[field.id as keyof typeof section];
  if (typeof value === 'number' && !Number.isSafeInteger(value))
    return t('unsafeEffective');
  return value === undefined
    ? t('effectiveUnknown')
    : value === null
      ? t('unlimited')
      : String(value);
}
</script>
<template>
  <OrgModuleShell>
    <p class="org-muted" style="margin: 0 0 12px">{{ t('quotaSemantics') }}</p>
    <AdminTableToolbar>
      <template #filters>
        <ElSelect
          v-model="scope"
          :aria-label="t('quotaScope')"
          :options="scopeOptions"
          :disabled="locked"
          style="width: 180px"
        />
        <template v-if="scope !== 'default' && canRead && candidatePermission">
          <ElInput
            v-if="scope === 'member'"
            v-model="search"
            clearable
            :aria-label="t('quotaSearch')"
            :placeholder="t('quotaSearch')"
            style="max-width: 220px"
          />
          <ElButton
            :disabled="locked || loading || candidatesLoading"
            @click="loadCandidates"
            >{{ t('loadCandidates') }}</ElButton
          >
          <ElSelect
            v-model="selectedId"
            :aria-label="t('quotaTarget')"
            :placeholder="t('quotaTarget')"
            :no-data-text="t('empty')"
            :options="targetOptions"
            :disabled="locked || candidatesLoading || !!candidatesError"
            style="min-width: 220px"
          />
        </template>
      </template>
      <template #actions>
        <ElButton :disabled="locked || loading || !target" @click="readCurrent">
          <AdminRefreshIcon />
          {{ t('refresh') }}
        </ElButton>
      </template>
    </AdminTableToolbar>
    <p
      v-if="scope !== 'default' && canRead && !candidatePermission"
      class="org-muted"
    >
      {{ t('candidatePermission') }}
    </p>
    <p v-if="candidatesLoading" role="status">{{ t('loading') }}</p>
    <p v-if="candidatesError" role="alert" class="org-error">
      {{ candidatesError }}
    </p>
    <AdminPagination
      v-if="scope === 'member' && canRead && candidatePermission"
      :loading="locked || candidatesLoading"
      :can-previous="!!history.length"
      :can-next="!!nextCursor"
      :total="candidates.total.value"
      :page="history.length + 1"
      :page-size="50"
      :show-page-size="false"
      :item-count="items.length"
      :summary="t('pageItems', { count: String(items.length) })"
      :previous-label="t('previous')"
      :next-label="t('next')"
      @previous="
        selectedId = '';
        candidates.previous();
      "
      @next="
        selectedId = '';
        candidates.next();
      "
    />
    <p v-if="error" role="alert" class="org-error">{{ error }}</p>
    <p v-if="notice" role="status" class="org-notice">{{ notice }}</p>
    <p v-if="loading" role="status">{{ t('loading') }}</p>

    <section v-if="layer && canRead" class="details">
      <div
        style="
          display: flex;
          align-items: center;
          gap: 10px;
          flex-wrap: wrap;
          margin-bottom: 12px;
        "
      >
        <h2 class="org-module__section-title" style="margin: 0">
          {{ t('currentLayer') }} · {{ targetName }}
        </h2>
        <AdminStatus v-if="absent" :label="t('layerAbsent')" tone="warn" />
        <AdminStatus v-if="!canWrite" :label="t('readonly')" tone="neutral" />
      </div>
      <p v-if="unsafeFields.length" class="org-error" role="alert">
        {{ t('unsafeQuota', { fields: unsafeFields.join(', ') }) }}
      </p>
      <ElForm class="quota-matrix" :disabled="readonly" @submit.prevent="save">
        <div class="quota-matrix__table">
          <ElTable
            :data="[...quotaFields]"
            class="org-data-table quota-matrix-table"
            :empty-text="t('empty')"
          >
            <ElTableColumn :label="t('quotaResource')" min-width="180">
              <template #default="{ row }">
                {{ t(`fields.${row.id}`) }}
                <span class="org-muted">({{ t(`units.${row.unit}`) }})</span>
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('quotaMode')" width="240">
              <template #default="{ row }">
                <ElSelect
                  v-model="draft[row.id as QuotaField['id']].mode"
                  :aria-label="`${t(`fields.${row.id}`)} ${t('quotaScope')}`"
                  :options="modes(row as QuotaField)"
                  teleported
                />
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('quotaLimit')" min-width="160">
              <template #default="{ row }">
                <ElInput
                  v-if="draft[row.id as QuotaField['id']].mode === 'value'"
                  v-model="draft[row.id as QuotaField['id']].value"
                  class="quota-matrix__value"
                  inputmode="numeric"
                  :aria-label="t(`fields.${row.id}`)"
                  :placeholder="t('numericHint', { min: String(row.minimum) })"
                />
                <span v-else class="org-muted">—</span>
              </template>
            </ElTableColumn>
          </ElTable>
          <ElTable
            :data="[{ id: 'alwaysOnAllowed' }]"
            class="org-data-table quota-matrix-table quota-matrix-table--tail"
            :show-header="false"
          >
            <ElTableColumn min-width="180">
              <template #default>{{ t('fields.alwaysOnAllowed') }}</template>
            </ElTableColumn>
            <ElTableColumn width="240">
              <template #default>
                <ElSelect
                  v-model="draft.alwaysOnAllowed"
                  :aria-label="t('fields.alwaysOnAllowed')"
                  :options="booleanModes"
                  teleported
                />
              </template>
            </ElTableColumn>
            <ElTableColumn min-width="160">
              <template #default><span class="org-muted">—</span></template>
            </ElTableColumn>
          </ElTable>
        </div>
        <div class="quota-matrix__actions">
          <ElButton
            v-if="canWrite && scope !== 'default'"
            type="danger"
            plain
            :disabled="readonly || absent"
            @click="remove"
            >{{ t('deleteQuota') }}</ElButton
          >
          <ElButton
            v-if="canWrite"
            native-type="submit"
            type="primary"
            :disabled="readonly"
            >{{ t('saveQuota') }}</ElButton
          >
        </div>
      </ElForm>
      <p class="org-muted" style="margin-top: 12px">{{ t('quotaImpact') }}</p>
    </section>

    <section
      v-if="effective && canRead"
      class="details"
      style="margin-top: 24px"
    >
      <h2 class="org-module__section-title">{{ t('effectiveQuota') }}</h2>
      <p class="org-muted">{{ t('effectiveOrder') }}</p>
      <dl class="admin-facts">
        <template v-for="field in quotaFields" :key="field.id">
          <dt>
            {{ t(`fields.${field.id}`) }} ({{ t(`units.${field.unit}`) }})
          </dt>
          <dd>{{ effectiveValue(field) }}</dd>
        </template>
        <dt>{{ t('fields.alwaysOnAllowed') }}</dt>
        <dd>
          {{
            effective.instance?.alwaysOnAllowed === undefined
              ? t('effectiveUnknown')
              : t(effective.instance.alwaysOnAllowed ? 'allow' : 'deny')
          }}
        </dd>
      </dl>
    </section>

    <ActionConfirm
      :message="pending?.message"
      :busy="busy"
      @confirm="access.confirm"
      @cancel="!busy && (pending = undefined)"
    />
  </OrgModuleShell>
</template>
<style scoped>
.quota-field {
  display: flex;
  flex-wrap: wrap;
  width: 100%;
  gap: 0.75rem;
}
</style>
