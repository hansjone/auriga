<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { ElButton, ElTable, ElTableColumn } from 'element-plus';
import { isApiError } from '@auriga/shared';
import { adminApi } from '../../admin/api';
import { orgAdminApi } from '../../admin/orgApi';
import {
  catalogKey,
  catalogRevisionEtag,
  resourceCatalogApi as api,
} from '../../admin/resourceCatalogApi';
import { resourceOperationError } from '../../admin/resourceOperationError';
import { requestStepUp } from '../../admin/stepUp';
import ActionConfirm from '../../admin/ActionConfirm.vue';
import AdminPagination from '../../admin/ui/AdminPagination.vue';
import AdminStatus from '../../admin/ui/AdminStatus.vue';
import AdminRefreshIcon from '../../admin/ui/AdminRefreshIcon.vue';
import AdminTableToolbar from '../../admin/ui/AdminTableToolbar.vue';
import DesktopRuleDialog from './DesktopRuleDialog.vue';
import { desktopMessages } from './desktopMessages';
import {
  deactivate,
  listRules,
  modes,
  retryable,
  scopes,
  type Mode,
  type Rule,
  type RuleIssue,
  type Scope,
} from './desktopRules';

const props = defineProps<{
  member: Awaited<ReturnType<typeof adminApi.membership>>;
  disabled?: boolean;
}>();
const emit = defineEmits<{ locked: [value: boolean] }>();
const { t, locale } = useI18n({ useScope: 'local', messages: desktopMessages });
const can = (key: string) => props.member.permissions.includes(key);
const canRead = computed(() => can('org.members.read'));
const tenant = computed(() => ({
  id: props.member.tenant.id,
  name: props.member.tenant.displayName || props.member.tenant.id,
}));
const scope = ref<Scope | ''>('');
const mode = ref<Mode | ''>('');
const history = ref<(string | undefined)[]>([undefined]);
const size = ref(20);
const total = ref<number>();
const next = ref<string>();
const loading = ref(false);
const failure = ref('');
const verify = ref(false);
const operation = ref('');
const editor = ref(false);
const saving = ref(false);
const confirming = ref(false);
const pending = shallowRef<{
  row: Rule;
  key: string;
  etag: string;
  at: number;
  started: boolean;
}>();
const locked = computed(() => saving.value || !!pending.value || editor.value);
const disabled = computed(
  () => props.disabled || locked.value || loading.value,
);
watch(locked, (value) => emit('locked', value));
const controller = new globalThis.AbortController();
let epoch = 0;
const rows = shallowRef<Rule[]>([]);
const names = ref<Record<string, string>>({});
const existing = shallowRef<{
  rule: Rule;
  name: string;
  target: string;
  version: string;
}>();
function name(r: Rule) {
  return names.value[r.packageId] || r.packageId;
}
function version(r: Rule) {
  return r.versionId ? names.value[r.versionId] || r.versionId : '';
}
function target(r: Rule) {
  return r.scope === 'tenant' && r.targetId === tenant.value.id
    ? tenant.value.name
    : names.value[r.targetId] || r.targetId;
}
async function enrich(items: Rule[], id: number) {
  const lookups = new Map<string, () => Promise<string>>();
  for (const r of items) {
    if (can('resource.packages.read')) {
      lookups.set(
        r.packageId,
        async () => (await api.get(r.packageId)).data.name,
      );
      const v = r.versionId;
      if (v)
        lookups.set(
          v,
          async () => (await api.version(r.packageId, v)).data.version,
        );
    }
    if (r.scope === 'member' && canRead.value)
      lookups.set(
        r.targetId,
        async () => (await adminApi.member(r.targetId)).displayName,
      );
    if (r.scope === 'group' && can('org.groups.read'))
      lookups.set(
        r.targetId,
        async () => (await orgAdminApi.group(r.targetId)).name,
      );
  }
  const queue = lookups.entries();
  async function resolve() {
    for (const [key, read] of queue) {
      if (id !== epoch) return;
      try {
        const value = await read();
        if (id === epoch) names.value[key] = value;
      } catch {
        /* Retain the ID if the label is not readable. */
      }
    }
  }
  await Promise.all(Array.from({ length: 4 }, resolve));
}
function currentPage(signal: globalThis.AbortSignal) {
  return listRules(
    size.value,
    history.value.at(-1),
    scope.value,
    mode.value,
    signal,
  );
}
async function checkRule(
  rule: Rule,
  signal: globalThis.AbortSignal,
): Promise<RuleIssue | undefined> {
  const cursor = history.value.at(-1);
  try {
    const page = await currentPage(signal);
    const match = page.items.find((r) => r.id === rule.id);
    if (
      !match ||
      match.revision !== rule.revision ||
      match.active !== rule.active
    )
      return 'staleStatus';
  } catch (error) {
    // Only a rejected cursor on this list request warrants resetting pagination.
    if (
      cursor &&
      isApiError(error) &&
      error.status === 400 &&
      error.problem.code === 'common.validation_failed'
    )
      return 'pageExpired';
    throw error;
  }
}
async function load(reset = false) {
  if (props.disabled) return;
  if (reset) history.value = [undefined];
  const id = ++epoch;
  loading.value = true;
  failure.value = '';
  verify.value = false;
  rows.value = [];
  next.value = undefined;
  total.value = undefined;
  names.value = {};
  try {
    const page = await currentPage(controller.signal);
    if (id !== epoch) return;
    rows.value = page.items;
    next.value = page.nextCursor;
    total.value = page.total;
    void enrich(page.items, id);
  } catch (e) {
    if (id === epoch) {
      verify.value = isApiError(e) && e.problem.code === 'iam.step_up_required';
      failure.value = resourceOperationError(e, t);
    }
  } finally {
    if (id === epoch) loading.value = false;
  }
}
async function authenticate() {
  try {
    await requestStepUp();
    if (!controller.signal.aborted) await load();
  } catch (e) {
    failure.value = resourceOperationError(e, t);
  }
}
function open(rule?: Rule) {
  if (disabled.value || !canRead.value) return;
  existing.value = rule
    ? { rule, name: name(rule), target: target(rule), version: version(rule) }
    : undefined;
  editor.value = true;
  operation.value = '';
}
function remove(row: Rule) {
  const etag = catalogRevisionEtag(row.revision);
  if (!etag || !row.active || disabled.value) return;
  pending.value = {
    row,
    key: catalogKey(),
    etag,
    at: Date.now(),
    started: false,
  };
  operation.value = '';
  confirming.value = true;
}
async function execute() {
  const intent = pending.value;
  if (!intent || saving.value || props.disabled || !confirming.value) return;
  confirming.value = false;
  if (Date.now() - intent.at >= 86400000) {
    operation.value = t('expired');
    pending.value = undefined;
    return;
  }
  intent.started = true;
  saving.value = true;
  try {
    await deactivate(intent.row.id, intent.etag, intent.key, controller.signal);
    if (controller.signal.aborted) return;
    pending.value = undefined;
    operation.value = t('deactivated');
    await load();
  } catch (e) {
    if (controller.signal.aborted) return;
    operation.value = resourceOperationError(e, t);
    if (!retryable(e)) {
      pending.value = undefined;
      await load();
    }
  } finally {
    saving.value = false;
  }
}
watch(
  () => props.disabled,
  (disabled) => {
    if (!disabled) void load(true);
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  ++epoch;
  controller.abort();
  emit('locked', false);
});
</script>

