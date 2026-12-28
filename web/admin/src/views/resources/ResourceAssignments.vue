<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  ElButton,
  ElTable,
  ElTableColumn,
  ElSelect,
  ElOption,
  ElDropdown,
  ElDropdownMenu,
  ElDropdownItem,
  ElMessage,
} from 'element-plus';
import { isApiError, type Member } from '@auriga/shared';
import { adminApi } from '../../admin/api';
import { orgAdminApi } from '../../admin/orgApi';
import {
  resourceCatalogApi as api,
  catalogKey,
  type CatalogAssignment,
} from '../../admin/resourceCatalogApi';
import type { CatalogKind } from '../../admin/resourceCatalogUpload';
import { catalogMessages } from '../../admin/resourceCatalogMessages';
import { resourceOperationError } from '../../admin/resourceOperationError';
import { requestStepUp } from '../../admin/stepUp';
import ActionConfirm from '../../admin/ActionConfirm.vue';
import AdminFormDialog from '../../admin/ui/AdminFormDialog.vue';
import AdminDetailDrawer from '../../admin/ui/AdminDetailDrawer.vue';
import AdminPagination from '../../admin/ui/AdminPagination.vue';
import AdminRefreshIcon from '../../admin/ui/AdminRefreshIcon.vue';
import AdminStatus from '../../admin/ui/AdminStatus.vue';
import AdminAsyncState from '../../admin/ui/AdminAsyncState.vue';
import AdminTableToolbar from '../../admin/ui/AdminTableToolbar.vue';
import AdminCopyableId from '../../admin/ui/AdminCopyableId.vue';
import ResourceNameCell from '../../admin/ui/ResourceNameCell.vue';
import MemberPicker from '../../admin/ui/MemberPicker.vue';
import GroupPicker from '../../admin/ui/GroupPicker.vue';
import ResourcePicker from '../../admin/ui/ResourcePicker.vue';
import DesktopAssignments from './DesktopAssignments.vue';
import { desktopMessages } from './desktopMessages';

const props = defineProps<{
  kind: CatalogKind;
  member?: Awaited<ReturnType<typeof adminApi.membership>>;
  disabled?: boolean;
}>();
const emit = defineEmits<{ locked: [value: boolean] }>();
const { t, locale } = useI18n({ useScope: 'local', messages: catalogMessages });
const tabs = computed(
  () => desktopMessages[locale.value === 'en' ? 'en' : 'zh-CN'],
);
const historical = ref(false);
const desktopLocked = ref(false);
watch(
  () => props.kind,
  () => {
    historical.value = false;
  },
);
function lockDesktop(value: boolean) {
  desktopLocked.value = value;
  emit('locked', value);
}

type Scope = 'tenant' | 'member' | 'group';
type Mode = CatalogAssignment['installationMode'];

const items = shallowRef<CatalogAssignment[]>([]);
const detail = shallowRef<CatalogAssignment>();
const packageNames = shallowRef<Record<string, string>>({});
const targetNames = shallowRef<Record<string, string>>({});

const pid = ref('');
const vid = ref('');
const scope = ref<Scope>('tenant');
const pickedMembers = shallowRef<Member[]>([]);
const pickedGroups = ref<string[]>([]);
const selectedGroup = shallowRef<{ id: string; label: string }>();
const manualTarget = ref('');
const targetReady = ref(false);
const targetDenied = ref('');
const target = computed({
  get: () =>
    manualTarget.value ||
    (scope.value === 'member'
      ? pickedMembers.value[0]?.id
      : pickedGroups.value[0]) ||
    '',
  set: (value: string) => {
    pickedMembers.value = [];
    pickedGroups.value = [];
    selectedGroup.value = undefined;
    manualTarget.value = value;
  },
});
const canReadTarget = computed(
  () =>
    scope.value === 'tenant' ||
    !!props.member?.permissions.includes(
      scope.value === 'member' ? 'org.members.read' : 'org.groups.read',
    ),
);

const mode = ref<Mode>('optional');

const filterScope = ref<'' | Scope>('');
const filterMode = ref<'' | Mode>('');

const loading = ref(false);
const busy = ref(false);
const error = ref('');
const verifyNeeded = ref(false);
const confirming = ref(false);
const createOpen = ref(false);
const formIssue = ref('');
// Keep a failed check in the open dialog, separate from list and write errors.
watch([pid, vid, createOpen, scope, mode, target], () => {
  formIssue.value = '';
});
async function verifyForm() {
  if (locked.value || !createOpen.value || formIssue.value !== 'stepup') return;
  busy.value = true;
  try {
    await requestStepUp();
    formIssue.value = '';
  } catch {
    // Preserve the verification action after cancellation or a failed attempt.
    if (alive && createOpen.value) formIssue.value = 'stepup';
  } finally {
    busy.value = false;
  }
}
const drawerOpen = ref(false);
const advancedOpen = ref(false);

