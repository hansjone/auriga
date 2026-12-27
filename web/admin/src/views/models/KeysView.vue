<script setup lang="ts">
import {
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
} from 'vue';
import {
  relayApi,
  type RelayKey,
  type RelayKeyInput,
  type RelayPool,
} from '../../admin/relayApi';
import ActionConfirm from '../../admin/ActionConfirm.vue';
import RelayWriteHint from './RelayWriteHint.vue';
import RelayFormError from './RelayFormError.vue';
import AdminDetailDrawer from '../../admin/ui/AdminDetailDrawer.vue';
import AdminTableToolbar from '../../admin/ui/AdminTableToolbar.vue';
import AdminRefreshIcon from '../../admin/ui/AdminRefreshIcon.vue';
import AdminCopyableId from '../../admin/ui/AdminCopyableId.vue';
import ModelsModuleShell from '../../admin/ui/ModelsModuleShell.vue';
import { useRelayI18n } from './relayMessages';
import { useRelayUi } from './relayUi';
import { useRelayWriteIntent, type RelayWriteAction } from './relayWriteIntent';
import {
  formatUsd,
  microsFromUsd,
  usdFromMicros,
  useMemberNames,
} from './relayFormat';
import { ElButton, ElSwitch } from 'element-plus';
import './modelUsage.css';
import './relayManagement.css';
import '../../admin/org-module.css';
const { t } = useRelayI18n();
const ui = useRelayUi(t, { separateReadError: true });
const writeIntent = useRelayWriteIntent(ui);
const { unresolved } = writeIntent;
const { loading, busy, error, notice } = ui;
const pageError = computed(() => error.value || ui.readError.value);
const members = useMemberNames();
const budgetUsd = ref<number | ''>(0);
const keys = shallowRef<RelayKey[]>([]),
  pools = shallowRef<RelayPool[]>([]),
  editing = ref(false),
  selected = ref<RelayKey>();
const draft = ref<RelayKeyInput>({
    name: '',
    active: true,
    monthlyBudgetMicros: 0,
    requestsPerMinute: 0,
    maxConcurrency: 0,
    maxInFlightTokens: 0,
    models: [],
  }),
  allModels = ref(false);
const issued = ref(''),
  modelSearch = ref('');
