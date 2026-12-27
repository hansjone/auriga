<script setup lang="ts">
import AdminPageSummary from '../../admin/ui/AdminPageSummary.vue';
import {
  computed,
  nextTick,
  onBeforeUnmount,
  ref,
  shallowRef,
  watch,
} from 'vue';
import { useRoute } from 'vue-router';
import { isApiError } from '@auriga/shared';
import { aiUsageApi } from '../../admin/aiUsageApi';
import { readUsageWindow, usageDays } from '../../admin/usageWindow';
import { adminApi } from '../../admin/api';
import { relayApi, type RelayKey, type Usage } from '../../admin/relayApi';
import { requestStepUp } from '../../admin/stepUp';
import { useRelayI18n } from './relayMessages';
import UsageSummary from './UsageSummary.vue';
import UsageRecords from './UsageRecords.vue';
import { shortId, useMemberNames } from './relayFormat';
import ModelsModuleShell from '../../admin/ui/ModelsModuleShell.vue';
import AdminEmptyState from '../../admin/ui/AdminEmptyState.vue';
import { ElButton } from 'element-plus';
import './modelUsage.css';
import './relayManagement.css';
import '../../admin/org-module.css';
const { t } = useRelayI18n();
const route = useRoute();
const members = useMemberNames();
const TENANT = '__tenant';
const tenant = computed(() => target.value === TENANT);
const period = ref(7),
  page = ref(0),
  model = ref(''),
  outcome = ref<Usage['outcome'] | ''>(''),
  since = ref(0),
  complete = ref(true);
const history = ref<(string | undefined)[]>([undefined]);
const directoryFailed = ref(false);
const MANUAL = '__manual';
const keys = shallowRef<RelayKey[]>([]),
  target = ref(TENANT);
const memberKeys = computed(() =>
  keys.value
    .filter((k) => k.source === 'member')
    .sort((a, b) =>
      members.keyLabel(a).localeCompare(members.keyLabel(b), undefined),
    ),
);
const externalKeys = computed(() =>
  keys.value
    .filter((k) => k.source !== 'member')
    .sort((a, b) => a.name.localeCompare(b.name, undefined)),
);
const manual = computed(() => target.value === MANUAL);
const kind = ref<'accountId' | 'keyId'>('accountId'),
  identifier = ref(''),
  rows = shallowRef<Usage[]>([]),
  loading = ref(false),
  error = ref(''),
  snapshot = ref(''),
  total = ref<number>(),
  next = ref<string>(),
  verify = ref(false);
const models = computed(() =>
  [...new Set(rows.value.map((r) => r.modelId))].sort(),
);
const request = ref('');
const normalizedRequest = computed(() => request.value.trim().toLowerCase());
function clearFilters() {
  model.value = '';
  outcome.value = '';
  request.value = '';
}
const filtered = computed(() =>
  rows.value.filter(
    (r) =>
      (!model.value || r.modelId === model.value) &&
      (!outcome.value || r.outcome === outcome.value) &&
      (!normalizedRequest.value ||
        r.requestId.toLowerCase().includes(normalizedRequest.value) ||
        shortId(r.requestId).toLowerCase() === normalizedRequest.value),
  ),
);
const visibleRows = computed(() =>
  period.value
    ? filtered.value.slice(page.value * 50, (page.value + 1) * 50)
    : rows.value,
);
const trend = computed(() =>
  usageDays(filtered.value, since.value, period.value),
);
const subjects = computed(
  () => new Map(externalKeys.value.map((k) => [k.id, k.name])),
);
function subject(id: string) {
  return subjects.value.get(id) ?? members.memberName(id);
}
watch([model, outcome, request], () => {
  page.value = 0;
});
let generation = 0,
  alive = true,
  controller: InstanceType<typeof globalThis.AbortController> | undefined;
