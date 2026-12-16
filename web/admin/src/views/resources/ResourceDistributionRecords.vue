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
import { isApiError } from '@auriga/shared';
import { adminApi } from '../../admin/api';
import {
  resourceCatalogApi as api,
  catalogKey,
  type CatalogDistribution,
} from '../../admin/resourceCatalogApi';
import { distributionApplied } from '../../admin/resourceCatalogPolicy';
import type { CatalogKind } from '../../admin/resourceCatalogUpload';
import { catalogMessages } from '../../admin/resourceCatalogMessages';
import { resourceOperationError } from '../../admin/resourceOperationError';
import { strongEtag } from '../../admin/etag';
import { requestStepUp } from '../../admin/stepUp';
import ActionConfirm from '../../admin/ActionConfirm.vue';
import AdminFormDialog from '../../admin/ui/AdminFormDialog.vue';
import AdminDetailDrawer from '../../admin/ui/AdminDetailDrawer.vue';
import AdminPagination from '../../admin/ui/AdminPagination.vue';
import AdminRefreshIcon from '../../admin/ui/AdminRefreshIcon.vue';
import AdminAsyncState from '../../admin/ui/AdminAsyncState.vue';
import AdminTableToolbar from '../../admin/ui/AdminTableToolbar.vue';
import AdminCopyableId from '../../admin/ui/AdminCopyableId.vue';
import ResourcePicker from '../../admin/ui/ResourcePicker.vue';

const props = defineProps<{
  kind: CatalogKind;
  member?: Awaited<ReturnType<typeof adminApi.membership>>;
  disabled?: boolean;
}>();
const emit = defineEmits<{ locked: [value: boolean] }>();
const { t } = useI18n({ useScope: 'local', messages: catalogMessages });

const items = shallowRef<CatalogDistribution[]>([]);
const detail = shallowRef<CatalogDistribution>();
const instanceNames = shallowRef<Record<string, string>>({});
const packageNames = shallowRef<Record<string, string>>({});

const pid = ref('');
const vid = ref('');
const instance = ref('');
const currentDistribution = ref('');
const action = ref<'install' | 'enable' | 'disable' | 'remove'>('install');

const loading = ref(false);
const busy = ref(false);
const error = ref('');
const verifyNeeded = ref(false);
const confirming = ref(false);
const createOpen = ref(false);
const drawerOpen = ref(false);
const advancedOpen = ref(false);

const pageSize = ref(20);
const cursor = ref<string>();
const total = ref<number>();
const next = ref<string>();
const history = ref<(string | undefined)[]>([]);

const instanceOptions = shallowRef<{ id: string; name: string }[]>([]);
const optionsLoading = ref(false);
const optionsError = ref('');

const canRegister = computed(
  () =>
    !!instance.value.trim() &&
    !!pid.value.trim() &&
    !!vid.value.trim() &&
    allowed.value,
);

function compactId(value: string) {
  if (value.length <= 18) return value;
  return `${value.slice(0, 8)}…${value.slice(-4)}`;
}

const distributionOptions = computed(() =>
  items.value.map((d) => ({
    id: d.distributionId,
    label: `${instanceNames.value[d.instanceId] || compactId(d.instanceId)} · ${compactId(d.distributionId)}`,
    instanceId: d.instanceId,
  })),
);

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

let alive = true;
let epoch = 0;
let enrichEpoch = 0;
let optionsEpoch = 0;

watch(
  () => busy.value || !!pending.value,
  (v) => emit('locked', v),
);

function fail(e: unknown) {
  if (isApiError(e) && e.problem.code === 'iam.step_up_required') {
    verifyNeeded.value = true;
    return resourceOperationError(e, t, t('stepup'));
  }
  return resourceOperationError(e, t);
}

function statusLabel(row: CatalogDistribution) {
  if (distributionApplied(row)) return t('applied');
  if (row.state === 'applied') return t('applying');
  return t(row.state, row.state);
}

function instanceLabel(row: CatalogDistribution) {
  return instanceNames.value[row.instanceId] || compactId(row.instanceId);
}

function instanceResolved(row: CatalogDistribution) {
  return !!instanceNames.value[row.instanceId];
}