const sourceFilter = ref<'all' | 'member' | 'external'>('all');
const filteredKeys = computed(() => {
  if (sourceFilter.value === 'all') return keys.value;
  return keys.value.filter((row) =>
    sourceFilter.value === 'member'
      ? row.source === 'member'
      : row.source !== 'member',
  );
});
const publishedPools = computed(() => pools.value.filter((p) => p.enabled));
const visibleModels = computed(() =>
  publishedPools.value.filter((p) =>
    p.id.toLowerCase().includes(modelSearch.value.toLowerCase()),
  ),
);
const historicalModels = computed(() =>
  draft.value.models.filter(
    (id) => id !== '*' && !publishedPools.value.some((p) => p.id === id),
  ),
);
const selectedModels = computed(() =>
  draft.value.models.filter((id) => id !== '*'),
);
function selectVisibleModels() {
  draft.value.models = [
    ...new Set([
      ...selectedModels.value,
      ...visibleModels.value.map((p) => p.id),
    ]),
  ];
}
function removeModel(id: string) {
  draft.value.models = draft.value.models.filter((v) => v !== id);
}
watch(allModels, (allowed) => {
  if (!allowed)
    draft.value.models = draft.value.models.filter((v) => v !== '*');
});
const pending = shallowRef<RelayWriteAction>();
function canPrepare() {
  if (busy.value || pending.value) return false;
  if (unresolved.value) {
    error.value = t('writeUncertain');
    return false;
  }
  error.value = '';
  return true;
}
function clearFormAlert() {
  if (!pending.value && !busy.value && !unresolved.value) error.value = '';
}
watch(
  [draft, allModels, budgetUsd],
  () => {
    if (editing.value) clearFormAlert();
  },
  { deep: true, flush: 'sync' },
);
function dismissEditor() {
  if (pending.value || busy.value) return;
  clearFormAlert();
  editing.value = false;
}
function hide() {
  issued.value = '';
}
watch(
  () => ui.can('ai.providers.read'),
  (allowed) => {
    if (!allowed) {
      hide();
      keys.value = [];
      pools.value = [];
      editing.value = false;
      writeIntent.reset();
      pending.value = undefined;
    }
  },
);
watch(
  () => ui.can('ai.providers.write'),
  (allowed) => {
    if (!allowed) hide();
  },
);
onBeforeUnmount(() => {
  hide();
  pending.value = undefined;
});
async function load(preserve = false) {
  if (!preserve) hide();
  const result = await ui.read('ai.providers.read', () =>
    Promise.all([relayApi.keys(ui.signal), relayApi.pools(ui.signal)]),
  );
  if (result) {
    if (ui.can('org.members.read')) void members.load(ui.signal);
    else members.names.value = new Map();
    keys.value = result[0].items;
    pools.value = result[1].items;
  }
}
onMounted(() => {
  void load();
});
function edit(row?: RelayKey) {
  if (!canPrepare()) return;
  writeIntent.reset();
  modelSearch.value = '';
  hide();
  selected.value = row;
  draft.value = row
    ? {
        name: row.name,
        active: row.active,
        monthlyBudgetMicros: row.monthlyBudgetMicros,
        requestsPerMinute: row.requestsPerMinute,
        maxConcurrency: row.maxConcurrency ?? 0,
        maxInFlightTokens: row.maxInFlightTokens ?? 0,
        meteringOnly: row.meteringOnly ?? false,
        models: [...row.models],
      }
    : {
        name: '',
        active: true,
        monthlyBudgetMicros: 0,
        requestsPerMinute: 0,
        maxConcurrency: 0,
        maxInFlightTokens: 0,
        meteringOnly: false,
        models: [],
      };
  budgetUsd.value = row ? usdFromMicros(row.monthlyBudgetMicros) : 0;
  allModels.value = !!draft.value.models.includes('*');
  editing.value = true;
}
function input(): RelayKeyInput | undefined {
  const budget = draft.value.meteringOnly
    ? draft.value.monthlyBudgetMicros
    : microsFromUsd(budgetUsd.value);
  if (
    !draft.value.name.trim() ||
    draft.value.name.trim() !== draft.value.name
  ) {
    error.value = t('invalidKeyName');
    return;
  }
  if (!allModels.value && !draft.value.models.length) {
    error.value = t('invalidKeyModels');
    return;
  }
  if (budget === null) {
    error.value = t('invalidKeyLimits');
    return;
  }
  const body = {
    ...draft.value,
    monthlyBudgetMicros: budget,
    models: allModels.value ? ['*'] : [...draft.value.models],
  };
  if (
    !Number.isSafeInteger(body.monthlyBudgetMicros) ||
    body.monthlyBudgetMicros < 0 ||
    body.monthlyBudgetMicros > Number.MAX_SAFE_INTEGER ||
    !Number.isSafeInteger(body.requestsPerMinute) ||
    body.requestsPerMinute < 0 ||
    body.requestsPerMinute > 1000000 ||
    !Number.isSafeInteger(body.maxConcurrency) ||
    (body.maxConcurrency ?? 0) < 0 ||
    (body.maxConcurrency ?? 0) > 100 ||
    !Number.isSafeInteger(body.maxInFlightTokens) ||
    (body.maxInFlightTokens ?? 0) < 0 ||
    (body.maxInFlightTokens ?? 0) > 1073741824
  ) {
    error.value = t('invalidKeyLimits');
    return;
  }
  return body;
}
function ask() {
  if (!canPrepare()) return;
  const body = input();
  if (!body) return;
  hide();
  const row = selected.value;
  const message =
    t(row ? 'confirmSave' : 'confirmIssue', { name: body.name }) +
    (row && row.active !== body.active ? ' ' + t('revokeNote') : '');
  pending.value = row
    ? writeIntent.createAction(
        'ai.providers.write',
        message,
        () => relayApi.updateKey(row.id, body, ui.signal),
        () => {
          editing.value = false;
        },
        () => load(true),
      )
    : writeIntent.createAction(
        'ai.providers.write',
        message,
        (key) => relayApi.createKey(body, key, ui.signal),
        (result) => {
          issued.value = result.secret;
          editing.value = false;
        },
        () => load(true),
      );
}
function revoke(row: RelayKey) {
  if (!canPrepare()) return;
  hide();
  const body: RelayKeyInput = {
    name: row.name,
    active: false,
    monthlyBudgetMicros: row.monthlyBudgetMicros,
    requestsPerMinute: row.requestsPerMinute,
    maxConcurrency: row.maxConcurrency ?? 0,
    maxInFlightTokens: row.maxInFlightTokens ?? 0,
    meteringOnly: row.meteringOnly ?? false,
    models: [...row.models],
  };
  pending.value = writeIntent.createAction(
    'ai.providers.write',
    t('confirmRevoke', {
      name: members.keyLabel(row),
    }),
    () => relayApi.updateKey(row.id, body, ui.signal),
    () => {
      editing.value = false;
    },
    () => load(true),
  );
}
async function confirm() {
  const action = pending.value;
  if (!action || busy.value) return;
  try {
    await action.run();
  } finally {
    pending.value = undefined;
  }
}
</script>
<template>
  <ModelsModuleShell>
    <section class="model-usage relay-keys">
      <AdminTableToolbar>
        <template #filters>
          <label class="org-filter">
            {{ t('source') }}
            <select v-model="sourceFilter" name="keySourceFilter">
              <option value="all">{{ t('sourceAll') }}</option>
              <option value="member">{{ t('memberKeys') }}</option>
              <option value="external">{{ t('externalKeys') }}</option>
            </select>
          </label>
        </template>
        <template #actions>
          <ElButton :disabled="loading || busy || !!pending" @click="load()">
            <AdminRefreshIcon />
            {{ t('refresh') }}
          </ElButton>
          <ElButton
            type="primary"
            data-testid="new-key"
            :disabled="
              loading ||
              busy ||
              !!pending ||
              !!unresolved ||
              !ui.can('ai.providers.write')
            "
            @click="edit()"
          >
            {{ t('createKey') }}
          </ElButton>
        </template>
      </AdminTableToolbar>

      <p v-if="pageError && !editing && filteredKeys.length" role="alert">
        {{ pageError }}
      </p>
      <p v-if="notice" role="status">{{ notice }}</p>
      <p v-if="loading" role="status">{{ t('loading') }}</p>
      <RelayWriteHint
        v-if="unresolved && !editing"
        :disabled="busy || !!pending || !ui.can(unresolved.permission)"
        @retry="pending = unresolved"
      />

      <aside v-if="issued" data-sensitive class="relay-issued">
        <h2>{{ t('issued') }}</h2>
        <input
          :value="issued"
          data-testid="issued-key"
          readonly
          autocomplete="off"
          :aria-label="t('keys')"
        />
        <p>{{ t('issuedNote') }}</p>
        <ElButton data-testid="hide-key" @click="hide">
          {{ t('clearSecret') }}
        </ElButton>
      </aside>

      <div class="usage-table org-table-panel">
        <table class="org-data-table">
          <thead>
            <tr>
              <th>{{ t('name') }}</th>
              <th>{{ t('source') }}</th>
              <th>{{ t('budget') }}</th>
              <th>{{ t('rpm') }}</th>
              <th>{{ t('models') }}</th>
              <th>{{ t('status') }}</th>
              <th>{{ t('actions') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="loading && !filteredKeys.length">
              <td colspan="7">
                <p class="admin-empty-state" role="status">
                  {{ t('loading') }}
                </p>
              </td>
            </tr>
            <tr v-else-if="pageError && !editing && !filteredKeys.length">
              <td colspan="7">
                <p class="admin-empty-state" role="alert">{{ pageError }}</p>
              </td>
            </tr>
            <tr v-else-if="!filteredKeys.length">
              <td colspan="7">
                <p class="admin-empty-state" role="status">
                  {{
                    keys.length && sourceFilter !== 'all'
                      ? t('filterEmpty')
                      : t('empty')
                  }}
                </p>
              </td>
            </tr>
            <tr v-for="row in filteredKeys" :key="row.id">
              <td>
                <div class="relay-strong">{{ members.keyLabel(row) }}</div>
                <AdminCopyableId
                  :value="row.id"
                  compact
                  :copy-label="t('copy')"
                  :copied-label="t('copied')"
                />
              </td>
              <td>{{ t(row.source === 'member' ? 'member' : 'external') }}</td>
              <td>
                {{
                  row.meteringOnly
                    ? t('meteringOnly')
                    : (formatUsd(row.monthlyBudgetMicros) ?? t('unknown'))
                }}
              </td>
              <td>
                {{
                  row.meteringOnly || !row.requestsPerMinute
                    ? t('unlimited')
                    : row.requestsPerMinute
                }}
              </td>
              <td :title="row.models.join(', ')">
                {{
                  row.models.includes('*')
                    ? t('allModels')
                    : row.models.join(', ')
                }}
              </td>
              <td>
                <span
                  class="relay-badge"
                  :data-state="row.active ? 'on' : 'off'"
                  >{{ t(row.active ? 'active' : 'inactive') }}</span
                >
              </td>
              <td class="relay-row-actions">
                <RouterLink
                  v-if="ui.can('audit.events.read')"
                  class="relay-link"
                  :to="{
                    path: '/audit',
                    query: {
                      q: row.source === 'member' ? row.accountId : row.id,
                    },
                  }"
                  >{{ t('ledger.audit') }}</RouterLink
                >
                <RouterLink
                  v-if="ui.can('ai.usage.admin')"
                  class="relay-link"
                  data-testid="key-usage"
                  :to="{ path: '/models/usage', query: { key: row.id } }"
                  >{{ t('usage') }}</RouterLink
                >
                <button
                  data-testid="edit-key"
                  :disabled="
                    busy ||
                    !!pending ||
                    !!unresolved ||
                    !ui.can('ai.providers.write')
                  "
                  @click="edit(row)"
                >
                  {{ t('edit') }}
                </button>
                <button
                  data-testid="revoke-key"
                  :disabled="
                    busy ||
                    !!pending ||
                    !!unresolved ||
                    !row.active ||
                    !ui.can('ai.providers.write')
                  "
                  @click="revoke(row)"
                >
                  {{ t('revoke') }}
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <AdminDetailDrawer
        :open="editing"
        :locked="busy || !!pending || !!unresolved"
        :title="t(selected ? 'edit' : 'createKey')"
        size="600px"
        @close="dismissEditor"
      >
        <form v-if="editing" data-testid="key-form" @submit.prevent="ask">
          <RelayWriteHint
            v-if="unresolved"
            :disabled="busy || !!pending || !ui.can(unresolved.permission)"
            @retry="pending = unresolved"
          />
          <fieldset
            class="relay-key-form"
            :disabled="busy || !!pending || !!unresolved"
          >
            <section class="relay-form-section">
              <h3>{{ t('keyFormBasic') }}</h3>
              <div class="relay-form-row">
                <label class="relay-form-grow"
                  >{{ t('name')
                  }}<input
                    v-model="draft.name"
                    name="keyName"
                    :disabled="selected?.source === 'member'"
                    required
                    maxlength="128"
                /></label>
                <div class="relay-form-switch">
                  <span id="key-active-label">{{ t('enabled') }}</span>
                  <ElSwitch
                    v-model="draft.active"
                    name="keyActive"
                    aria-labelledby="key-active-label"
                  />
                </div>
              </div>
              <label
                v-if="selected?.source === 'member'"
                class="relay-key-check"
              >
                <input
                  v-model="draft.meteringOnly"
                  name="memberMeteringOnly"
                  type="checkbox"
                />
                <span>{{ t('meteringOnly') }}</span>
              </label>
              <p
                v-if="selected?.source === 'member'"
                class="muted org-filter-hint"
              >
                {{ t('meteringOnlyNote') }}
              </p>
            </section>

            <section
              class="relay-form-section"
              :class="{ 'relay-limits--muted': draft.meteringOnly }"
            >
              <h3>{{ t('keyFormLimits') }}</h3>
              <div class="relay-form-grid-2">
                <label
                  >{{ t('budget')
                  }}<input
                    v-model.number="budgetUsd"
                    name="keyBudget"
                    type="number"
                    min="0"
                    step="0.000001"
                    max="9007199254.740991"
                    :disabled="draft.meteringOnly"
                    required
                /></label>
                <label
                  >{{ t('rpm')
                  }}<input
                    v-model.number="draft.requestsPerMinute"
                    name="keyRpm"
                    type="number"
                    min="0"
                    max="1000000"
                    :disabled="draft.meteringOnly"
                    required
                /></label>
                <label
                  >{{ t('concurrency')
                  }}<input
                    v-model.number="draft.maxConcurrency"
                    name="keyConcurrency"
                    type="number"
                    min="0"
                    max="100"
                    :disabled="draft.meteringOnly"
                    required
                /></label>
                <label
                  >{{ t('inFlightTokens')
                  }}<input
                    v-model.number="draft.maxInFlightTokens"
                    name="keyInFlightTokens"
                    type="number"
                    min="0"
                    max="1073741824"
                    :disabled="draft.meteringOnly"
                    required
                /></label>
              </div>
              <p class="muted org-filter-hint">{{ t('budgetNote') }}</p>
              <p class="muted org-filter-hint">{{ t('limitNote') }}</p>
              <p
                v-if="budgetUsd === 0 && !draft.meteringOnly"
                class="relay-hint"
                role="note"
              >
                {{ t('keyZeroBudget') }}
              </p>
            </section>

            <section class="relay-form-section">
              <h3>{{ t('keyFormModels') }}</h3>
              <div class="relay-model-mode" role="radiogroup">
                <label class="relay-key-radio">
                  <input
                    type="radio"
                    name="allModels"
                    value="all"
                    :checked="allModels"
                    @change="allModels = true"
                  />
                  <span>{{ t('keyModelsModeAll') }}</span>
                </label>
                <label class="relay-key-radio">
                  <input
                    type="radio"
                    name="allModels"
                    value="selected"
                    data-testid="key-models-selected"
                    :checked="!allModels"
                    @change="allModels = false"
                  />
                  <span>{{ t('keyModelsModeSelected') }}</span>
                </label>
              </div>
              <p class="muted org-filter-hint">{{ t('keyAllFutureNote') }}</p>
              <template v-if="!allModels">
                <div class="relay-toolbar">
                  <label class="relay-search"
                    ><input
                      v-model="modelSearch"
                      name="keyModelSearch"
                      type="search"
                      :placeholder="t('keySearch')"
                      :aria-label="t('keySearch')"
                  /></label>
                  <button
                    type="button"
                    data-testid="key-select-visible"
                    @click="selectVisibleModels"
                  >
                    {{ t('keySelectVisible') }}
                  </button>
                  <button
                    type="button"
                    data-testid="key-clear-models"
                    @click="draft.models = []"
                  >
                    {{ t('keyClear') }}
                  </button>
                </div>
                <div
                  class="relay-model-chips"
                  :aria-label="
                    t('keySelection', { count: selectedModels.length })
                  "
                >
                  <span>{{
                    t('keySelection', { count: selectedModels.length })
                  }}</span>
                  <button
                    v-for="id in selectedModels"
                    :key="id"
                    type="button"
                    :aria-label="t('remove') + ' ' + id"
                    @click="removeModel(id)"
                  >
                    {{ id }} ×
                  </button>
                </div>
                <div
                  class="relay-model-options"
                  role="group"
                  :aria-label="t('models')"
                >
                  <label
                    v-for="pool in visibleModels"
                    :key="pool.id"
                    class="relay-key-check"
                  >
                    <input
                      v-model="draft.models"
                      name="keyModels"
                      type="checkbox"
                      :value="pool.id"
                    />
                    <span>{{ pool.id }}</span>
                  </label>
                  <p v-if="!visibleModels.length">{{ t('empty') }}</p>
                </div>
                <div v-if="historicalModels.length" class="relay-hint">
                  <p>{{ t('keyHistorical') }}</p>
                  <label
                    v-for="id in historicalModels"
                    :key="id"
                    class="relay-key-check"
                  >
                    <input v-model="draft.models" type="checkbox" :value="id" />
                    <span>{{ id }}</span>
                  </label>
                </div>
              </template>
            </section>
          </fieldset>
          <RelayFormError v-if="error" :message="error" />
        </form>
        <template #footer>
          <ElButton :disabled="busy || !!pending" @click="dismissEditor">
            {{ t('cancel') }}
          </ElButton>
          <ElButton
            type="primary"
            class="relay-primary"
            :disabled="busy || !!pending || !!unresolved"
            @click="ask"
          >
            {{ selected ? t('save') : t('issueKey') }}
          </ElButton>
        </template>
      </AdminDetailDrawer>

      <ActionConfirm
        :message="pending?.message"
        :busy="busy"
        @confirm="confirm"
        @cancel="pending = undefined"
      />
    </section>
  </ModelsModuleShell>
</template>

<style scoped>
.relay-issued {
  margin: 12px 0 16px;
  padding: 12px 14px;
  border: 1px solid var(--auriga-border);
  border-radius: 10px;
  background: var(--auriga-surface);
}
.relay-limits--muted {
  opacity: 0.55;
}
.relay-key-form {
  display: flex;
  flex-direction: column;
  gap: 0;
  border: 0;
  margin: 0;
  padding: 0;
  min-width: 0;
  width: 100%;
  max-width: 100%;
  box-sizing: border-box;
}
.relay-key-form :deep(label),
.relay-key-form :deep(select),
.relay-key-form :deep(p),
.relay-key-form :deep(div),
.relay-key-form :deep(section) {
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
}
.relay-key-form :deep(input:not([type='checkbox']):not([type='radio'])) {
  min-width: 0;
  max-width: 100%;
  width: 100%;
  box-sizing: border-box;
}
.relay-key-form :deep(input[type='checkbox']),
.relay-key-form :deep(input[type='radio']) {
  width: auto;
  min-width: 1rem;
  max-width: none;
  flex: 0 0 auto;
}
.relay-form-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: 100%;
  padding: 0 0 18px;
  margin: 0 0 16px;
  border-bottom: 1px solid var(--auriga-border);
}
.relay-form-section:last-child {
  border-bottom: 0;
  margin-bottom: 0;
  padding-bottom: 0;
}
.relay-form-section h3 {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
}
.relay-form-section :deep(.org-filter-hint),
.relay-form-section .muted {
  white-space: normal;
  overflow-wrap: anywhere;
  max-width: 100%;
}
.relay-form-row {
  display: flex;
  flex-wrap: nowrap;
  gap: 12px 16px;
  align-items: end;
  width: 100%;
}
.relay-form-grow {
  flex: 1 1 auto;
  min-width: 0;
}
.relay-form-grow input {
  width: 100%;
}
.relay-form-switch {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex: 0 0 auto;
  padding-bottom: 4px;
  white-space: nowrap;
}
.relay-form-grid-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  width: 100%;
}
.relay-form-grid-2 label {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.relay-form-grid-2 input {
  width: 100%;
}
.relay-model-mode {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
}
.relay-key-radio,
.relay-key-check {
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-width: 0;
  margin: 0;
  line-height: 1.4;
  white-space: normal;
  writing-mode: horizontal-tb;
  text-orientation: mixed;
}
.relay-key-radio input,
.relay-key-check input {
  flex: 0 0 auto;
  width: auto;
  min-width: 1rem;
  margin: 0;
  align-self: center;
}
.relay-key-radio span,
.relay-key-check span {
  flex: 1 1 auto;
  min-width: 0;
  overflow-wrap: anywhere;
  word-break: normal;
  white-space: normal;
}
.relay-model-options {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 280px;
  overflow-x: hidden;
  overflow-y: auto;
  padding: 10px 12px;
  border: 1px solid var(--auriga-border);
  border-radius: 8px;
}
.relay-link {
  color: var(--auriga-brand, var(--el-color-primary));
  text-decoration: none;
}
.relay-link:visited {
  color: var(--auriga-brand, var(--el-color-primary));
}
@media (max-width: 560px) {
  .relay-form-row {
    flex-wrap: wrap;
  }
  .relay-form-grid-2 {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