function reset() {
  generation++;
  clearFilters();
  page.value = 0;
  history.value = [undefined];
  controller?.abort();
  rows.value = [];
  total.value = undefined;
  next.value = undefined;
  snapshot.value = '';
  error.value = '';
  verify.value = false;
  loading.value = false;
}
watch([kind, identifier, period, target], reset, { flush: 'sync' });
onBeforeUnmount(() => {
  alive = false;
  reset();
});
watch(
  target,
  (value) => {
    if (value === MANUAL || value === TENANT) {
      identifier.value = '';
      return;
    }

    kind.value = 'keyId';
    identifier.value = value;
  },
  { flush: 'sync' },
);
async function loadDirectory(
  permissions: string[],
  signal: globalThis.AbortSignal,
) {
  if (permissions.includes('org.members.read')) {
    if (!members.names.value.size) void members.load(signal);
  } else members.names.value = new Map();
  directoryFailed.value = !permissions.includes('ai.providers.read');
  if (directoryFailed.value) {
    keys.value = [];
    return;
  }
  if (keys.value.length) return;
  try {
    const result = await relayApi.keys(signal);
    if (!signal.aborted) keys.value = result.items;
  } catch {
    if (!signal.aborted) directoryFailed.value = true;
  }
}
watch(
  () => route.query.key,
  async (key) => {
    reset();
    const preset = typeof key === 'string' ? key : '';
    target.value =
      preset && /^[0-9a-f-]{36}$/.test(preset)
        ? preset
        : preset
          ? MANUAL
          : TENANT;
    period.value = preset ? 0 : 7;
    if (preset) {
      kind.value = 'keyId';
      identifier.value = preset;
    }
    await nextTick();
    if (alive) await query();
  },
  { immediate: true },
);
function move(index: number) {
  if (period.value) {
    page.value = index;
    return;
  }
  if (index > page.value) history.value[index] = next.value;
  void query(index);
}
let retryPage = 0;
async function query(index = 0) {
  if (loading.value) return;
  const value = identifier.value.trim();
  if (
    !tenant.value &&
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
      value,
    )
  ) {
    error.value = t('invalid');
    return;
  }
  retryPage = index;
  if (!index) history.value = [undefined];
  clearFilters();
  const version = ++generation;
  controller?.abort();
  controller = new globalThis.AbortController();
  const signal = controller.signal;
  loading.value = true;
  error.value = '';
  verify.value = false;
  rows.value = [];
  total.value = undefined;
  snapshot.value = '';
  next.value = undefined;
  try {
    const membership = await adminApi.membership();
    signal.throwIfAborted();
    if (!membership.permissions.includes('ai.usage.admin')) {
      keys.value = [];
      members.names.value = new Map();
      error.value = t('forbidden');
      return;
    }
    void loadDirectory(membership.permissions, signal);
    const read = (cursor?: string) =>
      tenant.value
        ? aiUsageApi.page(cursor, signal, period.value ? 200 : 50)
        : relayApi.usage(kind.value, value, cursor, signal);
    if (period.value) {
      const result = await readUsageWindow(read, signal, period.value, 50);
      if (!alive || version !== generation) return;
      rows.value = result.rows;
      since.value = result.since;
      complete.value = result.complete;
    } else {
      const result = await read(history.value[index]);
      if (!alive || version !== generation) return;
      rows.value = result.items;
      total.value =
        'total' in result && typeof result.total === 'number'
          ? result.total
          : undefined;
      next.value = result.nextCursor;
    }
    if (alive && version === generation) {
      page.value = index;
      snapshot.value = new Date().toISOString();
    }
  } catch (e) {
    if (alive && version === generation) {
      if (isApiError(e) && (e.status === 401 || e.status === 403)) {
        controller?.abort();
        keys.value = [];
        members.names.value = new Map();
      }
      verify.value = isApiError(e) && e.problem.code === 'iam.step_up_required';
      error.value = t(
        verify.value
          ? 'stepup'
          : isApiError(e) && (e.status === 401 || e.status === 403)
            ? 'forbidden'
            : 'failed',
      );
    }
  } finally {
    if (alive && version === generation) loading.value = false;
  }
}
async function verifyAndQuery() {
  const current = generation;
  try {
    await requestStepUp();
    if (alive && current === generation) await query(retryPage);
  } catch {
    if (alive && current === generation) error.value = t('stepup');
  }
}
</script>
<template>
  <ModelsModuleShell>
    <section class="model-usage">
      <p>{{ t('ledger.scope') }}</p>
      <form class="usage-query" @submit.prevent="query()">
        <label class="org-filter usage-query__target">
          <select
            v-model="target"
            name="usageTarget"
            :aria-label="t('selector')"
          >
            <option :value="TENANT">{{ t('ledger.tenant') }}</option>
            <option
              v-if="!manual && !tenant && !keys.some((k) => k.id === target)"
              :value="target"
            >
              {{ target }}
            </option>
            <optgroup v-if="memberKeys.length" :label="t('memberKeys')">
              <option v-for="k in memberKeys" :key="k.id" :value="k.id">
                {{ members.keyLabel(k) }}
              </option>
            </optgroup>
            <optgroup v-if="externalKeys.length" :label="t('externalKeys')">
              <option v-for="k in externalKeys" :key="k.id" :value="k.id">
                {{ k.name }}{{ k.active ? '' : ' · ' + t('inactive') }}
              </option>
            </optgroup>
            <option :value="MANUAL">{{ t('usageAdvanced') }}</option>
          </select>
        </label>
        <template v-if="manual">
          <label class="org-filter">
            <select
              v-model="kind"
              name="usageKind"
              :aria-label="t(kind === 'accountId' ? 'member' : 'keys')"
            >
              <option value="accountId">{{ t('member') }}</option>
              <option value="keyId">{{ t('keys') }}</option>
            </select>
          </label>
          <label class="org-filter usage-query__id">
            <input
              v-model="identifier"
              name="usageId"
              required
              :placeholder="t(kind === 'accountId' ? 'account' : 'keyId')"
              :aria-label="t(kind === 'accountId' ? 'account' : 'keyId')"
            />
          </label>
        </template>
        <label class="org-filter"
          ><select
            v-model="period"
            name="usagePeriod"
            :aria-label="t('ledger.window')"
          >
            <option :value="1">{{ t('ledger.today') }}</option>
            <option v-for="n in [7, 30]" :key="n" :value="n">
              {{ t('ledger.days', { n }) }}
            </option>
            <option :value="0">{{ t('ledger.history') }}</option>
          </select></label
        >
        <ElButton
          type="primary"
          native-type="submit"
          :disabled="loading || (!tenant && !identifier)"
        >
          {{ t('query') }}
        </ElButton>
      </form>
      <p v-if="directoryFailed">{{ t('ledger.directory') }}</p>
      <p v-if="loading" role="status">{{ t('loading') }}</p>
      <p v-if="error" class="relay-error" role="alert">{{ error }}</p>
      <ElButton v-if="verify" :disabled="loading" @click="verifyAndQuery">
        {{ t('verify') }}
      </ElButton>
      <AdminEmptyState
        v-else-if="!snapshot && !loading && !error"
        :message="t('usageGuideEmpty')"
      />
      <template v-else-if="snapshot">
        <template v-if="period">
          <h2>
            {{
              t('ledger.windowTotal', {
                from: new Date(since).toISOString().slice(0, 10),
                to: trend[trend.length - 1]?.day,
              })
            }}
          </h2>
          <p v-if="!complete" role="alert">{{ t('ledger.incomplete') }}</p>
          <div v-if="rows.length" class="usage-query">
            <label class="org-filter"
              >{{ t('ledger.model') }}
              <select v-model="model" name="usageModel">
                <option value="">{{ t('ledger.all') }}</option>
                <option v-for="name in models" :key="name" :value="name">
                  {{ name }}
                </option>
              </select>
            </label>
            <label class="org-filter"
              >{{ t('ledger.outcome') }}
              <select v-model="outcome" name="usageOutcome">
                <option value="">{{ t('ledger.all') }}</option>
                <option value="reserved">{{ t('ledger.reserved') }}</option>
                <option value="dispatching">
                  {{ t('ledger.dispatching') }}
                </option>
                <option value="completed">{{ t('ledger.completed') }}</option>
                <option value="failed">{{ t('ledger.failedState') }}</option>
                <option value="cancelled">{{ t('ledger.cancelled') }}</option>
                <option value="unknown">
                  {{ t('ledger.unknownOutcome') }}
                </option>
              </select>
            </label>
            <label class="org-filter usage-query__request">
              {{ t('ledger.search') }}
              <input
                v-model="request"
                type="search"
                name="usageRequest"
                :placeholder="t('ledger.searchHint')"
                autocomplete="off"
                spellcheck="false"
                maxlength="64"
              />
            </label>
            <ElButton
              v-if="model || outcome || request"
              data-test="clear-usage-filters"
              @click="clearFilters"
              >{{ t('ledger.clear') }}</ElButton
            >
          </div>
          <UsageSummary v-if="filtered.length" :rows="filtered" />
          <details v-if="complete && filtered.length">
            <summary>{{ t('ledger.daily') }}</summary>
            <div class="usage-table">
              <table>
                <thead>
                  <tr>
                    <th v-for="day in trend" :key="day.day">{{ day.day }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td v-for="day in trend" :key="day.day">
                      {{ day.requests }}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </details>
        </template>
        <p data-testid="usage-snapshot">
          {{ t('pageSummary', { count: visibleRows.length }) }}
        </p>
        <p v-if="!period" class="muted org-filter-hint">
          {{ t('pageScopeHint') }}
        </p>
        <AdminEmptyState
          v-if="!rows.length && (!period || complete)"
          :message="t('empty')"
        />
        <AdminEmptyState
          v-if="period && rows.length && !filtered.length"
          :message="t('ledger.empty')"
        />
        <template v-if="visibleRows.length">
          <UsageSummary v-if="!period" :rows="rows" />
          <UsageRecords :rows="visibleRows" :member-name="subject" />
        </template>
        <div class="usage-query">
          <AdminPageSummary
            :total="period ? (complete ? filtered.length : undefined) : total"
            :page-size="50"
          />
          <span v-if="visibleRows.length">{{
            t('ledger.page', { n: page + 1 })
          }}</span>
          <ElButton v-if="page" :disabled="loading" @click="move(page - 1)">{{
            t('ledger.previous')
          }}</ElButton>
          <ElButton
            v-if="period ? (page + 1) * 50 < filtered.length : next"
            :disabled="loading"
            @click="move(page + 1)"
          >
            {{ t('next') }}
          </ElButton>
        </div>
      </template>
    </section>
  </ModelsModuleShell>
</template>

<style scoped>
.model-usage {
  grid-template-columns: minmax(0, 1fr);
}
.model-usage details,
.model-usage select {
  min-width: 0;
  max-width: 100%;
}
.model-usage summary {
  cursor: pointer;
}
.model-usage :deep(.usage-summary dd) {
  overflow-wrap: anywhere;
}
.usage-query {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 10px;
  margin-bottom: 12px;
  max-width: 100%;
}
.usage-query__target {
  min-width: 14rem;
  max-width: 28rem;
  flex: 1 1 14rem;
}
.usage-query__request {
  min-width: 0;
  flex: 1 1 14rem;
  max-width: 24rem;
}
.usage-query__id {
  min-width: 12rem;
  flex: 1 1 12rem;
}
.usage-query :deep(select),
.usage-query :deep(input) {
  width: 100%;
  min-width: 0;
}
</style>
