<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { ElButton } from 'element-plus';
import { isApiError } from '@auriga/shared';
import {
  relayApi,
  type RelayPool,
  type RelayProvider,
} from '../../admin/relayApi';
import { adminApi } from '../../admin/api';
import AdminAsyncState from '../../admin/ui/AdminAsyncState.vue';
import AdminRefreshIcon from '../../admin/ui/AdminRefreshIcon.vue';
import AdminStatus from '../../admin/ui/AdminStatus.vue';
import { useRelayI18n } from './relayMessages';
import { formatDateTime, formatUsd } from './relayFormat';
import { hasPlaceholderPrice } from './poolPrice';
import { capabilityOrigin, upstreamCapabilityValue } from './poolCapabilities';
import '../../admin/org-module.css';
import '../../admin/resource-module.css';
import './relayManagement.css';
import './modelUsage.css';

const props = defineProps<{ poolId: string }>();
const { t } = useRelayI18n();

type Tab = 'overview' | 'routing' | 'capabilities' | 'pricing';
const tabs: { id: Tab; label: string }[] = [
  { id: 'overview', label: 'poolOverview' },
  { id: 'routing', label: 'poolRouting' },
  { id: 'capabilities', label: 'poolCapabilities' },
  { id: 'pricing', label: 'poolPricing' },
];

const listPath = { path: '/models/manage', query: { panel: 'pools' } };
const tab = ref<Tab>('overview');
const loading = ref(false);
const error = ref('');
const pool = shallowRef<RelayPool>();
const providers = shallowRef<RelayProvider[]>([]);
let alive = true;
let loadEpoch = 0;

const hasCapabilities = computed(() => !!pool.value?.capabilities);

function providerName(id: string) {
  return providers.value.find((p) => p.id === id)?.configuration.name ?? id;
}

function tokenDisplay(
  value: number | undefined | null,
  unknownKey = 'unknown',
) {
  return value && value > 0 ? value.toLocaleString() : t(unknownKey);
}

function upstreamDisplay(dimension: 'context' | 'output') {
  const current = pool.value;
  if (!current?.capabilities) return t('capabilityNotFetched');
  return (
    upstreamCapabilityValue(current, dimension)?.toLocaleString() ??
    t(
      current.capabilities.upstream
        ? 'capabilityNotProvided'
        : 'capabilityNotFetched',
    )
  );
}

function recommendedDisplay(dimension: 'context' | 'output') {
  const policy = pool.value?.capabilities;
  if (!policy) return t('unknown');
  const value =
    dimension === 'context'
      ? policy.recommendedContextWindow
      : policy.recommendedMaxOutputTokens;
  return tokenDisplay(value);
}

function manualDisplay(dimension: 'context' | 'output') {
  const current = pool.value;
  if (!current?.capabilities) return '—';
  const mode =
    dimension === 'context'
      ? current.capabilities.contextWindowMode
      : current.capabilities.maxOutputTokensMode;
  if (mode !== 'manual') return '—';
  return tokenDisplay(
    dimension === 'context' ? current.contextWindow : current.maxOutputTokens,
  );
}

function effectiveDisplay(dimension: 'context' | 'output') {
  const current = pool.value;
  if (!current) return t('unknown');
  return tokenDisplay(
    dimension === 'context' ? current.contextWindow : current.maxOutputTokens,
    dimension === 'context' ? 'unknownContext' : 'unknown',
  );
}

function audienceLabel(current: RelayPool) {
  return t(
    current.audience === 'member'
      ? 'audienceMember'
      : current.audience === 'external'
        ? 'audienceExternal'
        : 'audienceBoth',
  );
}

function originDisplay(dimension: 'context' | 'output') {
  const current = pool.value;
  if (!current) return t('capabilityOrigin_unknown');
  if (!current.capabilities) {
    const effective =
      dimension === 'context' ? current.contextWindow : current.maxOutputTokens;
    return effective && effective > 0
      ? t('capabilityOrigin_retained')
      : t('capabilityOrigin_unknown');
  }
  const origin = capabilityOrigin(current, dimension);
  if (origin !== 'unknown') return t('capabilityOrigin_' + origin);
  const effective =
    dimension === 'context' ? current.contextWindow : current.maxOutputTokens;
  return effective && effective > 0
    ? t('capabilityOrigin_retained')
    : t('capabilityOrigin_unknown');
}