const pageSize = ref(20);
const cursor = ref<string>();
const total = ref<number>();
const next = ref<string>();
const history = ref<(string | undefined)[]>([]);

const tenantName = computed(
  () => props.member?.tenant?.displayName?.trim() || '',
);
const canCreate = computed(() => {
  if (!pid.value.trim() || !vid.value.trim() || !allowed.value) return false;
  if (scope.value === 'tenant') return !!props.member?.tenant?.id;
  return (
    canReadTarget.value &&
    !targetDenied.value &&
    (targetReady.value || !!manualTarget.value) &&
    !!target.value.trim()
  );
});
function targetFieldLabel(s: Scope) {
  if (s === 'member') return t('targetMember');
  if (s === 'group') return t('targetGroup');
  return t('targetTenant');
}
function compactId(value: string) {
  if (value.length <= 18) return value;
  return `${value.slice(0, 8)}…${value.slice(-4)}`;
}

const pending = shallowRef<{
  label: string;
  run: () => Promise<unknown>;
  started: boolean;
  at: number;
}>();

const locked = computed(
  () => busy.value || !!pending.value || !!props.disabled,
);
const allowed = computed(() =>
  props.member?.permissions.includes('resource.distributions.manage'),
);
const pageIndex = computed(() => history.value.length + 1);
const firstLoad = computed(() => loading.value && items.value.length === 0);

const modes: Mode[] = ['required', 'default', 'optional'];
const scopes: Scope[] = ['tenant', 'member', 'group'];

const displayed = computed(() =>
  items.value.filter((r) => {
    if (filterScope.value && r.scope !== filterScope.value) return false;
    if (filterMode.value && r.installationMode !== filterMode.value)
      return false;
    return true;
  }),
);

const emptyMessage = computed(() => {
  if (items.value.length === 0) return t('emptyAssignmentRules');
  if (displayed.value.length === 0) return t('emptyAssignmentFilterPage');
  return '';
});

let alive = true;
let epoch = 0;
let enrichEpoch = 0;

watch(
  () => busy.value || !!pending.value,
  (v) => emit('locked', v),
);

function fail(e: unknown) {
  if (isApiError(e) && e.problem.code === 'iam.step_up_required') {
    verifyNeeded.value = true;
    return resourceOperationError(e, t, t('stepup'));
  }
  if (
    isApiError(e) &&
    e.problem.code === 'resource.platform_assignment_unsupported'
  )
    return resourceOperationError(e, t, t('pluginPlatformManualInstall'));
  return resourceOperationError(e, t);
}

function packageLabel(rule: CatalogAssignment) {
  const name = packageNames.value[rule.identity.packageId];
  return name || compactId(rule.identity.packageId);
}

function packageResolved(rule: CatalogAssignment) {
  return !!packageNames.value[rule.identity.packageId];
}

function targetLabel(rule: CatalogAssignment) {
  if (rule.scope === 'tenant') {
    if (props.member?.tenant?.id === rule.targetId && tenantName.value)
      return tenantName.value;
    return '';
  }
  return targetNames.value[`${rule.scope}:${rule.targetId}`] || '';
}

function targetFallbackId(rule: CatalogAssignment) {
  return compactId(rule.targetId);
}

function targetSummary(rule: CatalogAssignment) {
  const name = targetLabel(rule).trim();
  const id = targetFallbackId(rule);
  return name && name !== rule.targetId ? `${name} (${id})` : id;
}

async function enrich(rows: CatalogAssignment[]) {
  const e = ++enrichEpoch;
  const packIds = [
    ...new Set(rows.map((r) => r.identity.packageId).filter(Boolean)),
  ];
  const nextPacks = { ...packageNames.value };
  await Promise.all(
    packIds.map(async (id) => {
      if (nextPacks[id]) return;
      try {
        const pack = await api.get(id);
        if (!alive || e !== enrichEpoch) return;
        nextPacks[id] = pack.data.name || id;
      } catch {
        /* keep id */
      }
    }),
  );
  if (!alive || e !== enrichEpoch) return;
  packageNames.value = nextPacks;

  const nextTargets = { ...targetNames.value };
  await Promise.all(
    rows.map(async (r) => {
      const key = `${r.scope}:${r.targetId}`;
      if (nextTargets[key] || r.scope === 'tenant') return;
      try {
        if (r.scope === 'group') {
          const g = await orgAdminApi.group(r.targetId);
          nextTargets[key] = g.name;
        } else if (r.scope === 'member') {
          const m = await adminApi.member(r.targetId);
          nextTargets[key] = m.displayName || r.targetId;
        }
      } catch {
        /* keep id */
      }
    }),
  );
  if (!alive || e !== enrichEpoch) return;
  targetNames.value = nextTargets;
}