function selectionSummary(row: CatalogDistribution) {
  return row.selections
    .filter((s) => s.identity.kind === props.kind)
    .map((s) => {
      const name =
        packageNames.value[s.identity.packageId] ||
        compactId(s.identity.packageId);
      return {
        text: `${name} · v${s.identity.version} · ${t(s.action)}`,
        packageId: s.identity.packageId,
        resolved: !!packageNames.value[s.identity.packageId],
      };
    });
}

async function enrich(rows: CatalogDistribution[]) {
  const e = ++enrichEpoch;
  const nextInstances = { ...instanceNames.value };
  const nextPacks = { ...packageNames.value };
  await Promise.all(
    rows.map(async (row) => {
      if (!nextInstances[row.instanceId]) {
        try {
          const i = await adminApi.instance(row.instanceId);
          if (!alive || e !== enrichEpoch) return;
          nextInstances[row.instanceId] = i.name || row.instanceId;
        } catch {
          /* keep id */
        }
      }
      for (const s of row.selections) {
        if (s.identity.kind !== props.kind) continue;
        if (nextPacks[s.identity.packageId]) continue;
        try {
          const p = await api.get(s.identity.packageId);
          if (!alive || e !== enrichEpoch) return;
          nextPacks[s.identity.packageId] = p.data.name || s.identity.packageId;
        } catch {
          /* keep id */
        }
      }
    }),
  );
  if (!alive || e !== enrichEpoch) return;
  instanceNames.value = nextInstances;
  packageNames.value = nextPacks;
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
    const page = await api.distributions(c, props.kind, pageSize.value);
    if (!alive || e !== epoch) return;
    items.value = page.items.filter((d) =>
      d.selections.some((s) => s.identity.kind === props.kind),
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

async function changePageSize(size: number) {
  if (size === pageSize.value || locked.value) return;
  pageSize.value = size;
  history.value = [];
  await load();
}

function prepare(label: string, run: () => Promise<unknown>) {
  pending.value = { label, run, started: false, at: Date.now() };
  confirming.value = true;
}

async function loadInstanceOptions() {
  const e = ++optionsEpoch;
  optionsLoading.value = true;
  optionsError.value = '';
  try {
    const page = await adminApi.instances();
    if (!alive || e !== optionsEpoch) return;
    instanceOptions.value = page.items.map((i) => ({
      id: i.id,
      name: i.name || i.id,
    }));
  } catch (err) {
    if (alive && e === optionsEpoch) {
      optionsError.value = resourceOperationError(
        err,
        t,
        t('pickerLoadFailed'),
      );
      advancedOpen.value = true;
    }
  } finally {
    if (alive && e === optionsEpoch) optionsLoading.value = false;
  }
}

function openCreate(seed?: CatalogDistribution) {
  instance.value = seed?.instanceId || '';
  pid.value = '';
  vid.value = '';
  currentDistribution.value = seed?.distributionId || '';
  action.value = 'install';
  advancedOpen.value = false;
  createOpen.value = true;
  void loadInstanceOptions();
}

function onRecordCommand(cmd: string, row: CatalogDistribution) {
  if (cmd === 'detail') void openDetail(row);
  if (cmd === 'register') openCreate(row);
}

watch(currentDistribution, (id) => {
  if (!id) return;
  const hit = distributionOptions.value.find((d) => d.id === id);
  if (hit && !instance.value) instance.value = hit.instanceId;
});

async function openDetail(row: CatalogDistribution) {
  if (locked.value) return;
  const e = ++epoch;
  try {
    const result = await api.distribution(row.distributionId);
    if (!alive || e !== epoch) return;
    detail.value = result.data;
    drawerOpen.value = true;
    void enrich([result.data]);
  } catch (err) {
    if (alive) error.value = fail(err);
  }
}

async function distribute() {
  const p = pid.value.trim();
  const v = vid.value.trim();
  const target = instance.value.trim();
  const prior = currentDistribution.value.trim();
  const act = action.value;
  if (locked.value || !canRegister.value) return;
  busy.value = true;
  error.value = '';
  try {
    const [pack, version, existing] = await Promise.all([
      api.get(p),
      api.version(p, v),
      prior ? api.distribution(prior) : Promise.resolve(undefined),
    ]);
    if (!alive) return;
    const value = version.data;
    if (
      pack.data.kind !== props.kind ||
      value.kind !== props.kind ||
      value.packageId !== p ||
      value.id !== v ||
      (['install', 'enable'].includes(act) && value.state !== 'published') ||
      (existing &&
        (existing.data.instanceId !== target || !strongEtag(existing.etag)))
    )
      throw new Error('Invalid selection');
    const body = {
      instanceId: target,
      selections: [
        ...(existing?.data.selections.filter(
          (s) => s.identity.kind !== props.kind || s.identity.packageId !== p,
        ) ?? []),
        {
          identity: {
            tenantId: pack.data.tenantId,
            packageId: p,
            versionId: v,
            kind: props.kind,
            version: value.version,
            manifestDigest: value.digest,
          },
          action: act,
        },
      ],
    };
    const etag = existing?.etag ?? '"0"';
    const key = catalogKey();
    busy.value = false;
    prepare(
      `${t('distribute')} · ${target} · ${pack.data.name || p} ${value.version} · ${t(act)}`,
      () => api.distribute(body, etag, key),
    );
    createOpen.value = false;
  } catch (e) {
    if (alive) error.value = fail(e);
  } finally {
    if (alive) busy.value = false;
  }
}

async function execute() {
  const intent = pending.value;
  if (!intent || busy.value || props.disabled) return;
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
    ElMessage.success(t('accepted'));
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
    verifyNeeded.value = false;
  } catch (e) {
    if (alive) error.value = fail(e);
  }
}

watch(
  () => [props.kind, allowed.value, props.disabled] as const,
  () => {
    history.value = [];
    cursor.value = undefined;
    void load();
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  alive = false;
  ++epoch;
  ++enrichEpoch;
  ++optionsEpoch;
  pending.value = undefined;
  emit('locked', false);
});
</script>

<template>
  <section class="distribution-records" data-testid="distribution-records">
    <AdminTableToolbar>
      <template #filters>
        <span class="distribution-records__hint">{{
          t('distributionRecordsHint')
        }}</span>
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
          :disabled="locked || loading || !allowed"
          data-testid="distribute-create"
          @click="openCreate()"
        >
          {{ t('createDistribution') }}
        </ElButton>
      </template>
    </AdminTableToolbar>

    <p v-if="error && items.length > 0" role="alert">{{ error }}</p>
    <button v-if="verifyNeeded" type="button" @click="verify">
      {{ t('stepup') }}
    </button>
    <p v-if="pending?.started && !busy" role="status">
      {{ t('uncertain') }}
      <button type="button" @click="confirming = true">{{ t('retry') }}</button>
    </p>

    <AdminAsyncState
      v-if="!allowed"
      state="forbidden"
      :message="t('forbidden')"
    />
    <div
      v-else-if="firstLoad"
      class="resource-table-shell distribution-skeleton"
      role="status"
      aria-busy="true"
    >
      <div class="distribution-skeleton__head">
        <span v-for="n in 4" :key="n" class="admin-skeleton" />
      </div>
      <div v-for="r in 5" :key="r" class="distribution-skeleton__row">
        <span
          v-for="n in 4"
          :key="n"
          class="admin-skeleton"
          :style="{ width: n === 1 ? '65%' : '50%' }"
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
        :data="items"
        class="org-data-table"
        :empty-text="loading || error ? ' ' : t('emptyDistribution')"
      >
        <ElTableColumn :label="t('instance')" min-width="200">
          <template #default="{ row }">
            <button
              type="button"
              class="resource-name-cell__name"
              :disabled="locked"
              @click="openDetail(row as CatalogDistribution)"
            >
              {{ instanceLabel(row as CatalogDistribution) }}
            </button>
            <div
              v-if="!instanceResolved(row as CatalogDistribution)"
              class="distribution-records__id"
            >
              <AdminCopyableId
                :value="(row as CatalogDistribution).instanceId"
                compact
                :copy-label="t('copy')"
                :copied-label="t('copied')"
              />
            </div>
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('name')" min-width="240">
          <template #default="{ row }">
            <p
              v-for="(line, idx) in selectionSummary(
                row as CatalogDistribution,
              )"
              :key="idx"
              class="resource-attr"
            >
              {{ line.text }}
            </p>
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('status')" min-width="140">
          <template #default="{ row }">
            {{ statusLabel(row as CatalogDistribution) }}
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('actionsCol')" width="72" fixed="right">
          <template #default="{ row }">
            <ElDropdown
              trigger="click"
              :disabled="locked"
              @command="
                (cmd: string) =>
                  onRecordCommand(cmd, row as CatalogDistribution)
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
                  <ElDropdownItem v-if="allowed" command="register" divided>
                    {{ t('registerFromRecord') }}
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
        :item-count="items.length"
        :page="pageIndex"
        :page-size="pageSize"
        :page-size-options="[10, 20, 50, 100]"
        :summary="t('pageItems', { count: String(items.length) })"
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
      :title="t('createDistribution')"
      :locked="locked"
      width="600px"
      @close="createOpen = false"
    >
      <form
        data-testid="catalog-distribute"
        class="distribution-form"
        @submit.prevent="distribute"
      >
        <fieldset :disabled="locked || loading">
          <p v-if="optionsError" role="alert">{{ optionsError }}</p>
          <label>
            {{ t('instance') }}
            <ElSelect
              v-model="instance"
              filterable
              clearable
              :loading="optionsLoading"
              :disabled="locked || optionsLoading"
              :placeholder="t('selectInstance')"
              data-testid="distribute-instance-select"
              style="width: 100%"
            >
              <ElOption
                v-for="i in instanceOptions"
                :key="i.id"
                :label="i.name"
                :value="i.id"
              />
            </ElSelect>
          </label>

          <ResourcePicker
            v-model:package-id="pid"
            v-model:version-id="vid"
            :kind="kind"
            published-only
            dual
            :show-advanced-toggle="false"
            :disabled="locked || loading"
          />

          <div class="distribution-form__row">
            <label>
              {{ t('currentDistribution') }}
              <ElSelect
                v-model="currentDistribution"
                filterable
                clearable
                :placeholder="t('selectDistribution')"
                :disabled="locked"
                data-testid="distribute-current-select"
                style="width: 100%"
              >
                <ElOption
                  v-for="d in distributionOptions"
                  :key="d.id"
                  :label="d.label"
                  :value="d.id"
                />
              </ElSelect>
            </label>
            <label>
              {{ t('action') }}
              <select v-model="action" data-testid="distribute-action">
                <option
                  v-for="a in ['install', 'enable', 'disable', 'remove']"
                  :key="a"
                  :value="a"
                >
                  {{ t(a) }}
                </option>
              </select>
            </label>
          </div>

          <p class="distribution-form__note">
            {{ t('distributeRegisterNote') }}
          </p>

          <details
            class="distribution-advanced-fold"
            data-testid="distribute-advanced"
            :open="advancedOpen"
            @toggle="advancedOpen = ($event.target as HTMLDetailsElement).open"
          >
            <summary>{{ t('advancedConfig') }}</summary>
            <label>
              {{ t('instanceId') }}
              <input
                v-model="instance"
                data-testid="distribute-instance"
                :disabled="locked"
              />
            </label>
            <div class="distribution-form__row">
              <label>
                {{ t('packageId') }}
                <input
                  v-model="pid"
                  data-testid="assignment-package"
                  :disabled="locked"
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
            <label>
              {{ t('currentDistribution') }}
              <input
                v-model="currentDistribution"
                data-testid="distribute-current"
                :disabled="locked"
              />
            </label>
          </details>
        </fieldset>
      </form>
      <template #footer>
        <ElButton :disabled="locked" @click="createOpen = false">
          {{ t('cancel') }}
        </ElButton>
        <ElButton
          type="primary"
          :disabled="locked || loading || !canRegister"
          data-testid="distribute-submit"
          @click="distribute"
        >
          {{ t('distribute') }}
        </ElButton>
      </template>
    </AdminFormDialog>

    <AdminDetailDrawer
      :open="drawerOpen && !!detail"
      :title="t('distributionResult')"
      :locked="locked"
      size="560px"
      @close="
        drawerOpen = false;
        detail = undefined;
      "
    >
      <template v-if="detail">
        <dl class="distribution-detail-dl">
          <dt>{{ t('instance') }}</dt>
          <dd>{{ instanceLabel(detail) }}</dd>
          <dt>{{ t('status') }}</dt>
          <dd>{{ statusLabel(detail) }}</dd>
          <dt>{{ t('targetOwner') }}</dt>
          <dd>
            <AdminCopyableId
              :value="detail.ownerId"
              compact
              :copy-label="t('copy')"
              :copied-label="t('copied')"
            />
          </dd>
          <dt>{{ t('distributionRevision') }}</dt>
          <dd>{{ detail.selectionRevision }} / {{ detail.generation }}</dd>
        </dl>
        <h3>{{ t('name') }}</h3>
        <ul>
          <li
            v-for="s in detail.selections"
            :key="s.identity.packageId + s.identity.versionId"
          >
            {{ t(s.identity.kind) }} ·
            {{ packageNames[s.identity.packageId] || s.identity.packageId }}
            · v{{ s.identity.version }} · {{ t(s.action) }}
          </li>
        </ul>
        <details>
          <summary>{{ t('advancedIds') }}</summary>
          <p>
            <AdminCopyableId
              :value="detail.distributionId"
              compact
              :copy-label="t('copy')"
              :copied-label="t('copied')"
            />
          </p>
          <p>
            <AdminCopyableId
              :value="detail.instanceId"
              compact
              :copy-label="t('copy')"
              :copied-label="t('copied')"
            />
          </p>
        </details>
        <h3>{{ t('reports') }}</h3>
        <p v-if="!detail.reports.length">{{ t('awaitingReports') }}</p>
        <ul v-else>
          <li
            v-for="r in detail.reports"
            :key="r.clientId + r.identity.versionId"
          >
            {{ r.clientId }} · {{ t(r.reportSource) }} · {{ t(r.state) }} ·
            {{ r.observedAt }}
          </li>
        </ul>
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
.distribution-records {
  display: grid;
  gap: 12px;
}
.distribution-records__hint {
  color: var(--auriga-muted);
  font-size: 12px;
}
.distribution-records__id {
  margin-top: 4px;
}
.distribution-skeleton {
  padding: 12px 16px 8px;
}
.distribution-skeleton__head,
.distribution-skeleton__row {
  display: grid;
  grid-template-columns: 1.4fr 2fr 1fr 0.5fr;
  gap: 12px;
  align-items: center;
  min-height: 48px;
}
.distribution-skeleton__head {
  border-bottom: 1px solid var(--auriga-border);
  margin-bottom: 4px;
  min-height: 40px;
}
.distribution-skeleton .admin-skeleton {
  height: 12px;
  border-radius: 4px;
}
.distribution-form > fieldset {
  display: grid;
  gap: 12px;
  border: 0;
  padding: 0;
  margin: 0;
}
.distribution-form__row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px 16px;
}
.distribution-form label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
}
.distribution-form select,
.distribution-form input {
  min-height: 32px;
  padding: 6px 10px;
  border: 1px solid var(--auriga-border);
  border-radius: 6px;
  background: var(--auriga-surface);
  color: var(--auriga-text);
}
.distribution-form__note {
  margin: 0;
  color: var(--auriga-muted);
  font-size: 12px;
  line-height: 1.45;
}
.distribution-advanced-fold {
  border-top: 1px solid var(--auriga-border);
  padding-top: 10px;
}
.distribution-advanced-fold summary {
  cursor: pointer;
  color: var(--auriga-muted);
  font-size: 13px;
  margin-bottom: 10px;
}
.distribution-advanced-fold label {
  margin-bottom: 10px;
}
.distribution-detail-dl {
  display: grid;
  grid-template-columns: 140px 1fr;
  gap: 8px 12px;
  margin: 0 0 16px;
}
.distribution-detail-dl dt {
  color: var(--auriga-muted);
  font-size: 12px;
}
.distribution-detail-dl dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.resource-attr {
  margin: 0;
  font-size: 13px;
}
@media (max-width: 640px) {
  .distribution-form__row {
    grid-template-columns: 1fr;
  }
}
</style>