function priceUsd(micros: number) {
  return formatUsd(micros) ?? t('unknown');
}

function errorMessage(e: unknown) {
  if (!isApiError(e)) return t('failed');
  if (e.problem.code === 'iam.step_up_required') return t('stepup');
  if (e.status === 403 || e.status === 401) return t('forbidden');
  if (e.status === 400) return t('invalid');
  if (e.status === 409 || e.status === 412) return t('conflict');
  if (e.status === 429) return t('limited');
  return t('unavailable');
}

async function load() {
  const epoch = ++loadEpoch;
  loading.value = true;
  error.value = '';
  try {
    const membership = await adminApi.membership();
    if (!alive || epoch !== loadEpoch) return;
    if (!membership.permissions.includes('ai.providers.read')) {
      pool.value = undefined;
      providers.value = [];
      error.value = t('forbidden');
      return;
    }
    const [providerPage, poolPage] = await Promise.all([
      relayApi.providers(),
      relayApi.pools(),
    ]);
    if (!alive || epoch !== loadEpoch) return;
    providers.value = providerPage.items;
    const found = poolPage.items.find((item) => item.id === props.poolId);
    pool.value = found;
    error.value = found ? '' : t('poolNotFound');
  } catch (e) {
    if (!alive || epoch !== loadEpoch) return;
    pool.value = undefined;
    providers.value = [];
    error.value = errorMessage(e);
  } finally {
    if (alive && epoch === loadEpoch) loading.value = false;
  }
}

watch(
  () => props.poolId,
  () => {
    tab.value = 'overview';
    void load();
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  alive = false;
  ++loadEpoch;
});
</script>