async function load(c?: string, direction?: 'next' | 'previous', soft = false) {
  if (!allowed.value || locked.value) return;
  const e = ++epoch;
  loading.value = true;
  error.value = '';
  if (!soft) {
    detail.value = undefined;
    drawerOpen.value = false;
    items.value = [];
  }
  total.value = undefined;
  next.value = undefined;
  try {
    const page = await api.assignments(
      c,
      pageSize.value,
      props.kind,
      filterScope.value || undefined,
      filterMode.value || undefined,
    );
    if (!alive || e !== epoch) return;
    items.value = page.items.filter(
      (r) =>
        r.identity.kind === props.kind &&
        scopes.some((scope) => r.scope === scope),
    );
    total.value = page.total;
    next.value = page.nextCursor;
    if (direction === 'next') history.value.push(cursor.value);
    if (direction === 'previous') history.value.pop();
    cursor.value = c;
    void enrich(items.value);
  } catch (err) {
    if (alive && e === epoch) {
      error.value = fail(err);
      if (!soft) items.value = [];
    }
  } finally {
    if (alive && e === epoch) loading.value = false;
  }
}

function changeFilters() {
  history.value = [];
  cursor.value = undefined;
  void load();
}

async function changePageSize(size: number) {
  if (size === pageSize.value || locked.value) return;
  pageSize.value = size;
  history.value = [];
  await load(undefined, undefined, false);
}

function prepare(label: string, run: () => Promise<unknown>) {
  pending.value = { label, run, started: false, at: Date.now() };
  confirming.value = true;
}

function openCreate() {
  pid.value = '';
  vid.value = '';
  scope.value = 'tenant';
  mode.value = 'optional';
  advancedOpen.value = false;
  createOpen.value = true;
}

function resetTarget() {
  target.value = '';
  targetReady.value = false;
  targetDenied.value = '';
}
watch([scope, createOpen], resetTarget);
function invalidateTarget() {
  resetTarget();
  if (pending.value && !pending.value.started) {
    pending.value = undefined;
    confirming.value = false;
    error.value = t('forbidden');
  }
}
watch(canReadTarget, (read) => {
  if (!read) invalidateTarget();
});
watch(
  [
    allowed,
    () => props.member?.tenant?.id,
    () => props.member?.member?.id,
    () => props.kind,
  ],
  () => {
    createOpen.value = false;
    invalidateTarget();
  },
);
function denyTarget(message: string) {
  resetTarget();
  targetDenied.value = message;
}

async function create() {
  if (locked.value || loading.value || !allowed.value || !canCreate.value)
    return;
  const p = pid.value.trim();
  const v = vid.value.trim();
  const s = scope.value;
  const targetId =
    s === 'tenant' ? props.member?.tenant?.id : target.value.trim();
  const installationMode = mode.value;
  if (!p || !v || !targetId || !scopes.includes(s)) {
    formIssue.value = 'pickerChanged';
    return;
  }
  busy.value = true;
  formIssue.value = '';
  try {
    const [pack, version] = await Promise.all([api.get(p), api.version(p, v)]);
    if (
      !alive ||
      !createOpen.value ||
      !canCreate.value ||
      pid.value.trim() !== p ||
      vid.value.trim() !== v ||
      scope.value !== s ||
      (s !== 'tenant' && target.value.trim() !== targetId)
    )
      return;
    const value = version.data;
    if (
      pack.data.id !== p ||
      pack.data.tenantId !== props.member?.tenant?.id ||
      !pack.data.enabled ||
      pack.data.archived ||
      pack.data.kind !== props.kind ||
      value.kind !== props.kind ||
      value.id !== v ||
      value.packageId !== p ||
      value.state !== 'published' ||
      value.filesRetired
    ) {
      formIssue.value = 'pickerChanged';
      return;
    }
    const body = {
      identity: {
        tenantId: pack.data.tenantId,
        kind: props.kind,
        packageId: p,
        versionId: v,
        version: value.version,
        manifestDigest: value.digest,
      },
      scope: s,
      targetId,
      installationMode,
    };
    const key = catalogKey();
    const name =
      s === 'member'
        ? pickedMembers.value
            .find((item) => item.id === targetId)
            ?.displayName?.trim()
        : s === 'tenant'
          ? tenantName.value
          : selectedGroup.value?.id === targetId && !manualTarget.value
            ? selectedGroup.value.label
            : undefined;
    const recipient = name ? `${name} (${compactId(targetId)})` : targetId;
    prepare(
      `${t('assign')} · ${pack.data.name || p} ${value.version} · ${t(s)} ${recipient} · ${t(installationMode)}`,
      () => api.assign(body, key),
    );
    createOpen.value = false;
  } catch (e) {
    if (
      !alive ||
      !createOpen.value ||
      pid.value.trim() !== p ||
      vid.value.trim() !== v
    )
      return;
    if (isApiError(e) && e.problem.code === 'iam.step_up_required')
      formIssue.value = 'stepup';
    else if (isApiError(e) && (e.status === 401 || e.status === 403))
      formIssue.value = 'pickerDenied';
    else if (isApiError(e) && e.status === 404)
      formIssue.value = 'pickerChanged';
    else formIssue.value = 'pickerCheckFailed';
  } finally {
    if (alive) busy.value = false;
  }
}

