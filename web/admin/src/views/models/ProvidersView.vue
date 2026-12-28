<script setup lang="ts">
import {
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
} from 'vue';
import { catalogErrorKey } from './relayCatalog';
import {
  relayApi,
  type RelayProvider,
  type RelayProviderInput,
  type RelayPool,
} from '../../admin/relayApi';
import ActionConfirm from '../../admin/ActionConfirm.vue';
import AdminDialog from '../../admin/AdminDialog.vue';
import AdminEntityCell from '../../admin/ui/AdminEntityCell.vue';
import AdminStatus from '../../admin/ui/AdminStatus.vue';
import AdminTableToolbar from '../../admin/ui/AdminTableToolbar.vue';
import AdminRefreshIcon from '../../admin/ui/AdminRefreshIcon.vue';
import { browserUuid } from '../../admin/browserUuid';
import { useRelayI18n } from './relayMessages';
import { useRelayUi } from './relayUi';
import { useRelayWriteIntent, type RelayWriteAction } from './relayWriteIntent';
import { formatUsd } from './relayFormat';
import PoolPriceInput from './PoolPriceInput.vue';
import {
  poolPriceText,
  poolPriceMicros,
  hasPlaceholderPrice,
} from './poolPrice';
import {
  ElButton,
  ElDropdown,
  ElDropdownItem,
  ElDropdownMenu,
} from 'element-plus';
import './modelUsage.css';
import './relayManagement.css';
import '../../admin/org-module.css';
import ModelImportPanel from './ModelImportPanel.vue';
import RelayWriteHint from './RelayWriteHint.vue';
import RelayFormError from './RelayFormError.vue';
import { isApiError } from '@auriga/shared';
import PoolCapabilitiesEditor from './PoolCapabilitiesEditor.vue';
import {
  createCapabilityPolicy,
  normalizeBlankCapabilities,
  reconcileCapabilitySource,
  validCapabilityPolicy,
  type CatalogState,
} from './poolCapabilities';
const props = withDefaults(
  defineProps<{ panel?: 'providers' | 'pools' | 'all' }>(),
  { panel: 'all' },
);
const showProviders = computed(
  () => props.panel === 'all' || props.panel === 'providers',
);
const showPools = computed(
  () => props.panel === 'all' || props.panel === 'pools',
);
const importProvider = ref(''),
  poolSearch = ref(''),
  poolGroupFilter = ref(''),
  capabilityNotice = ref('');
const importSession = ref(0),
  importRunning = ref(false);
const { t } = useRelayI18n();
const ui = useRelayUi(t, { separateReadError: true });
const writeIntent = useRelayWriteIntent(ui);
const { unresolved } = writeIntent;
const { loading, busy, error, notice } = ui;
const pageError = computed(() => error.value || ui.readError.value);
const providers = shallowRef<RelayProvider[]>([]),
  pools = shallowRef<RelayPool[]>([]);
const editor = ref<'provider' | 'pool' | 'credential' | ''>(''),
  selected = ref(''),
  secret = ref('');
const provider = ref<RelayProviderInput>({
  name: '',
  kind: 'openai-compatible',
  baseUrl: '',
  enabled: true,
});
const draft = ref<RelayPool>();
const claimedId = ref('');
const poolIdTaken = computed(() => {
  const id = draft.value?.id;
  return (
    !!id &&
    !selected.value &&
    (claimedId.value === id || pools.value.some((pool) => pool.id === id))
  );
});
const inputUsd = ref(''),
  outputUsd = ref('');