<template>
  <section class="resource-detail-page org-module" data-testid="pool-detail">
    <div class="resource-detail-page__crumb" data-testid="pool-detail-crumb">
      <RouterLink class="resource-detail-page__back" to="/models/relay">
        ← {{ t('moduleTitle') }}
      </RouterLink>
      <span class="resource-detail-page__crumb-sep">/</span>
      <RouterLink class="resource-detail-page__back" :to="listPath">
        {{ t('pools') }}
      </RouterLink>
      <span class="resource-detail-page__crumb-sep">/</span>
      <span>{{ poolId }}</span>
    </div>

    <AdminAsyncState v-if="loading && !pool" state="loading" :rows="5" />
    <AdminAsyncState
      v-else-if="error && !pool"
      state="error"
      :message="error"
      :retry-label="t('refresh')"
      @retry="load"
    />

    <template v-if="pool">
      <p v-if="error" class="org-error" role="alert">{{ error }}</p>
      <header class="resource-detail-head">
        <div class="resource-detail-head__row">
          <div class="resource-detail-head__main">
            <span class="resource-detail-head__icon" aria-hidden="true">
              <svg viewBox="0 0 20 20" fill="none">
                <path
                  d="M3.5 7.2 10 3.8l6.5 3.4v5.6L10 16.2 3.5 12.8V7.2Z"
                  stroke="currentColor"
                  stroke-width="1.35"
                  stroke-linejoin="round"
                />
                <path
                  d="M10 3.8v12.4M3.5 7.2 10 10.6l6.5-3.4"
                  stroke="currentColor"
                  stroke-width="1.35"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                />
              </svg>
            </span>
            <div>
              <h1 class="resource-detail-head__title">{{ pool.id }}</h1>
              <div class="resource-detail-head__badges">
                <AdminStatus
                  :label="t(pool.enabled ? 'enabled' : 'disabled')"
                  :tone="pool.enabled ? 'ok' : 'neutral'"
                />
                <span
                  v-if="pool.id === 'auriga'"
                  class="relay-badge relay-default"
                >
                  {{ t('defaultPool') }}
                </span>
              </div>
            </div>
          </div>
          <div class="resource-detail-head__side">
            <RouterLink :to="listPath">
              <ElButton>{{ t('edit') }}</ElButton>
            </RouterLink>
            <ElButton :disabled="loading" :loading="loading" @click="load">
              <AdminRefreshIcon
                v-if="!loading"
                :class="{ 'org-btn-icon--spin': loading }"
              />
              {{ t('refresh') }}
            </ElButton>
          </div>
        </div>
      </header>

      <nav class="resource-detail-tabs" role="tablist">
        <button
          v-for="item in tabs"
          :key="item.id"
          type="button"
          role="tab"
          :aria-selected="tab === item.id"
          :data-testid="'pool-tab-' + item.id"
          @click="tab = item.id"
        >
          {{ t(item.label) }}
        </button>
      </nav>

      <section
        v-show="tab === 'overview'"
        class="resource-detail-panel pool-overview"
        data-testid="pool-panel-overview"
      >
        <section class="resource-content-block pool-overview__routing">
          <h3>{{ t('poolRouting') }}</h3>
          <dl class="resource-meta-grid resource-meta-grid--plain">
            <div>
              <dt>{{ t('audience') }}</dt>
              <dd>{{ audienceLabel(pool) }}</dd>
            </div>
            <div>
              <dt>{{ t('poolGroup') }}</dt>
              <dd>{{ pool.group || '—' }}</dd>
            </div>
            <div>
              <dt>{{ t('routes') }}</dt>
              <dd>
                {{
                  pool.routes.length
                    ? t('routeCount', { count: pool.routes.length })
                    : t('emptyRoutes')
                }}
              </dd>
            </div>
            <div v-if="pool.routes[0]">
              <dt>{{ t('providers') }}</dt>
              <dd>
                {{ providerName(pool.routes[0].providerId) }} /
                {{ pool.routes[0].model }}
              </dd>
            </div>
          </dl>
        </section>
        <div class="pool-overview__cards">
          <section class="resource-content-block">
            <h3>{{ t('poolCapabilities') }}</h3>
            <dl class="resource-meta-grid resource-meta-grid--plain">
              <div>
                <dt>{{ t('poolContextLength') }}</dt>
                <dd>
                  {{ effectiveDisplay('context') }}
                  <span class="resource-attr">Token</span>
                  <span class="resource-attr">
                    · {{ originDisplay('context') }}</span
                  >
                </dd>
              </div>
              <div>
                <dt>{{ t('poolMaxOutput') }}</dt>
                <dd>
                  {{ effectiveDisplay('output') }}
                  <span class="resource-attr">Token</span>
                  <span class="resource-attr">
                    · {{ originDisplay('output') }}</span
                  >
                </dd>
              </div>
            </dl>
          </section>
          <section class="resource-content-block">
            <h3>{{ t('poolPricing') }}</h3>
            <p v-if="hasPlaceholderPrice(pool)" role="status">
              {{ t('placeholderPrice') }}
            </p>
            <dl class="resource-meta-grid resource-meta-grid--plain">
              <div>
                <dt>{{ t('poolPriceInput') }}</dt>
                <dd>
                  {{ priceUsd(pool.price.inputMicrosPerMillionTokens) }}
                  <span class="resource-attr">
                    {{ t('priceUsdPerMillion') }}
                  </span>
                </dd>
              </div>
              <div>
                <dt>{{ t('poolPriceOutput') }}</dt>
                <dd>
                  {{ priceUsd(pool.price.outputMicrosPerMillionTokens) }}
                  <span class="resource-attr">
                    {{ t('priceUsdPerMillion') }}
                  </span>
                </dd>
              </div>
            </dl>
          </section>
        </div>
      </section>

      <section
        v-show="tab === 'routing'"
        class="resource-detail-panel"
        data-testid="pool-panel-routing"
      >
        <section class="resource-content-block">
          <h3>{{ t('poolRouting') }}</h3>
          <div class="usage-table org-table-panel">
            <table class="org-data-table">
              <thead>
                <tr>
                  <th>{{ t('providers') }}</th>
                  <th>{{ t('model') }}</th>
                  <th>{{ t('weight') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-if="!pool.routes.length">
                  <td colspan="3">{{ t('empty') }}</td>
                </tr>
                <tr
                  v-for="(route, index) in pool.routes"
                  :key="index"
                  :data-testid="'pool-route-' + index"
                >
                  <td>{{ providerName(route.providerId) }}</td>
                  <td>{{ route.model }}</td>
                  <td>{{ route.weight }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      </section>

      <section
        v-show="tab === 'capabilities'"
        class="resource-detail-panel"
        data-testid="pool-panel-capabilities"
      >
        <section class="resource-content-block">
          <h3>{{ t('poolCapabilities') }}</h3>
          <p v-if="!hasCapabilities" class="muted">{{ t('empty') }}</p>
          <template v-else>
            <dl class="resource-meta-grid resource-meta-grid--plain">
              <div>
                <dt>{{ t('capabilitySourceRoute') }}</dt>
                <dd>
                  {{ providerName(pool.capabilities!.sourceProviderId) }} /
                  {{ pool.capabilities!.sourceModel || t('unknown') }}
                </dd>
              </div>
            </dl>
            <p class="muted org-filter-hint">{{ t('capabilityTableHint') }}</p>
            <div class="usage-table org-table-panel pool-capability-table">
              <table class="org-data-table">
                <thead>
                  <tr>
                    <th>{{ t('capabilityColumn') }}</th>
                    <th>{{ t('capabilityUpstreamLabel') }}</th>
                    <th>{{ t('capabilityRecommendedLabel') }}</th>
                    <th>{{ t('capabilityManualLabel') }}</th>
                    <th>{{ t('capabilityEffectiveLabel') }}</th>
                    <th>{{ t('capabilityOriginLabel') }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr data-testid="pool-capability-context">
                    <td>{{ t('context') }}</td>
                    <td>{{ upstreamDisplay('context') }}</td>
                    <td>{{ recommendedDisplay('context') }}</td>
                    <td>{{ manualDisplay('context') }}</td>
                    <td>{{ effectiveDisplay('context') }}</td>
                    <td>{{ originDisplay('context') }}</td>
                  </tr>
                  <tr data-testid="pool-capability-output">
                    <td>{{ t('output') }}</td>
                    <td>{{ upstreamDisplay('output') }}</td>
                    <td>{{ recommendedDisplay('output') }}</td>
                    <td>{{ manualDisplay('output') }}</td>
                    <td>{{ effectiveDisplay('output') }}</td>
                    <td>{{ originDisplay('output') }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p
              v-if="
                pool.capabilities?.upstream?.model.maxInputTokens &&
                !pool.capabilities.upstream.model.contextWindow
              "
              class="muted"
            >
              {{
                t('capabilityInputOnly', {
                  tokens:
                    pool.capabilities.upstream.model.maxInputTokens.toLocaleString(),
                })
              }}
            </p>
          </template>
        </section>
      </section>

      <section
        v-show="tab === 'pricing'"
        class="resource-detail-panel"
        data-testid="pool-panel-pricing"
      >
        <section class="resource-content-block">
          <h3>{{ t('poolPricing') }}</h3>
          <p v-if="hasPlaceholderPrice(pool)" role="status">
            {{ t('placeholderPrice') }}
          </p>
          <dl class="resource-meta-grid resource-meta-grid--plain">
            <div>
              <dt>{{ t('poolPriceInput') }}</dt>
              <dd>
                {{ priceUsd(pool.price.inputMicrosPerMillionTokens) }}
                <span class="resource-attr">{{ t('priceUsdPerMillion') }}</span>
              </dd>
            </div>
            <div>
              <dt>{{ t('poolPriceOutput') }}</dt>
              <dd>
                {{ priceUsd(pool.price.outputMicrosPerMillionTokens) }}
                <span class="resource-attr">{{ t('priceUsdPerMillion') }}</span>
              </dd>
            </div>
            <div>
              <dt>{{ t('priceVersion') }}</dt>
              <dd>{{ pool.price.version || '—' }}</dd>
            </div>
            <div>
              <dt>{{ t('effectiveAt') }}</dt>
              <dd>{{ formatDateTime(pool.price.effectiveAt) }}</dd>
            </div>
          </dl>
        </section>
      </section>
    </template>
  </section>
</template>

<style scoped>
.pool-overview {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.pool-overview__routing {
  width: 100%;
}
.pool-overview__cards {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}
.pool-overview__cards > .resource-content-block {
  margin: 0;
  min-width: 0;
}
.pool-capability-table :deep(th:nth-child(1)),
.pool-capability-table :deep(td:nth-child(1)) {
  width: 7rem;
  white-space: nowrap;
}
.pool-capability-table :deep(th:nth-child(6)),
.pool-capability-table :deep(td:nth-child(6)) {
  min-width: 10rem;
}
.resource-content-block + .resource-content-block {
  margin-top: 18px;
}
@media (max-width: 800px) {
  .pool-overview__cards {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