function openDetail(rule: CatalogAssignment) {
  if (locked.value) return;
  detail.value = rule;
  drawerOpen.value = true;
}

function remove(rule: CatalogAssignment) {
  if (
    locked.value ||
    !allowed.value ||
    !rule.active ||
    !Number.isSafeInteger(rule.revision) ||
    rule.revision < 1
  )
    return;
  const key = catalogKey();
  const etag = `"${rule.revision}"`;
  prepare(
    `${t('removeAssignment')} · ${packageLabel(rule)} v${rule.identity.version} · ${t(rule.scope)} ${targetSummary(rule)} · ${t(rule.installationMode)}`,
    () => api.removeAssignment(rule.id, etag, key),
  );
}

async function execute() {
  const intent = pending.value;
  if (!intent || busy.value || props.disabled) return;
  // Keep the immutable intent, but let the user reach page-level recovery controls.
  drawerOpen.value = false;
  detail.value = undefined;
  error.value = '';
  verifyNeeded.value = false;
  if (Date.now() - intent.at >= 86400000) {
    pending.value = undefined;
    confirming.value = false;
    error.value = t('expired');
    return;
  }
  busy.value = true;
  confirming.value = false;
  intent.started = true;
  try {
    await intent.run();
    if (!alive) return;
    pending.value = undefined;
    busy.value = false;
    ElMessage.success(t('assignmentAccepted'));
    await load(cursor.value, undefined, true);
  } catch (e) {
    if (!alive) return;
    error.value = fail(e);
    if (
      isApiError(e) &&
      e.status < 500 &&
      e.problem.code !== 'iam.step_up_required'
    ) {
      pending.value = undefined;
    }
  } finally {
    if (alive) busy.value = false;
  }
}

async function verify() {
  try {
    await requestStepUp();
    if (!alive) return;
    verifyNeeded.value = false;
    if (pending.value?.started) error.value = '';
  } catch (e) {
    if (alive) error.value = fail(e);
  }
}

watch(
  () => [props.kind, allowed.value, props.disabled] as const,
  () => {
    history.value = [];
    cursor.value = undefined;
    filterScope.value = '';
    filterMode.value = '';
    void load();
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  alive = false;
  ++epoch;
  ++enrichEpoch;
  pending.value = undefined;
  emit('locked', false);
});

function onActionCommand(cmd: string, row: CatalogAssignment) {
  if (cmd === 'detail') openDetail(row);
  if (cmd === 'remove') remove(row);
}
</script>