const poolsReady = ref(false);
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
  [draft, inputUsd, outputUsd],
  () => {
    if (editor.value === 'pool') clearFormAlert();
  },
  { deep: true, flush: 'sync' },
);
function dismissEditor() {
  if (dialogLocked.value) return;
  clearFormAlert();
  close();
}
const catalogs = ref<Record<string, CatalogState>>({});
// Keep confirmed availability across pool editors without carrying over the
// per-editor loading state or refreshing another pool's capability snapshot.
const successfulCatalogs = shallowRef(
  new Map<
    string,
    { models: ReadonlySet<string>; unlistedSaved: ReadonlySet<string> }
  >(),
);
const savedRouteModels = computed(() => {
  const models = new Map<string, Set<string>>();
  for (const { id } of providers.value) models.set(id, new Set());
  for (const pool of pools.value)
    for (const route of pool.routes)
      if (route.model.trim())
        models.get(route.providerId)?.add(route.model.trim());
  return models;
});
const availableModels = computed(() => {
  const models = new Map<string, ReadonlySet<string>>(savedRouteModels.value);
  for (const [id, catalog] of successfulCatalogs.value)
    models.set(id, catalog.models);
  return models;
});
function forgetSuccessfulCatalog(providerId: string) {
  if (!successfulCatalogs.value.has(providerId)) return;
  const next = new Map(successfulCatalogs.value);
  next.delete(providerId);
  successfulCatalogs.value = next;
}
function isUnlistedHistoricalModel({
  providerId,
  model,
}: RelayPool['routes'][number]) {
  const catalog = successfulCatalogs.value.get(providerId);
  const id = model.trim();
  return (
    !!catalog &&
    !catalog.models.has(id) &&
    (catalog.unlistedSaved.has(id) ||
      savedRouteModels.value.get(providerId)?.has(id) === true)
  );
}
const editedPool = computed(() =>
  pools.value.find((row) => row.id === selected.value),
);
function isNewUnlistedRoute(route: RelayPool['routes'][number]) {
  return (
    isUnlistedHistoricalModel(route) &&
    !editedPool.value?.routes.some(
      (saved) =>
        saved.providerId === route.providerId &&
        saved.model.trim() === route.model.trim(),
    )
  );
}
const catalogLoading = computed(() =>
  Object.values(catalogs.value).some((catalog) => catalog.loading),
);
const catalogRequests = new Set<globalThis.AbortController>();
let catalogEpoch = 0;
function clearCatalogs() {
  catalogEpoch++;
  for (const controller of catalogRequests) controller.abort();
  catalogRequests.clear();
  catalogs.value = {};
}
async function fetchModels(providerId: string) {
  if (
    !providerId ||
    busy.value ||
    pending.value ||
    catalogs.value[providerId]?.loading ||
    !ui.can('ai.providers.read')
  )
    return;
  const epoch = catalogEpoch;
  const controller = new globalThis.AbortController();
  catalogRequests.add(controller);
  catalogs.value[providerId] = { items: [], loading: true, error: '' };
  try {
    const result = await relayApi.providerModels(providerId, controller.signal);
    if (epoch !== catalogEpoch) return;
    const models = new Set(result.items.map(({ id }) => id));
    const unlistedSaved = new Set(
      [
        ...(successfulCatalogs.value.get(providerId)?.unlistedSaved ?? []),
        ...(savedRouteModels.value.get(providerId) ?? []),
      ].filter((model) => !models.has(model)),
    );
    successfulCatalogs.value = new Map(successfulCatalogs.value).set(
      providerId,
      { models, unlistedSaved },
    );
    catalogs.value[providerId] = {
      items: result.items,
      loading: false,
      error: '',
    };
  } catch (e) {
    if (epoch !== catalogEpoch) return;
    catalogs.value[providerId] = {
      items: [],
      loading: false,
      error: t(catalogErrorKey(e)),
    };
  } finally {
    catalogRequests.delete(controller);
    if (
      epoch === catalogEpoch &&
      !catalogLoading.value &&
      capabilityNotice.value === t('capabilityRefreshPending')
    )
      capabilityNotice.value = '';
  }
}
function providerChanged(index: number) {
  if (draft.value) draft.value.routes[index]!.model = '';
}
function modelChanged(model: string) {
  if (draft.value && !draft.value.id && !selected.value) {
    const proposed = model.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 128);
    if (/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(proposed))
      draft.value.id = proposed;
  }
}
const freshPool = (): RelayPool => ({
  id: '',
  enabled: true,
  audience: 'both',
  group: '',
  contextWindow: 0,
  maxOutputTokens: 0,
  capabilities: {
    sourceProviderId: '',
    sourceModel: '',
    contextWindowMode: 'inherit',
    maxOutputTokensMode: 'inherit',
  },
  routes: [],
  price: {
    currency: 'USD',
    inputMicrosPerMillionTokens: 0,
    outputMicrosPerMillionTokens: 0,
    version: browserUuid(),
    // Leave headroom for browser/server clock skew on first save.
    effectiveAt: new Date(Date.now() - 60_000).toISOString(),
  },
});
async function load() {
  poolsReady.value = false;
  if (draft.value?.id === 'auriga' && !unresolved.value) {
    close();
    pending.value = undefined;
  }
  const result = await ui.read('ai.providers.read', () =>
    Promise.all([relayApi.providers(ui.signal), relayApi.pools(ui.signal)]),
  );
  if (result) {
    const nextProviders = new Map(result[0].items.map((row) => [row.id, row]));
    for (const { id, configuration, hasCredential } of providers.value) {
      const next = nextProviders.get(id);
      if (
        !next ||
        next.configuration.baseUrl !== configuration.baseUrl ||
        next.configuration.kind !== configuration.kind ||
        next.configuration.enabled !== configuration.enabled ||
        next.hasCredential !== hasCredential
      )
        forgetSuccessfulCatalog(id);
    }
    providers.value = result[0].items;
    pools.value = result[1].items;
    poolsReady.value = true;
  }
}
onMounted(load);
onBeforeUnmount(() => {
  clearCatalogs();
  secret.value = '';
  pending.value = undefined;
});
// An open editor hides the page behind its modal: the uncertain-write notice
// moves into the dialog, and the dialog cannot be dismissed (which would reset
// the write intent) while a write runs, awaits confirmation or is unresolved.
const dialogOpen = computed(() => !!importProvider.value || !!editor.value);
const dialogLocked = computed(
  () => busy.value || !!pending.value || !!unresolved.value,
);
function close() {
  claimedId.value = '';
  writeIntent.reset();
  importProvider.value = '';
  importRunning.value = false;
  capabilityNotice.value = '';
  clearCatalogs();
  editor.value = '';
  secret.value = '';
  draft.value = undefined;
  inputUsd.value = outputUsd.value = '';
}
watch(
  () => ui.can('ai.providers.read'),
  (allowed) => {
    if (!allowed) {
      poolsReady.value = false;
      providers.value = [];
      pools.value = [];
      successfulCatalogs.value = new Map();
      close();
      pending.value = undefined;
    }
  },
);
watch(
  () => ui.can('ai.credentials.rotate'),
  (allowed) => {
    if (!allowed && editor.value === 'credential') {
      close();
      pending.value = undefined;
    }
  },
);
function editProvider(row?: RelayProvider) {
  if (!canPrepare()) return;
  close();
  selected.value = row?.id ?? '';
  provider.value = row
    ? { ...row.configuration }
    : { name: '', kind: 'openai-compatible', baseUrl: '', enabled: true };
  editor.value = 'provider';
}
function editPool(row?: RelayPool) {
  if (!canPrepare()) return;
  // A failed or in-flight snapshot never proves that auriga is absent.
  if (!poolsReady.value || loading.value) return;
  close();
  selected.value = row?.id ?? '';
  draft.value = row ? globalThis.structuredClone(row) : freshPool();
  inputUsd.value = poolPriceText(draft.value.price.inputMicrosPerMillionTokens);
  outputUsd.value = poolPriceText(
    draft.value.price.outputMicrosPerMillionTokens,
  );
  draft.value.audience ??= row?.id === 'auriga' ? 'member' : 'both';
  draft.value.group ??= '';
  draft.value.capabilities ??= createCapabilityPolicy(draft.value, 'manual');
  editor.value = 'pool';
}
function editCredential(row: RelayProvider) {
  if (!canPrepare()) return;
  close();
  selected.value = row.id;
  provider.value = { ...row.configuration };
  editor.value = 'credential';
}
function askProvider() {
  if (!canPrepare()) return;
  const body = { ...provider.value };
  if (!body.name.trim() || body.name !== body.name.trim()) {
    error.value = t('invalidProviderName');
    return;
  }
  const id = selected.value;
  pending.value = writeIntent.createAction(
    'ai.providers.write',
    t('confirmSave', { name: body.name }),
    (key) => relayApi.saveProvider(id, body, key, ui.signal),
    close,
    load,
  );
}
function askCredential() {
  if (!canPrepare()) return;
  if (!secret.value.trim()) {
    error.value = t('invalidCredential');
    return;
  }
  const value = secret.value,
    id = selected.value;
  secret.value = '';
  pending.value = writeIntent.createAction(
    'ai.credentials.rotate',
    t('confirmSecret', { name: provider.value.name }),
    (key) => relayApi.credential(id, value, key, ui.signal),
    () => {
      forgetSuccessfulCatalog(id);
      close();
    },
    load,
  );
}
function askPool() {
  if (!draft.value || !canPrepare()) return;
  if (catalogLoading.value) {
    capabilityNotice.value = t('capabilityRefreshPending');
    return;
  }
  if (!poolsReady.value || loading.value || poolIdTaken.value) return;
  if (bodyIdBlocked(draft.value.id)) {
    error.value = t('invalid');
    return;
  }
  const body = JSON.parse(JSON.stringify(draft.value)) as RelayPool;
  const before = draft.value.price;
  const input = poolPriceMicros(inputUsd.value),
    output = poolPriceMicros(outputUsd.value);
  if (input === null || output === null) {
    error.value = t(input === null ? 'invalidInputRate' : 'invalidOutputRate');
    return;
  }
  const changed =
    !!selected.value &&
    (before.inputMicrosPerMillionTokens !== input ||
      before.outputMicrosPerMillionTokens !== output);
  body.price.inputMicrosPerMillionTokens = input;
  body.price.outputMicrosPerMillionTokens = output;
  body.audience ??= body.id === 'auriga' ? 'member' : 'both';
  if (body.group !== undefined) {
    body.group = body.group.trim();
    if (!body.group) delete body.group;
  }
  normalizeBlankCapabilities(body);
  body.routes.forEach((route) => {
    route.model = route.model.trim();
  });
  if (body.routes.some(isNewUnlistedRoute)) return;
  if (body.capabilities) reconcileCapabilitySource(body);
  const routeIdentities = new Set<string>();
  const duplicate = body.routes.findIndex((route) => {
    const identity = JSON.stringify([route.providerId, route.model]);
    if (routeIdentities.has(identity)) return true;
    routeIdentities.add(identity);
    return false;
  });
  if (duplicate >= 0) {
    error.value = t('duplicateRoute', { number: duplicate + 1 });
    return;
  }
  const ints = [
    body.contextWindow,
    body.maxOutputTokens,
    body.price.inputMicrosPerMillionTokens,
    body.price.outputMicrosPerMillionTokens,
  ];
  const emptyAuriga = body.id === 'auriga' && body.routes.length === 0;
  if (
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(body.id) ||
    !body.audience ||
    !['member', 'external', 'both'].includes(body.audience) ||
    (body.group !== undefined &&
      !/^[A-Za-z0-9][A-Za-z0-9._\- ]{0,63}$/.test(body.group)) ||
    !validCapabilityPolicy(body) ||
    ints.some((v) => !Number.isSafeInteger(v) || v < 0) ||
    body.contextWindow === 1 ||
    (body.contextWindow > 0 && body.maxOutputTokens >= body.contextWindow) ||
    body.price.inputMicrosPerMillionTokens < 1 ||
    body.price.outputMicrosPerMillionTokens < 1 ||
    body.routes.length > 8 ||
    (!emptyAuriga && body.routes.length < 1) ||
    body.routes.some(
      (r) =>
        !r.providerId ||
        !r.model.trim() ||
        !Number.isFinite(r.weight) ||
        r.weight < 0,
    ) ||
    (!emptyAuriga && body.routes.every((r) => r.weight === 0))
  ) {
    error.value = t('invalid');
    return;
  }
  let message = t('confirmPoolPrice', {
    name: body.id,
    input: formatUsd(input)!,
    output: formatUsd(output)!,
  });
  if (changed) {
    body.price.version = browserUuid();
    body.price.effectiveAt = new Date(Date.now() - 60_000).toISOString();
    message +=
      ' ' +
      t('priorPoolPrice', {
        input: formatUsd(before.inputMicrosPerMillionTokens) ?? t('unknown'),
        output: formatUsd(before.outputMicrosPerMillionTokens) ?? t('unknown'),
      });
  }
  // A concurrent addition can race the pool list even for an ordinary alias.
  const createOnly = !selected.value;
  pending.value = writeIntent.createAction(
    'ai.providers.write',
    message,
    async (key) => {
      if (!createOnly) return relayApi.savePool(body, key, ui.signal);
      try {
        return await relayApi.createPool(body, key, ui.signal);
      } catch (reason) {
        if (
          !unresolved.value &&
          isApiError(reason) &&
          reason.status === 412 &&
          reason.problem.code === 'common.precondition_failed'
        ) {
          claimedId.value = body.id;
        }
        throw reason;
      }
    },
    close,
    load,
  );
}
function bodyIdBlocked(id: string) {
  return id === 'auto';
}
const poolGroups = computed(() =>
  [
    ...new Set(
      pools.value
        .map((pool) => pool.group?.trim())
        .filter((value): value is string => !!value),
    ),
  ].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })),
);
const visiblePools = computed(() => {
  const query = poolSearch.value.toLowerCase();
  const group = poolGroupFilter.value;
  return pools.value.filter((pool) => {
    if (group && (pool.group?.trim() ?? '') !== group) return false;
    return [
      pool.id,
      pool.group ?? '',
      pool.audience ?? '',
      ...pool.routes.flatMap((r) => [
        r.model,
        providers.value.find((p) => p.id === r.providerId)?.configuration
          .name ?? '',
      ]),
    ].some((value) => value.toLowerCase().includes(query));
  });
});
function audienceLabel(pool: RelayPool) {
  return t(
    pool.audience === 'member'
      ? 'audienceMember'
      : pool.audience === 'external'
        ? 'audienceExternal'
        : 'audienceBoth',
  );
}
function openImport(row: RelayProvider) {
  if (importRunning.value || !canPrepare()) return;
  close();
  importSession.value++;
  importProvider.value = row.id;
}
function accessChanged(permissions: string[]) {
  ui.permissions.value = permissions;
}
async function applyCapabilities() {
  if (pending.value || busy.value) return;
  const policy = draft.value?.capabilities;
  if (!policy?.sourceProviderId || !policy.sourceModel) return;
  const providerId = policy.sourceProviderId,
    model = policy.sourceModel;
  await fetchModels(providerId);
  if (
    draft.value?.capabilities !== policy ||
    policy.sourceProviderId !== providerId ||
    policy.sourceModel !== model
  )
    return;
  capabilityNotice.value = t(
    catalogs.value[policy.sourceProviderId]?.error
      ? 'capabilityRefreshFailed'
      : 'capabilityApplied',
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
  <section class="model-usage relay-providers">
    <header v-if="panel === 'all'" class="relay-panel-head">
      <h1>{{ t('providers') }}</h1>
    </header>
    <AdminTableToolbar>
      <template #filters>
        <label v-if="showPools" class="org-filter relay-search">
          <input
            v-model="poolSearch"
            name="poolSearch"
            type="search"
            :placeholder="t('publicSearch')"
            :aria-label="t('publicSearch')"
          />
        </label>
        <label v-if="showPools" class="org-filter relay-search">
          <span class="org-filter-label">{{ t('poolGroup') }}</span>
          <select
            v-model="poolGroupFilter"
            name="poolGroupFilter"
            :aria-label="t('poolGroup')"
          >
            <option value="">{{ t('poolGroupAll') }}</option>
            <option v-for="group in poolGroups" :key="group" :value="group">
              {{ group }}
            </option>
          </select>
        </label>
        <p
          v-else-if="showProviders"
          class="muted org-filter-hint"
          style="margin: 0"
        >
          {{ t('enabledStatusHint') }}
        </p>
      </template>
      <template #actions>
        <ElButton
          data-testid="relay-refresh"
          :disabled="loading || busy || !!pending"
          @click="load"
        >
          <AdminRefreshIcon />
          {{ t('refresh') }}
        </ElButton>
        <ElButton
          v-if="showProviders"
          type="primary"
          data-testid="add-provider"
          :disabled="
            loading ||
            busy ||
            !!pending ||
            !!unresolved ||
            !ui.can('ai.providers.write')
          "
          @click="editProvider()"
        >
          {{ t('addProvider') }}
        </ElButton>
        <ElButton
          v-if="showPools"
          type="primary"
          data-testid="add-pool"
          :disabled="
            !poolsReady ||
            loading ||
            busy ||
            !!pending ||
            !!unresolved ||
            !ui.can('ai.providers.write')
          "
          @click="editPool()"
        >
          {{ t('addPool') }}
        </ElButton>
      </template>
    </AdminTableToolbar>
    <p v-if="pageError && !editor" role="alert">{{ pageError }}</p>
    <p v-if="notice" role="status">{{ notice }}</p>
    <p v-if="loading" role="status">{{ t('loading') }}</p>
    <RelayWriteHint
      v-if="unresolved && !dialogOpen"
      :disabled="busy || !!pending || !ui.can(unresolved.permission)"
      @retry="pending = unresolved"
    />
    <template v-if="showProviders">
      <h2 v-if="panel === 'all'">{{ t('providerSection') }}</h2>
      <div class="usage-table org-table-panel">
        <table class="org-data-table">
          <thead>
            <tr>
              <th>{{ t('name') }}</th>
              <th>{{ t('url') }}</th>
              <th>{{ t('status') }}</th>
              <th>{{ t('credentialStatus') }}</th>
              <th>{{ t('actions') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in providers" :key="row.id">
              <td>
                <AdminEntityCell
                  kind="server"
                  :name="row.configuration.name"
                  :secondary="row.configuration.kind"
                />
              </td>
              <td>{{ row.configuration.baseUrl }}</td>
              <td>
                <span
                  class="relay-badge"
                  :data-state="row.configuration.enabled ? 'on' : 'off'"
                  >{{
                    t(row.configuration.enabled ? 'enabled' : 'disabled')
                  }}</span
                >
              </td>
              <td :class="{ 'relay-error': !row.hasCredential }">
                {{
                  t(row.hasCredential ? 'credentialReady' : 'credentialMissing')
                }}
              </td>
              <td class="relay-row-actions">
                <RouterLink
                  v-if="ui.can('audit.events.read')"
                  class="relay-link"
                  :to="{ path: '/audit', query: { q: row.id } }"
                  >{{ t('ledger.audit') }}</RouterLink
                >
                <button
                  data-testid="import-provider"
                  :disabled="
                    busy ||
                    importRunning ||
                    !!pending ||
                    !!unresolved ||
                    !ui.can('ai.providers.write') ||
                    !row.hasCredential ||
                    !row.configuration.enabled
                  "
                  @click="openImport(row)"
                >
                  {{ t('importModels') }}
                </button>
                <ElDropdown
                  trigger="click"
                  :teleported="false"
                  :disabled="busy || !!pending || !!unresolved"
                >
                  <ElButton text size="small">{{ t('moreActions') }}</ElButton>
                  <template #dropdown>
                    <ElDropdownMenu>
                      <ElDropdownItem
                        data-testid="edit-provider"
                        :disabled="!ui.can('ai.providers.write')"
                        @click="editProvider(row)"
                      >
                        {{ t('edit') }}
                      </ElDropdownItem>
                      <ElDropdownItem
                        data-testid="rotate-credential"
                        :disabled="!ui.can('ai.credentials.rotate')"
                        @click="editCredential(row)"
                      >
                        {{ t('credential') }}
                      </ElDropdownItem>
                    </ElDropdownMenu>
                  </template>
                </ElDropdown>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
    <AdminDialog
      :open="!!importProvider"
      :locked="importRunning || dialogLocked"
      :title="t('importModels')"
      width="min(1100px, 94vw)"
      @close="close"
    >
      <ModelImportPanel
        v-if="importProvider"
        :key="importSession"
        :providers="providers"
        :pools="pools"
        :provider-id="importProvider"
        :permissions="ui.permissions.value"
        @close="close"
        @imported="load"
        @access="accessChanged"
        @running="importRunning = $event"
      />
    </AdminDialog>
    <AdminDialog
      :open="editor === 'provider'"
      :locked="dialogLocked"
      :title="t(selected ? 'edit' : 'addProvider')"
      @close="dismissEditor"
    >
      <form
        v-if="editor === 'provider'"
        data-testid="save-provider"
        @input="clearFormAlert"
        @submit.prevent="askProvider"
      >
        <RelayWriteHint
          v-if="unresolved"
          :disabled="busy || !!pending || !ui.can(unresolved.permission)"
          @retry="pending = unresolved"
        />
        <fieldset :disabled="busy || !!pending || !!unresolved">
          <label
            >{{ t('name')
            }}<input
              v-model="provider.name"
              name="providerName"
              required
              maxlength="128" /></label
          ><label
            >{{ t('kind')
            }}<select v-model="provider.kind" name="providerKind">
              <option
                v-for="kind in [
                  'openai-compatible',
                  'openai',
                  'minimax',
                  'deepseek',
                  'anthropic',
                  'gemini',
                ] as const"
                :key="kind"
                :value="kind"
              >
                {{ kind }}
              </option>
            </select></label
          ><label
            >{{ t('url')
            }}<input
              v-model="provider.baseUrl"
              name="providerUrl"
              type="url"
              required
          /></label>
          <p>{{ t('apiRootNote') }}</p>
          <label
            ><input
              v-model="provider.enabled"
              name="providerEnabled"
              type="checkbox"
            />{{ t('enabled') }}</label
          >
        </fieldset>
        <RelayFormError v-if="error" :message="error" />
      </form>
      <template #footer>
        <ElButton :disabled="dialogLocked" @click="dismissEditor">{{
          t('cancel')
        }}</ElButton>
        <ElButton
          type="primary"
          :disabled="dialogLocked"
          @click="askProvider"
          >{{ t('save') }}</ElButton
        >
      </template>
    </AdminDialog>
    <AdminDialog
      :open="editor === 'credential'"
      :locked="dialogLocked"
      :title="t('credential') + ' · ' + provider.name"
      width="520px"
      @close="dismissEditor"
    >
      <form
        v-if="editor === 'credential'"
        @input="clearFormAlert"
        @submit.prevent="askCredential"
      >
        <RelayWriteHint
          v-if="unresolved"
          :disabled="busy || !!pending || !ui.can(unresolved.permission)"
          @retry="pending = unresolved"
        />
        <fieldset :disabled="busy || !!pending || !!unresolved">
          <p>{{ t('secretNote') }}</p>
          <label
            >{{ t('secret')
            }}<input
              v-model="secret"
              name="providerSecret"
              type="password"
              data-sensitive
              autocomplete="new-password"
              required
          /></label>
        </fieldset>
        <RelayFormError v-if="error" :message="error" />
      </form>
      <template #footer>
        <ElButton :disabled="dialogLocked" @click="dismissEditor">{{
          t('cancel')
        }}</ElButton>
        <ElButton
          type="primary"
          :disabled="dialogLocked"
          @click="askCredential"
          >{{ t('save') }}</ElButton
        >
      </template>
    </AdminDialog>
    <template v-if="showPools">
      <h2 v-if="panel === 'all'">{{ t('pools') }}</h2>
      <p
        v-if="!pools.length && !loading && !ui.readError.value"
        class="admin-empty-state"
      >
        {{ t('modelEmpty') }}
      </p>
      <div class="usage-table org-table-panel">
        <table class="org-data-table">
          <thead>
            <tr>
              <th>{{ t('poolId') }}</th>
              <th>{{ t('status') }}</th>
              <th>{{ t('audience') }}</th>
              <th>{{ t('poolGroup') }}</th>
              <th>{{ t('routes') }}</th>
              <th>{{ t('capabilityColumn') }}</th>
              <th>{{ t('price') }}</th>
              <th>{{ t('actions') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-if="
                pools.length &&
                !visiblePools.length &&
                !loading &&
                !ui.readError.value
              "
            >
              <td colspan="8">
                <p class="admin-empty-state" role="status">{{ t('empty') }}</p>
              </td>
            </tr>
            <tr
              v-for="pool in visiblePools"
              :key="pool.id"
              :data-pool="pool.id"
            >
              <td>
                <div class="relay-pool-name">
                  <RouterLink
                    class="relay-link relay-pool-link"
                    :to="`/models/pools/${encodeURIComponent(pool.id)}`"
                  >
                    <AdminEntityCell kind="boxes" :name="pool.id" />
                  </RouterLink>
                  <span
                    v-if="pool.id === 'auriga'"
                    class="relay-badge relay-default"
                    >{{ t('defaultPool') }}</span
                  >
                </div>
              </td>
              <td>
                <AdminStatus
                  :label="t(pool.enabled ? 'enabled' : 'disabled')"
                  :tone="pool.enabled ? 'ok' : 'neutral'"
                />
              </td>
              <td>{{ audienceLabel(pool) }}</td>
              <td>{{ pool.group || '—' }}</td>
              <td>
                <div v-if="!pool.routes.length" class="relay-route-summary">
                  <div class="relay-route-summary__sub">
                    {{ t('emptyRoutes') }}
                  </div>
                </div>
                <div v-else class="relay-route-summary">
                  <div class="relay-route-summary__main">
                    {{
                      providers.find((p) => p.id === pool.routes[0]!.providerId)
                        ?.configuration.name ?? pool.routes[0]!.providerId
                    }}
                  </div>
                  <div class="relay-route-summary__sub">
                    {{ pool.routes[0]!.model }}
                    · {{ t('routeCount', { count: pool.routes.length }) }}
                  </div>
                </div>
              </td>
              <td>
                {{
                  pool.contextWindow
                    ? pool.contextWindow.toLocaleString()
                    : t('unknownContext')
                }}
                /
                {{
                  pool.maxOutputTokens
                    ? pool.maxOutputTokens.toLocaleString()
                    : t('unknown')
                }}
              </td>
              <td>
                {{
                  formatUsd(pool.price.inputMicrosPerMillionTokens) ??
                  t('unknown')
                }}
                /
                {{
                  formatUsd(pool.price.outputMicrosPerMillionTokens) ??
                  t('unknown')
                }}
                <span
                  v-if="hasPlaceholderPrice(pool)"
                  class="relay-badge"
                  :title="t('placeholderPrice')"
                  >{{ t('placeholderRate') }}</span
                >
              </td>
              <td class="relay-row-actions">
                <RouterLink
                  v-if="ui.can('audit.events.read')"
                  class="relay-link"
                  :to="{ path: '/audit', query: { q: pool.id } }"
                  >{{ t('ledger.audit') }}</RouterLink
                >
                <button
                  data-testid="edit-pool"
                  :disabled="
                    busy ||
                    !!pending ||
                    !!unresolved ||
                    !ui.can('ai.providers.write') ||
                    !poolsReady ||
                    loading
                  "
                  @click="editPool(pool)"
                >
                  {{ t('edit') }}
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <AdminDialog
        :open="editor === 'pool' && !!draft"
        :locked="dialogLocked"
        :title="
          t(selected ? 'edit' : 'addPool') + (draft?.id ? ' · ' + draft.id : '')
        "
        width="min(920px, 94vw)"
        @close="dismissEditor"
      >
        <form
          v-if="editor === 'pool' && draft"
          data-testid="pool-form"
          @submit.prevent="askPool"
        >
          <RelayWriteHint
            v-if="unresolved"
            :disabled="busy || !!pending || !ui.can(unresolved.permission)"
            @retry="pending = unresolved"
          />
          <fieldset :disabled="busy || !!pending || !!unresolved">
            <legend>{{ t('pools') }}</legend>
            <p class="muted org-filter-hint">{{ t('poolNote') }}</p>
            <p>{{ t('aliasNote') }}</p>
            <p v-if="draft.id === 'auriga' && !draft.routes.length">
              {{ t('emptyAurigaHint') }}
            </p>
            <label
              >{{ t('poolId')
              }}<input
                v-model="draft.id"
                name="poolId"
                :disabled="!!selected"
                :aria-invalid="poolIdTaken"
                :aria-describedby="poolIdTaken ? 'pool-id-taken' : undefined"
                pattern="[A-Za-z0-9][A-Za-z0-9._-]{0,127}"
                required /><RelayFormError
                v-if="poolIdTaken"
                id="pool-id-taken"
                :message="t('poolIdTaken')" /></label
            ><label
              ><input
                v-model="draft.enabled"
                name="poolEnabled"
                type="checkbox"
              />{{ t('enabled') }}</label
            ><label
              >{{ t('audience')
              }}<select v-model="draft.audience" name="poolAudience" required>
                <option value="member">{{ t('audienceMember') }}</option>
                <option value="external">{{ t('audienceExternal') }}</option>
                <option value="both">{{ t('audienceBoth') }}</option>
              </select></label
            ><label
              >{{ t('poolGroup')
              }}<input
                v-model="draft.group"
                name="poolGroup"
                maxlength="64"
                pattern="[A-Za-z0-9][A-Za-z0-9._\- ]{0,63}"
                :placeholder="t('poolGroupPlaceholder')"
            /></label>
            <PoolCapabilitiesEditor
              v-model="draft"
              :providers="providers"
              :catalogs="catalogs"
              :available-models="availableModels"
              @refresh="applyCapabilities"
            />
            <p v-if="capabilityNotice" class="relay-wide" role="status">
              {{ capabilityNotice }}
            </p>
            <div
              v-for="(route, index) in draft.routes"
              :key="index"
              class="usage-filters relay-route"
            >
              <strong class="relay-route-title">{{
                t('routeNumber', { number: index + 1 })
              }}</strong>
              <label
                >{{ t('providers')
                }}<select
                  v-model="route.providerId"
                  :name="'routeProvider' + index"
                  required
                  @change="providerChanged(index)"
                >
                  <option disabled value="">{{ t('providers') }}</option>
                  <option v-for="p in providers" :key="p.id" :value="p.id">
                    {{ p.configuration.name }}
                  </option>
                </select></label
              ><label
                >{{ t('model')
                }}<input
                  v-model="route.model"
                  :name="'routeModel' + index"
                  :list="'route-model-catalog-' + index"
                  required
                  maxlength="256"
                  @change="modelChanged(route.model)"
                />
                <datalist :id="'route-model-catalog-' + index">
                  <option
                    v-for="model in [
                      ...(availableModels.get(route.providerId) ?? []),
                    ]"
                    :key="model"
                    :value="model"
                  />
                </datalist>
              </label>
              <label
                >{{ t('weight')
                }}<input
                  v-model.number="route.weight"
                  :name="'routeWeight' + index"
                  type="number"
                  min="0"
                  max="1000"
                  step="any"
                  required
              /></label>
              <div class="relay-route-actions">
                <button
                  type="button"
                  :data-testid="'fetch-provider-models-' + index"
                  :disabled="
                    !route.providerId || catalogs[route.providerId]?.loading
                  "
                  @click="fetchModels(route.providerId)"
                >
                  {{
                    t(
                      catalogs[route.providerId]?.loading
                        ? 'loading'
                        : 'fetchModels',
                    )
                  }}
                </button>
                <button type="button" @click="draft.routes.splice(index, 1)">
                  {{ t('remove') }}
                </button>
                <p v-if="route.model && draft.id" data-testid="model-mapping">
                  {{ route.model }} → {{ draft.id }}
                </p>
              </div>
              <p class="relay-route-hint">{{ t('catalogHint') }}</p>
              <p
                v-if="isUnlistedHistoricalModel(route)"
                :role="isNewUnlistedRoute(route) ? 'alert' : undefined"
              >
                {{
                  t(
                    isNewUnlistedRoute(route)
                      ? 'catalogHistoricalNew'
                      : 'catalogHistoricalExisting',
                  )
                }}
              </p>
              <p v-if="catalogs[route.providerId]?.error" role="alert">
                {{ catalogs[route.providerId]?.error }}
              </p>
              <p
                v-else-if="
                  !catalogs[route.providerId]?.loading &&
                  successfulCatalogs.get(route.providerId)?.models.size === 0
                "
              >
                {{ t('catalogEmpty') }}
              </p>
            </div>
            <button
              type="button"
              :disabled="draft.routes.length >= 8"
              @click="
                draft.routes.push({ providerId: '', model: '', weight: 1 })
              "
            >
              {{ t('addRoute') }}
            </button>
            <PoolPriceInput
              v-model="inputUsd"
              name="inputPrice"
              kind="priceInput"
            />
            <PoolPriceInput
              v-model="outputUsd"
              name="outputPrice"
              kind="priceOutput"
            />
            <p
              v-if="hasPlaceholderPrice(draft)"
              class="relay-wide"
              role="status"
            >
              {{ t('placeholderPrice') }}
            </p>
            <p class="relay-wide">{{ t('priceNote') }}</p>
            <RelayFormError v-if="error && !poolIdTaken" :message="error" />
            <div class="admin-dialog-actions">
              <ElButton
                native-type="button"
                :disabled="dialogLocked"
                @click="dismissEditor"
                >{{ t('cancel') }}</ElButton
              >
              <button
                type="submit"
                class="el-button el-button--primary"
                data-testid="save-pool"
                :disabled="
                  dialogLocked ||
                  !poolsReady ||
                  loading ||
                  poolIdTaken ||
                  catalogLoading ||
                  draft.routes.some(isNewUnlistedRoute)
                "
              >
                {{ t('save') }}
              </button>
            </div>
          </fieldset>
        </form>
      </AdminDialog>
    </template>
    <ActionConfirm
      :message="pending?.message"
      :busy="busy"
      @confirm="confirm"
      @cancel="pending = undefined"
    />
  </section>
</template>

<style scoped>
.relay-toolbar {
  display: flex;
  justify-content: flex-end;
  margin-bottom: 12px;
}
.relay-panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.admin-dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 16px;
}
.relay-link {
  color: var(--auriga-brand, var(--el-color-primary));
  text-decoration: none;
  font-weight: 600;
}
.relay-link:visited {
  color: var(--auriga-brand, var(--el-color-primary));
}
.relay-pool-name {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.relay-pool-link {
  display: inline-flex;
  min-width: 0;
}
.relay-pool-link :deep(.admin-entity-cell__name) {
  color: inherit;
  text-decoration: none;
}
.relay-route-summary {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.relay-route-summary__main {
  font-weight: 600;
  line-height: 1.3;
  overflow-wrap: anywhere;
}
.relay-route-summary__sub {
  font-size: 12px;
  line-height: 1.3;
  color: var(--auriga-muted);
  overflow-wrap: anywhere;
}
.relay-providers :deep(.org-data-table td),
.relay-providers :deep(.org-data-table th) {
  padding-top: 8px;
  padding-bottom: 8px;
}
.relay-pool-name {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
</style>