<template>
  <section class="desktop" data-testid="desktop-rules">
    <p>{{ t('desktopHint') }}</p>
    <AdminTableToolbar>
      <template #filters>
        <select
          v-model="scope"
          :aria-label="t('scope')"
          data-testid="desktop-filter-scope"
          :disabled="disabled"
          @change="load(true)"
        >
          <option value="">{{ t('allScopes') }}</option>
          <option v-for="s in scopes" :key="s" :value="s">{{ t(s) }}</option>
        </select>
        <select
          v-model="mode"
          :aria-label="t('mode')"
          data-testid="desktop-filter-mode"
          :disabled="disabled"
          @change="load(true)"
        >
          <option value="">{{ t('allModes') }}</option>
          <option v-for="m in modes" :key="m" :value="m">{{ t(m) }}</option>
        </select>
      </template>
      <template #actions>
        <ElButton
          :disabled="disabled"
          :loading="loading"
          @click="
            operation = '';
            load();
          "
          ><AdminRefreshIcon v-if="!loading" />{{ t('refresh') }}</ElButton
        >
        <ElButton
          type="primary"
          :disabled="disabled || !canRead"
          data-testid="desktop-create"
          @click="open()"
          >{{ t('createDesktop') }}</ElButton
        >
      </template>
    </AdminTableToolbar>
    <p v-if="!canRead" role="status">{{ t('readMembers') }}</p>
    <p v-if="operation" role="status">{{ operation }}</p>
    <p v-if="pending?.started && !saving">
      {{ t('uncertain') }}
      <ElButton data-testid="desktop-remove-retry" @click="confirming = true">{{
        t('retry')
      }}</ElButton>
    </p>
    <p v-if="failure" role="alert">
      {{ failure }}
      <ElButton v-if="verify" @click="authenticate">{{ t('stepup') }}</ElButton>
    </p>
    <div v-else class="resource-table-shell">
      <ElTable
        :data="rows"
        class="org-data-table"
        :empty-text="t(loading ? 'loading' : 'noRules')"
      >
        <ElTableColumn :label="t('plugin')" min-width="166"
          ><template #default="{ row }"
            ><strong :title="row.packageId">{{
              name(row as Rule)
            }}</strong></template
          ></ElTableColumn
        >
        <ElTableColumn :label="t('policy')" min-width="146"
          ><template #default="{ row }"
            >{{ t(row.versionPolicy) }} {{ version(row as Rule) }}</template
          ></ElTableColumn
        >
        <ElTableColumn :label="t('scope')" min-width="144"
          ><template #default="{ row }"
            >{{ t(row.scope) }}<br /><small :title="row.targetId">{{
              target(row as Rule)
            }}</small></template
          ></ElTableColumn
        >
        <ElTableColumn :label="t('mode')" min-width="145"
          ><template #default="{ row }">{{
            t(row.installationMode)
          }}</template></ElTableColumn
        >
        <ElTableColumn :label="t('status')" width="100"
          ><template #default="{ row }"
            ><AdminStatus
              :label="t(row.active ? 'activeRule' : 'inactiveRule')"
              :tone="row.active ? 'ok' : 'neutral'" /></template
        ></ElTableColumn>
        <ElTableColumn :width="locale === 'en' ? 242 : 188" fixed="right"
          ><template #default="{ row }">
            <ElButton
              text
              :disabled="disabled || !canRead"
              data-testid="desktop-status"
              @click="open(row as Rule)"
              >{{ t('statusAction') }}</ElButton
            >
            <ElButton
              v-if="row.active"
              link
              type="danger"
              :disabled="disabled || !catalogRevisionEtag(row.revision)"
              data-testid="desktop-remove"
              @click="remove(row as Rule)"
              >{{ t('removeAssignment') }}</ElButton
            >
          </template></ElTableColumn
        >
      </ElTable>
      <AdminPagination
        :loading="disabled"
        :can-previous="history.length > 1"
        :can-next="!!next"
        :total="total"
        :page="history.length"
        :page-size="size"
        :item-count="rows.length"
        :page-size-label="t('pageSize')"
        :previous-label="t('previousPage')"
        :next-label="t('nextPage')"
        :summary="t('pageItems', { count: rows.length })"
        @previous="
          history.pop();
          load();
        "
        @next="
          history.push(next);
          load();
        "
        @update:page-size="
          size = $event;
          load(true);
        "
      />
    </div>
    <DesktopRuleDialog
      v-if="editor"
      :tenant="tenant"
      :can-group="can('org.groups.read')"
      :permissions="member.permissions"
      :existing="existing"
      :check-rule="checkRule"
      @stale="load"
      @close="editor = false"
      @changed="load(true)"
    />
    <ActionConfirm
      v-if="confirming && pending"
      :message="
        [
          t('removeAssignment'),
          name(pending.row),
          t(pending.row.scope),
          target(pending.row),
          t(pending.row.installationMode),
          t(pending.row.versionPolicy),
          version(pending.row),
          t('removeHint'),
        ]
          .filter(Boolean)
          .join(' · ')
      "
      :busy="saving"
      @confirm="execute"
      @cancel="
        confirming = false;
        if (!pending?.started) pending = undefined;
      "
    />
  </section>
</template>
<style scoped>
.desktop {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
}
p,
small {
  margin: 0;
  color: var(--auriga-muted);
  font-size: var(--auriga-font-sm);
  overflow-wrap: anywhere;
}
[role='alert'] {
  color: var(--auriga-danger);
}
select {
  font: inherit;
  font-size: var(--auriga-font-sm);
  padding: 6px 10px;
  background: var(--auriga-field-bg);
  border: 1px solid var(--auriga-border-strong);
  border-radius: 6px;
  color: var(--auriga-text);
  max-width: 100%;
}
</style>