<template>
  <template v-if="kind === 'plugin' && allowed && member">
    <div class="assignment-tabs">
      <ElButton
        data-testid="desktop-tab"
        :aria-pressed="!historical"
        :type="!historical ? 'primary' : 'default'"
        :disabled="locked || desktopLocked"
        @click="historical = false"
        >{{ tabs.desktopTab }}</ElButton
      >
      <ElButton
        data-testid="history-tab"
        :aria-pressed="historical"
        :type="historical ? 'primary' : 'default'"
        :disabled="locked || desktopLocked"
        @click="historical = true"
        >{{ tabs.historyTab }}</ElButton
      >
    </div>
    <DesktopAssignments
      v-if="!historical"
      :key="
        [member.tenant.id, member.member.id, ...member.permissions].join(':')
      "
      :member="member"
      :disabled="disabled"
      @locked="lockDesktop"
    />
    <p v-else>{{ tabs.historyHint }}</p>
  </template>
  <section
    v-show="kind !== 'plugin' || historical || !allowed"
    class="assignment-panel"
  >
    <AdminTableToolbar>
      <template #filters>
        <ElSelect
          v-model="filterScope"
          clearable
          :disabled="locked || loading"
          :placeholder="t('filterScope')"
          style="width: 140px"
          data-testid="assignment-filter-scope"
          @change="changeFilters"
        >
          <ElOption v-for="s in scopes" :key="s" :label="t(s)" :value="s" />
        </ElSelect>
        <ElSelect
          v-model="filterMode"
          clearable
          :disabled="locked || loading"
          :placeholder="t('filterMode')"
          style="width: 160px"
          data-testid="assignment-filter-mode"
          @change="changeFilters"
        >
          <ElOption v-for="m in modes" :key="m" :label="t(m)" :value="m" />
        </ElSelect>
      </template>
      <template #actions>
        <ElButton
          :disabled="locked"
          :loading="loading && items.length > 0"
          @click="load(cursor, undefined, true)"
        >
          <AdminRefreshIcon v-if="!(loading && items.length > 0)" />
          {{ t('refresh') }}
        </ElButton>
        <ElButton
          type="primary"
          :disabled="locked || loading || !allowed"
          data-testid="assignment-create"
          @click="openCreate"
        >
          {{ t('createAssignment') }}
        </ElButton>
      </template>
    </AdminTableToolbar>

    <p v-if="error && items.length > 0" role="alert">{{ error }}</p>
    <button
      v-if="verifyNeeded"
      data-testid="assignment-verify"
      type="button"
      @click="verify"
    >
      {{ t('stepup') }}
    </button>
    <p v-if="pending?.started && !busy" role="status">
      {{ t('uncertain') }}
      <button
        data-testid="assignment-retry"
        type="button"
        @click="confirming = true"
      >
        {{ t('retry') }}
      </button>
    </p>

    <AdminAsyncState
      v-if="!allowed"
      state="forbidden"
      :message="t('forbidden')"
    />
    <div
      v-else-if="firstLoad"
      class="resource-table-shell assignment-skeleton"
      role="status"
      aria-busy="true"
    >
      <div class="assignment-skeleton__head">
        <span v-for="n in 6" :key="n" class="admin-skeleton" />
      </div>
      <div v-for="r in 5" :key="r" class="assignment-skeleton__row">
        <span
          v-for="n in 6"
          :key="n"
          class="admin-skeleton"
          :style="{ width: n === 1 ? '70%' : n === 6 ? '28%' : '55%' }"
        />
      </div>
    </div>
    <AdminAsyncState
      v-else-if="error && items.length === 0"
      state="error"
      :message="error"
      :retry-label="t('retryAction')"
      @retry="load()"
    />
    <div v-else class="resource-table-shell">
      <ElTable
        :data="displayed"
        class="org-data-table"
        :empty-text="loading || error ? ' ' : emptyMessage"
      >
        <ElTableColumn :label="t('name')" min-width="220">
          <template #default="{ row }">
            <ResourceNameCell
              :kind="kind"
              :name="packageLabel(row as CatalogAssignment)"
              :disabled="locked"
              button-test-id="assignment-detail"
              @open="openDetail(row as CatalogAssignment)"
            />
            <div
              v-if="!packageResolved(row as CatalogAssignment)"
              class="assignment-id-fallback"
            >
              <AdminCopyableId
                :value="(row as CatalogAssignment).identity.packageId"
                compact
                :copy-label="t('copy')"
                :copied-label="t('copied')"
              />
            </div>
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('version')" width="110">
          <template #default="{ row }">
            v{{ (row as CatalogAssignment).identity.version }}
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('scope')" min-width="180">
          <template #default="{ row }">
            <div class="assignment-scope-cell">
              <span>{{ t((row as CatalogAssignment).scope) }}</span>
              <small v-if="targetLabel(row as CatalogAssignment)">{{
                targetLabel(row as CatalogAssignment)
              }}</small>
              <small v-else class="assignment-scope-cell__id">{{
                targetFallbackId(row as CatalogAssignment)
              }}</small>
            </div>
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('installationMode')" min-width="130">
          <template #default="{ row }">
            {{ t((row as CatalogAssignment).installationMode) }}
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('status')" width="110">
          <template #default="{ row }">
            <AdminStatus
              :label="
                t(
                  (row as CatalogAssignment).active
                    ? 'activeRule'
                    : 'inactiveRule',
                )
              "
              :tone="(row as CatalogAssignment).active ? 'ok' : 'neutral'"
            />
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('actionsCol')" width="72" fixed="right">
          <template #default="{ row }">
            <ElDropdown
              trigger="click"
              :disabled="locked"
              @command="
                (cmd: string) => onActionCommand(cmd, row as CatalogAssignment)
              "
            >
              <ElButton text :disabled="locked" :aria-label="t('moreActions')">
                ···
              </ElButton>
              <template #dropdown>
                <ElDropdownMenu>
                  <ElDropdownItem command="detail">
                    {{ t('viewDetail') }}
                  </ElDropdownItem>
                  <ElDropdownItem
                    v-if="(row as CatalogAssignment).active && allowed"
                    command="remove"
                    divided
                  >
                    {{ t('removeAssignment') }}
                  </ElDropdownItem>
                </ElDropdownMenu>
              </template>
            </ElDropdown>
          </template>
        </ElTableColumn>
      </ElTable>
      <AdminPagination
        :loading="locked || loading"
        :can-previous="!!history.length"
        :can-next="!!next"
        :total="total"
        :item-count="displayed.length"
        :page="pageIndex"
        :page-size="pageSize"
        :page-size-options="[10, 20, 50, 100]"
        :summary="t('pageItems', { count: String(displayed.length) })"
        :page-size-label="t('pageSize')"
        :page-label="t('pageNumber', { page: String(pageIndex) })"
        :previous-label="t('previous')"
        :next-label="t('next')"
        @previous="load(history.at(-1), 'previous')"
        @next="load(next, 'next')"
        @update:page-size="changePageSize"
      />
    </div>

    <AdminFormDialog
      :open="createOpen"
      :title="t('createAssignment')"
      :locked="locked"
      width="600px"
      @close="createOpen = false"
    >
      <form
        data-testid="assignment-form"
        class="assignment-form"
        @submit.prevent="create"
      >
        <fieldset :disabled="locked || loading || !allowed">
          <ResourcePicker
            v-model:package-id="pid"
            v-model:version-id="vid"
            :kind="kind"
            :tenant-id="member?.tenant?.id || ''"
            :permissions="member?.permissions"
            :disabled="locked || loading"
          />

          <div class="assignment-form__row">
            <label>
              {{ t('scope') }}
              <select v-model="scope" data-testid="assignment-scope">
                <option v-for="s in scopes" :key="s" :value="s">
                  {{ t(s) }}
                </option>
              </select>
            </label>

            <div v-if="scope === 'tenant'" class="assignment-target-tenant">
              <span class="assignment-field-label">{{
                t('targetTenant')
              }}</span>
              <strong>{{ tenantName || t('tenant') }}</strong>
            </div>
            <div v-else class="assignment-target-tenant">
              <span class="assignment-field-label">{{
                targetFieldLabel(scope)
              }}</span>
              <strong v-if="scope === 'member' && pickedMembers.length">{{
                pickedMembers[0].displayName
              }}</strong>
              <span v-else-if="manualTarget">{{ manualTarget }}</span>
              <GroupPicker
                v-if="
                  scope === 'group' && canReadTarget && !targetDenied && allowed
                "
                :model-value="pickedGroups"
                :disabled="locked || loading"
                @selected-path="selectedGroup = $event"
                @update:model-value="
                  pickedGroups = $event;
                  manualTarget = '';
                "
                @ready="targetReady = $event"
                @denied="denyTarget"
              />
            </div>
          </div>
          <p v-if="!canReadTarget || targetDenied" role="alert">
            {{
              targetDenied ||
              t(scope === 'member' ? 'memberPickerDenied' : 'groupPickerDenied')
            }}
          </p>
          <MemberPicker
            v-else-if="scope === 'member' && allowed"
            :model-value="pickedMembers"
            :disabled="locked || loading"
            @update:model-value="
              pickedMembers = $event;
              manualTarget = '';
            "
            @ready="targetReady = $event"
            @denied="denyTarget"
          />
          <div class="assignment-mode-block">
            <div class="assignment-field-label">
              {{ t('installationMode') }}
            </div>
            <fieldset
              class="assignment-mode-cards"
              data-testid="assignment-mode-group"
              :aria-label="t('installationMode')"
            >
              <label
                v-for="m in modes"
                :key="m"
                class="assignment-mode-card"
                :data-selected="mode === m"
                :data-testid="`assignment-mode-${m}`"
              >
                <input
                  v-model="mode"
                  type="radio"
                  name="installationMode"
                  :value="m"
                />
                <span class="assignment-mode-card__text">
                  <strong>{{ t(m) }}</strong>
                  <small>{{
                    m === 'required'
                      ? t('modeRequiredHint')
                      : m === 'default'
                        ? t('modeDefaultHint')
                        : t('modeOptionalHint')
                  }}</small>
                </span>
              </label>
            </fieldset>
            <p class="assignment-mode-note">{{ t('modeNote') }}</p>
          </div>

          <details
            class="assignment-advanced-fold"
            data-testid="assignment-advanced"
            :open="advancedOpen"
            @toggle="advancedOpen = ($event.target as HTMLDetailsElement).open"
          >
            <summary>{{ t('advancedConfig') }}</summary>
            <div class="assignment-form__row">
              <label>
                {{ t('packageId') }}
                <input
                  v-model="pid"
                  data-testid="assignment-package"
                  :disabled="locked"
                  @input="vid = ''"
                />
              </label>
              <label>
                {{ t('versionId') }}
                <input
                  v-model="vid"
                  data-testid="assignment-version"
                  :disabled="locked"
                />
              </label>
            </div>
            <label v-if="scope !== 'tenant'">
              {{ targetFieldLabel(scope) }} ID
              <input
                v-model="target"
                data-testid="assignment-target"
                :disabled="locked || !canReadTarget || !!targetDenied"
              />
            </label>
            <div v-else class="assignment-target-tenant">
              <span class="assignment-field-label"
                >{{ t('targetTenant') }} ID</span
              >
              <AdminCopyableId
                :value="member?.tenant?.id || ''"
                compact
                :copy-label="t('copy')"
                :copied-label="t('copied')"
              />
            </div>
          </details>
        </fieldset>
      </form>
      <template #footer>
        <div v-if="formIssue" class="assignment-form-issue" role="alert">
          {{
            t(formIssue === 'stepup' ? 'pickerVerificationRequired' : formIssue)
          }}
          <ElButton
            v-if="formIssue === 'stepup'"
            native-type="button"
            :disabled="locked"
            @click="verifyForm"
            >{{ t('stepup') }}</ElButton
          >
        </div>
        <ElButton :disabled="locked" @click="createOpen = false">
          {{ t('cancel') }}
        </ElButton>
        <ElButton
          type="primary"
          :disabled="locked || loading || !canCreate"
          data-testid="assignment-submit"
          @click="create"
        >
          {{ t('assign') }}
        </ElButton>
      </template>
    </AdminFormDialog>

    <AdminDetailDrawer
      :open="drawerOpen && !!detail"
      :title="t('assignmentDetail')"
      :locked="locked"
      size="520px"
      @close="
        drawerOpen = false;
        detail = undefined;
      "
    >
      <template v-if="detail">
        <dl class="assignment-detail-dl">
          <dt>{{ t('name') }}</dt>
          <dd>{{ packageLabel(detail) }}</dd>
          <dt>{{ t('version') }}</dt>
          <dd>v{{ detail.identity.version }}</dd>
          <dt>{{ t('scope') }}</dt>
          <dd>{{ t(detail.scope) }} · {{ targetSummary(detail) }}</dd>
          <dt>{{ t('installationMode') }}</dt>
          <dd>{{ t(detail.installationMode) }}</dd>
          <dt>{{ t('status') }}</dt>
          <dd>
            <AdminStatus
              :label="t(detail.active ? 'activeRule' : 'inactiveRule')"
              :tone="detail.active ? 'ok' : 'neutral'"
            />
          </dd>
        </dl>
        <details class="assignment-advanced">
          <summary>{{ t('advancedIds') }}</summary>
          <dl class="assignment-detail-dl">
            <dt>{{ t('packageId') }}</dt>
            <dd>
              <AdminCopyableId
                :value="detail.identity.packageId"
                compact
                :copy-label="t('copy')"
                :copied-label="t('copied')"
              />
            </dd>
            <dt>{{ t('versionId') }}</dt>
            <dd>
              <AdminCopyableId
                :value="detail.identity.versionId"
                compact
                :copy-label="t('copy')"
                :copied-label="t('copied')"
              />
            </dd>
            <dt>{{ t('digest') }}</dt>
            <dd>
              <AdminCopyableId
                :value="detail.identity.manifestDigest"
                compact
                :copy-label="t('copy')"
                :copied-label="t('copied')"
              />
            </dd>
            <dt>{{ t('target') }}</dt>
            <dd>
              <AdminCopyableId
                :value="detail.targetId"
                compact
                :copy-label="t('copy')"
                :copied-label="t('copied')"
              />
            </dd>
            <dt>ID</dt>
            <dd>
              <AdminCopyableId
                :value="detail.id"
                compact
                :copy-label="t('copy')"
                :copied-label="t('copied')"
              />
            </dd>
          </dl>
        </details>
      </template>
      <template v-if="detail?.active && allowed" #footer>
        <ElButton
          type="danger"
          plain
          data-testid="assignment-remove"
          :disabled="locked"
          @click="detail && remove(detail)"
        >
          {{ t('removeAssignment') }}
        </ElButton>
      </template>
    </AdminDetailDrawer>

    <ActionConfirm
      v-if="confirming"
      :message="pending?.label"
      :busy="busy"
      @confirm="execute"
      @cancel="
        confirming = false;
        !pending?.started && (pending = undefined);
      "
    />
  </section>
</template>

<style scoped>
.assignment-tabs {
  margin-bottom: 12px;
}
.assignment-panel {
  display: grid;
  gap: 12px;
}
.assignment-scope-cell {
  display: grid;
  gap: 2px;
}
.assignment-scope-cell small {
  color: var(--auriga-muted);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.assignment-scope-cell__id {
  font-family: ui-monospace, monospace;
}
.assignment-id-fallback {
  margin-top: 4px;
}
.assignment-skeleton {
  padding: 12px 16px 8px;
}
.assignment-skeleton__head,
.assignment-skeleton__row {
  display: grid;
  grid-template-columns: 2.2fr 0.8fr 1.4fr 1.1fr 0.9fr 0.5fr;
  gap: 12px;
  align-items: center;
  min-height: 48px;
}
.assignment-skeleton__head {
  border-bottom: 1px solid var(--auriga-border);
  margin-bottom: 4px;
  min-height: 40px;
}
.assignment-skeleton .admin-skeleton {
  height: 12px;
  border-radius: 4px;
}
.assignment-form > fieldset {
  display: grid;
  gap: 12px;
  border: 0;
  padding: 0;
  margin: 0;
}
.assignment-form__row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px 16px;
  align-items: start;
}
.assignment-form label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
}
.assignment-field-label {
  font-size: 13px;
  color: var(--auriga-text);
}
.assignment-form select,
.assignment-form input {
  min-height: 32px;
  padding: 6px 10px;
  border: 1px solid var(--auriga-border);
  border-radius: 6px;
  background: var(--auriga-surface);
  color: var(--auriga-text);
}
.assignment-target-tenant {
  min-width: 0;
  overflow-wrap: anywhere;
  display: flex;
  flex-direction: column;
  gap: 4px;
  justify-content: center;
  min-height: 56px;
  font-size: 13px;
}
.assignment-mode-block {
  display: grid;
  gap: 6px;
}
.assignment-mode-cards {
  display: grid;
  gap: 8px;
  border: 0;
  padding: 0;
  margin: 0;
}
.assignment-mode-card {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 64px;
  max-height: 72px;
  padding: 10px 12px;
  border: 1px solid var(--auriga-border);
  border-radius: 8px;
  background: var(--auriga-surface);
  cursor: pointer;
}
.assignment-mode-card[data-selected='true'] {
  border-color: var(--auriga-accent);
  background: color-mix(
    in srgb,
    var(--auriga-accent) 10%,
    var(--auriga-surface)
  );
  box-shadow: 0 0 0 1px var(--auriga-accent);
}
.assignment-mode-card input {
  flex: 0 0 auto;
  margin: 0;
  min-height: auto;
  padding: 0;
  border: 0;
  align-self: center;
}
.assignment-mode-card__text {
  display: grid;
  gap: 2px;
  min-width: 0;
}
.assignment-mode-card strong {
  font-size: var(--admin-font-sm, 13px);
  line-height: 1.3;
}
.assignment-mode-card small {
  color: var(--auriga-muted);
  font-size: var(--admin-font-xs, 12px);
  line-height: 1.35;
}
.assignment-mode-note {
  margin: 0;
  color: var(--auriga-muted);
  font-size: 12px;
  line-height: 1.45;
}
.assignment-form-issue {
  flex: 1 1 100%;
  min-width: 0;
  white-space: normal;
  text-align: left;
  line-height: 1.5;
  color: var(--auriga-danger);
}
.assignment-advanced-fold {
  margin-top: 2px;
  border-top: 1px solid var(--auriga-border);
  padding-top: 10px;
}
.assignment-advanced-fold summary {
  cursor: pointer;
  color: var(--auriga-muted);
  font-size: 13px;
  margin-bottom: 10px;
}
.assignment-advanced-fold[open] summary {
  margin-bottom: 10px;
}
.assignment-advanced-fold .assignment-form__row {
  margin-bottom: 10px;
}
.assignment-detail-dl {
  display: grid;
  grid-template-columns: 120px 1fr;
  gap: 8px 12px;
  margin: 0;
}
.assignment-detail-dl dt {
  color: var(--auriga-muted);
  font-size: 12px;
}
.assignment-detail-dl dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.assignment-advanced {
  margin-top: 16px;
}
.assignment-advanced summary {
  cursor: pointer;
  color: var(--auriga-muted);
  font-size: 13px;
}

@media (max-width: 640px) {
  .assignment-form__row {
    grid-template-columns: 1fr;
  }
}
</style>
